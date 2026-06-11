/**
 * WebSocket gateway: authentication, message validation, rate limiting,
 * dispatch to the lobby/engine, and reconnect handling.
 */
import { WebSocketServer } from 'ws';
import { auth, issueToken, verifyToken, publicUser, AuthError } from './auth.js';
import { wallet } from './wallet.js';
import { stats } from './stats.js';
import { Lobby, LobbyError } from './game/lobby.js';
import { AI_PROFILES, AI_DIFFICULTIES } from './game/ai.js';
import { config } from './config.js';
import { isAllowedOrigin } from './origins.js';

const MAX_MSG_BYTES = 4096;
const RATE_LIMIT = { windowMs: 10_000, max: 60 };

export function createGameGateway(httpServer) {
  const sockets = new Map(); // userId -> ws
  const lobby = new Lobby((userId, type, payload) => {
    const ws = sockets.get(userId);
    if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify({ t: type, ...payload }));
  });

  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws',
    maxPayload: MAX_MSG_BYTES,
    // CORS does not apply to WebSockets — enforce the origin allowlist here
    // so only our own client domains can open game connections.
    verifyClient: ({ origin, req }) => isAllowedOrigin(origin, req.headers.host),
  });

  wss.on('connection', (ws) => {
    ws.userId = null;
    ws.rate = { count: 0, windowStart: Date.now() };
    ws.isAlive = true;
    ws.on('pong', () => (ws.isAlive = true));

    const reply = (type, payload = {}) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ t: type, ...payload }));
    };
    const fail = (code, message) => reply('error', { code, message });

    ws.on('message', (data) => {
      // Rate limiting (PRD §28.3).
      const t = Date.now();
      if (t - ws.rate.windowStart > RATE_LIMIT.windowMs) {
        ws.rate = { count: 0, windowStart: t };
      }
      if (++ws.rate.count > RATE_LIMIT.max) return fail('RATE_LIMIT', 'Too many messages');

      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return fail('BAD_JSON', 'Invalid message');
      }
      if (typeof msg?.t !== 'string') return fail('BAD_MESSAGE', 'Missing message type');

      try {
        handle(msg);
      } catch (err) {
        if (err instanceof LobbyError || err instanceof AuthError) {
          fail(err.code, err.message);
        } else {
          console.error('[ws] handler error:', err);
          fail('INTERNAL', 'Something went wrong');
        }
      }
    });

    ws.on('close', () => {
      if (ws.userId && sockets.get(ws.userId) === ws) {
        sockets.delete(ws.userId);
        lobby.handleDisconnect(ws.userId);
      }
    });

    function requireAuth() {
      if (!ws.userId) {
        fail('UNAUTHENTICATED', 'Send hello first');
        return null;
      }
      const user = auth.getUser(ws.userId);
      if (!user || user.banned) {
        fail('BANNED', 'Account unavailable');
        ws.close();
        return null;
      }
      return user;
    }

    function welcome(user, { fresh = false } = {}) {
      ws.userId = user.id;
      const old = sockets.get(user.id);
      if (old && old !== ws) old.close(4001, 'Signed in elsewhere');
      sockets.set(user.id, ws);
      auth.touch(user.id);
      reply('welcome', {
        user: publicUser(user),
        token: issueToken(user.id),
        fresh,
        stats: stats.forUser(user.id),
        aiProfiles: Object.values(AI_PROFILES).map(({ id, name, avatar, tagline }) => ({ id, name, avatar, tagline })),
        aiDifficulties: AI_DIFFICULTIES,
        avatars: auth.avatars,
        config: {
          stake: config.game.stake,
          guessTimeoutMs: config.game.guessTimeoutMs,
          hideTimeoutMs: config.game.hideTimeoutMs,
          dailyBonusTokens: config.game.dailyBonusTokens,
        },
        bonusReadyAt: (auth.getUser(user.id)?.last_bonus_at ?? 0) + config.game.dailyBonusCooldownMs,
      });
      // Reattach to a live match after a reconnect (PRD §9.4).
      const match = lobby.handleReconnect(user.id);
      if (match) reply('state', { match: match.snapshot(user.id), event: 'resync' });
    }

    function handle(msg) {
      switch (msg.t) {
        case 'hello': {
          const payload = verifyToken(msg.token);
          let user = payload ? auth.getUser(payload.uid) : null;
          if (user?.banned) return fail('BANNED', 'This account has been suspended');
          const fresh = !user;
          if (!user) user = auth.createGuest(msg.name);
          return welcome(user, { fresh });
        }
        case 'auth:register': {
          const user = requireAuth();
          if (!user) return;
          const updated = auth.register(user.id, msg.email, msg.password, msg.name);
          return reply('auth:ok', { user: publicUser(updated), token: issueToken(updated.id) });
        }
        case 'auth:login': {
          const user = auth.login(msg.email, msg.password);
          return welcome(user);
        }
        case 'profile:update': {
          const user = requireAuth();
          if (!user) return;
          const updated = auth.rename(user.id, msg.name, msg.avatar);
          return reply('profile:ok', { user: publicUser(updated) });
        }
        case 'bonus:claim': {
          const user = requireAuth();
          if (!user) return;
          const result = auth.claimDailyBonus(user.id);
          return reply('bonus:ok', {
            ...result,
            nextAt: Date.now() + config.game.dailyBonusCooldownMs,
          });
        }
        case 'match:ai': {
          const user = requireAuth();
          if (!user) return;
          if (wallet.balance(user.id) < config.game.stake) {
            return fail('INSUFFICIENT', 'Not enough tokens to stake');
          }
          lobby.startAIMatch(publicUser(user), msg.difficulty, msg.profile);
          return;
        }
        case 'room:create': {
          const user = requireAuth();
          if (!user) return;
          if (wallet.balance(user.id) < config.game.stake) {
            return fail('INSUFFICIENT', 'Not enough tokens to stake');
          }
          const code = lobby.createRoom(publicUser(user));
          return reply('room:created', { code, link: `${config.publicOrigin}/?room=${code}` });
        }
        case 'room:join': {
          const user = requireAuth();
          if (!user) return;
          if (wallet.balance(user.id) < config.game.stake) {
            return fail('INSUFFICIENT', 'Not enough tokens to stake');
          }
          lobby.joinRoom(publicUser(user), msg.code);
          return;
        }
        case 'room:cancel': {
          if (!ws.userId) return;
          lobby.cancelRoom(ws.userId);
          return reply('room:cancelled', {});
        }
        case 'queue:join': {
          const user = requireAuth();
          if (!user) return;
          if (wallet.balance(user.id) < config.game.stake) {
            return fail('INSUFFICIENT', 'Not enough tokens to stake');
          }
          const result = lobby.joinQueue(publicUser(user));
          if (result.queued) reply('queue:waiting', {});
          return;
        }
        case 'queue:leave': {
          if (ws.userId) lobby.leaveQueue(ws.userId);
          return reply('queue:left', {});
        }
        case 'play:hide': {
          const user = requireAuth();
          if (!user) return;
          const match = lobby.userInMatch(user.id);
          if (!match) return fail('NO_MATCH', 'Not in a match');
          const res = match.placeBall(user.id, msg.index);
          if (!res.ok) return fail(res.error, 'Invalid hide action');
          return;
        }
        case 'play:guess': {
          const user = requireAuth();
          if (!user) return;
          const match = lobby.userInMatch(user.id);
          if (!match) return fail('NO_MATCH', 'Not in a match');
          const res = match.submitGuess(user.id, msg.index);
          if (!res.ok) return fail(res.error, 'Invalid guess action');
          return;
        }
        case 'match:leave': {
          if (!ws.userId) return;
          const match = lobby.userInMatch(ws.userId);
          if (match) match.leave(ws.userId);
          return;
        }
        case 'state:request': {
          const user = requireAuth();
          if (!user) return;
          const match = lobby.userInMatch(user.id);
          if (match) reply('state', { match: match.snapshot(user.id), event: 'resync' });
          reply('wallet', { balance: wallet.balance(user.id), stats: stats.forUser(user.id) });
          return;
        }
        case 'ping':
          return reply('pong', { now: Date.now() });
        default:
          return fail('UNKNOWN_TYPE', `Unknown message type: ${msg.t}`);
      }
    }
  });

  // Heartbeat: drop dead sockets so disconnect handling fires promptly.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 15_000);
  heartbeat.unref();

  return { wss, lobby, sockets };
}
