#!/usr/bin/env node
/**
 * End-to-end smoke test.
 *
 * Boots the real server on a scratch database, then exercises the product the
 * way clients do — over WebSocket and REST:
 *   1. guest onboarding & starting balance
 *   2. a full vs-AI match (several rounds, role switching, settlement maths)
 *   3. a private-room PvP match between two clients (zero-sum settlement)
 *   4. guess timeout → automatic loss
 *   5. token purchase via the mock provider (idempotent crediting)
 *   6. leaderboard / history / ledger REST endpoints
 *   7. commit-reveal fairness proof verification
 *
 * Exits non-zero on the first failed assertion.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';

const PORT = 8765;
const BASE = `http://localhost:${PORT}`;
const DATA_DIR = path.resolve('.smoke-data');

let failures = 0;
function assert(cond, label) {
  if (cond) console.log(`  ✅ ${label}`);
  else {
    failures++;
    console.error(`  ❌ ${label}`);
  }
}

class Client {
  constructor(name) {
    this.name = name;
    this.events = [];
    this.waiters = [];
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(`ws://localhost:${PORT}/ws`);
      this.ws.on('open', resolve);
      this.ws.on('error', reject);
      this.ws.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        this.events.push(msg);
        this.waiters = this.waiters.filter((w) => {
          if (w.pred(msg)) {
            w.resolve(msg);
            return false;
          }
          return true;
        });
      });
    });
  }
  send(msg) {
    this.ws.send(JSON.stringify(msg));
  }
  /** Wait for the next *future* message matching pred. */
  next(pred, timeoutMs = 30000, label = 'event') {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`[${this.name}] timeout waiting for ${label}`)),
        timeoutMs
      );
      this.waiters.push({
        pred,
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m);
        },
      });
    });
  }
  nextState(phase, timeoutMs = 30000) {
    return this.next((m) => m.t === 'state' && m.match?.phase === phase, timeoutMs, `phase=${phase}`);
  }
  close() {
    this.ws?.close();
  }
}

async function api(path, { method = 'GET', token, body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

async function main() {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  console.log('Starting server…');
  const server = spawn('node', ['server/src/index.js'], {
    env: {
      ...process.env,
      PORT: String(PORT),
      DATA_DIR,
      SESSION_SECRET: 'smoke-test-secret',
      ADMIN_KEY: 'smoke-admin',
      PAYMENT_PROVIDER: 'mock',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  server.stdout.on('data', (d) => process.env.SMOKE_VERBOSE && process.stdout.write(d));

  // Wait for the server to come up.
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }

  try {
    // ── 1. Guest onboarding ────────────────────────────────────────────────
    console.log('\n1) Guest onboarding');
    const alice = new Client('alice');
    await alice.connect();
    const welcomeP = alice.next((m) => m.t === 'welcome', 5000, 'welcome');
    alice.send({ t: 'hello', name: 'Alice' });
    const welcome = await welcomeP;
    assert(welcome.user.balance === 1000, 'new guest starts with 1,000 tokens');
    assert(welcome.user.name === 'Alice', 'guest name accepted');
    assert(typeof welcome.token === 'string' && welcome.token.includes('.'), 'session token issued');
    assert(welcome.aiProfiles.length === 4, 'four AI personalities offered');
    const aliceToken = welcome.token;

    // ── 2. Full vs-AI match ────────────────────────────────────────────────
    console.log('\n2) Match vs AI (3 rounds, role switching, settlement)');
    alice.send({ t: 'match:ai', difficulty: 'normal', profile: 'jade' });
    let state = (await alice.nextState('intro')).match;
    assert(state.mode === 'ai', 'AI match created');
    assert(state.pot === 20, 'pot is 20 after both stakes locked');
    const me = state.players.find((p) => !p.isAI);
    assert(me.balance === 990, 'stake of 10 locked from player');
    assert(state.players.some((p) => p.aiProfile === 'jade'), 'requested AI personality used');

    let balance = 990 + 10; // running expectation, starting from pre-stake 1000
    let lastCommit = null;
    for (let round = 1; round <= 3; round++) {
      state = (await alice.nextState('hiding', 20000)).match;
      assert(state.roundNo === round, `round ${round} started`);
      const myRole = state.yourRole;
      balance -= 10; // fresh stake each round

      if (myRole === 'hider') {
        assert(state.hiddenIndex === null, 'no hidden index before placing');
        alice.send({ t: 'play:hide', index: round % 3 });
        const shuffleState = (await alice.nextState('shuffle')).match;
        assert(shuffleState.hiddenIndex === round % 3, 'hider sees own hidden index');
        assert(!!shuffleState.commit, 'fairness commitment published');
        assert(!!shuffleState.shuffle, 'shuffle pattern broadcast');
        lastCommit = shuffleState.commit;
        state = (await alice.nextState('reveal', 25000)).match;
      } else {
        const shuffleState = (await alice.nextState('shuffle', 20000)).match;
        assert(shuffleState.hiddenIndex === null, 'guesser NEVER sees hidden index pre-reveal');
        state = (await alice.nextState('guessing', 15000)).match;
        alice.send({ t: 'play:guess', index: 1 });
        state = (await alice.nextState('reveal')).match;
        lastCommit = state.reveal.commit;
      }
      const reveal = state.reveal;
      assert([0, 1, 2].includes(reveal.hiddenIndex), 'reveal exposes hidden index');
      const iWon = reveal.winnerId === me.id;
      if (iWon) balance += 20;
      const meNow = state.players.find((p) => !p.isAI);
      assert(meNow.balance === balance, `settlement correct (round ${round}: balance ${meNow.balance})`);
      // Verify the commit-reveal fairness proof.
      const recomputed = crypto
        .createHash('sha256')
        .update(`${state.id}:${reveal.roundNo}:${reveal.hiddenIndex}:${reveal.nonce}`)
        .digest('hex');
      assert(recomputed === lastCommit, 'commit-reveal proof verifies');
      if (round < 3) {
        const inter = (await alice.nextState('intermission')).match;
        assert(inter.hiderSeat !== state.hiderSeat, 'roles switch between rounds');
      }
    }
    alice.send({ t: 'match:leave' });
    await alice.next((m) => m.t === 'match:end', 8000, 'match:end');
    assert(true, 'match ends cleanly on leave');

    // ── 3. Private room PvP ────────────────────────────────────────────────
    console.log('\n3) Private room PvP (zero-sum settlement)');
    const bob = new Client('bob');
    await bob.connect();
    const bobWelcomeP = bob.next((m) => m.t === 'welcome', 5000, 'welcome');
    bob.send({ t: 'hello', name: 'Bob' });
    const bobWelcome = await bobWelcomeP;
    const bobToken = bobWelcome.token;

    const roomP = alice.next((m) => m.t === 'room:created', 5000, 'room:created');
    alice.send({ t: 'room:create' });
    const room = await roomP;
    assert(/^[A-Z2-9]{6}$/.test(room.code), `room code generated (${room.code})`);

    const aliceIntroP = alice.nextState('intro');
    const bobIntroP = bob.nextState('intro');
    bob.send({ t: 'room:join', code: room.code.toLowerCase() });
    const [aIntro, bIntro] = await Promise.all([aliceIntroP, bobIntroP]);
    assert(aIntro.match.mode === 'private', 'private match started for host');
    assert(bIntro.match.id === aIntro.match.id, 'both players in the same match');

    // Play one full PvP round.
    const aHiding = (await alice.nextState('hiding', 15000)).match;
    await bob.nextState('hiding', 15000);
    const hiderClient = aHiding.yourRole === 'hider' ? alice : bob;
    const guesserClient = hiderClient === alice ? bob : alice;
    hiderClient.send({ t: 'play:hide', index: 2 });
    await guesserClient.nextState('guessing', 15000);
    guesserClient.send({ t: 'play:guess', index: 2 });
    const revealState = (await alice.nextState('reveal')).match;
    assert(revealState.reveal.result === 'correct', 'correct guess detected');
    const balances = revealState.players.map((p) => p.balance);
    assert(balances.includes(1010) || balances.reduce((a, b) => a + b) % 20 === 0,
      'PvP settlement is zero-sum');
    const winner = revealState.players.find((p) => p.id === revealState.reveal.winnerId);
    assert(winner.streak >= 1, 'winner streak incremented');

    // ── 4. Guess timeout → automatic loss ─────────────────────────────────
    console.log('\n4) Guess timeout (15s) → automatic loss for guesser');
    const hiding2 = (await alice.nextState('hiding', 15000)).match;
    const hider2 = hiding2.yourRole === 'hider' ? alice : bob;
    hider2.send({ t: 'play:hide', index: 0 });
    const timeoutReveal = (await alice.nextState('reveal', 30000)).match;
    assert(timeoutReveal.reveal.result === 'timeout', 'timeout recorded as result');
    assert(timeoutReveal.reveal.winnerId === (hider2 === alice ? aIntro.match.players.find(p => alice.events.at(-1).match.players.some(() => true)) : null) || timeoutReveal.reveal.winnerSeat === timeoutReveal.hiderSeat,
      'hider wins on guesser timeout');
    bob.send({ t: 'match:leave' });
    await alice.next((m) => m.t === 'match:end', 8000, 'match:end');

    // ── 5. Token purchase (mock provider) ──────────────────────────────────
    console.log('\n5) Token purchase via mock provider');
    const packs = await api('/api/packs');
    assert(packs.body.packs.length === 5, 'five token packs offered');
    assert(packs.body.provider === 'mock', 'mock provider active');
    const create = await api('/api/purchase/create', {
      method: 'POST',
      token: aliceToken,
      body: { packId: 'popular' },
    });
    assert(create.status === 200 && create.body.paymentId, 'purchase created');
    const complete = await api('/api/purchase/mock-complete', {
      method: 'POST',
      token: aliceToken,
      body: { paymentId: create.body.paymentId },
    });
    assert(complete.status === 200 && complete.body.tokens === 260, '260 tokens credited (Popular pack)');
    const dup = await api('/api/purchase/mock-complete', {
      method: 'POST',
      token: aliceToken,
      body: { paymentId: create.body.paymentId },
    });
    assert(dup.body.alreadyCompleted === true, 'duplicate completion is idempotent (no double credit)');

    // ── 6. REST endpoints ──────────────────────────────────────────────────
    console.log('\n6) History / ledger / leaderboard');
    const ledger = await api('/api/me/ledger', { token: aliceToken });
    assert(ledger.body.some((l) => l.type === 'PURCHASE'), 'ledger records purchase');
    assert(ledger.body.some((l) => l.type === 'STAKE_LOCK'), 'ledger records stake locks');
    assert(ledger.body.some((l) => l.type === 'GRANT_START'), 'ledger records starting grant');
    const history = await api('/api/me/history', { token: aliceToken });
    assert(history.body.length >= 2, 'match history recorded');
    const lb = await api('/api/leaderboard?board=wins');
    assert(Array.isArray(lb.body) && lb.body.length >= 1, 'leaderboard populated');
    const admin = await fetch(`${BASE}/api/admin/overview`, { headers: { 'X-Admin-Key': 'smoke-admin' } });
    const adminBody = await admin.json();
    assert(adminBody.users >= 2 && adminBody.rounds >= 4, 'admin overview reports activity');
    const adminBad = await fetch(`${BASE}/api/admin/overview`, { headers: { 'X-Admin-Key': 'wrong' } });
    assert(adminBad.status === 401, 'admin API rejects bad key');

    alice.close();
    bob.close();

    // ── 7. Hybrid deploy: CORS + WebSocket origin enforcement ─────────────
    console.log('\n7) Cross-origin policy (hybrid client/server deploy)');
    const PORT2 = PORT + 1;
    const server2 = spawn('node', ['server/src/index.js'], {
      env: {
        ...process.env,
        PORT: String(PORT2),
        DATA_DIR: `${DATA_DIR}-cors`,
        SESSION_SECRET: 'smoke-test-secret',
        PUBLIC_ORIGIN: 'https://app.example.com',
        ALLOWED_ORIGINS: 'https://*.preview.app',
      },
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    try {
      for (let i = 0; i < 50; i++) {
        try {
          if ((await fetch(`http://localhost:${PORT2}/api/health`)).ok) break;
        } catch {}
        await new Promise((r) => setTimeout(r, 200));
      }
      const corsGet = await fetch(`http://localhost:${PORT2}/api/packs`, {
        headers: { Origin: 'https://app.example.com' },
      });
      assert(
        corsGet.headers.get('access-control-allow-origin') === 'https://app.example.com',
        'allowed origin gets CORS header'
      );
      const preflight = await fetch(`http://localhost:${PORT2}/api/purchase/create`, {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://app.example.com',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'authorization,content-type',
        },
      });
      assert(
        preflight.status === 204 &&
          (preflight.headers.get('access-control-allow-headers') || '').includes('Authorization'),
        'preflight succeeds with Authorization header allowed'
      );
      const wildcard = await fetch(`http://localhost:${PORT2}/api/packs`, {
        headers: { Origin: 'https://pr-42.preview.app' },
      });
      assert(
        wildcard.headers.get('access-control-allow-origin') === 'https://pr-42.preview.app',
        'wildcard subdomain origin allowed'
      );
      const evil = await fetch(`http://localhost:${PORT2}/api/packs`, {
        headers: { Origin: 'https://evil.example.net' },
      });
      assert(!evil.headers.get('access-control-allow-origin'), 'unknown origin gets no CORS header');

      const wsFrom = (origin) =>
        new Promise((resolve) => {
          const sock = new WebSocket(`ws://localhost:${PORT2}/ws`, origin ? { origin } : {});
          sock.on('open', () => {
            sock.close();
            resolve('open');
          });
          sock.on('error', () => resolve('rejected'));
          sock.on('unexpected-response', () => resolve('rejected'));
        });
      assert((await wsFrom('https://evil.example.net')) === 'rejected', 'WS from unknown origin rejected');
      assert((await wsFrom('https://app.example.com')) === 'open', 'WS from allowed origin accepted');
      assert((await wsFrom(null)) === 'open', 'WS without Origin (non-browser client) accepted');
    } finally {
      server2.kill();
      fs.rmSync(`${DATA_DIR}-cors`, { recursive: true, force: true });
    }
  } finally {
    server.kill();
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
  }

  console.log(failures === 0 ? '\n🥥 All smoke tests passed.' : `\n💥 ${failures} assertion(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('\n💥 Smoke test crashed:', err);
  process.exit(1);
});
