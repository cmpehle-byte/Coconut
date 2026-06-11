/**
 * Server-authoritative match engine.
 *
 * The server is the single source of truth for the hidden coconut, all phase
 * timing, round outcomes and token movement. Clients only ever receive
 * redacted snapshots: the hidden index is sent exclusively to the hider until
 * the reveal phase (PRD §7.2, §9.5).
 *
 * Fairness: when the ball is placed the server publishes a SHA-256 commitment
 * of (matchId, round, hiddenIndex, nonce). The nonce is revealed with the
 * result so either player can verify the outcome was not altered (PRD §29).
 *
 * Phases: intro → hiding → shuffle → guessing → reveal → intermission → (next
 * round | ended).
 */
import crypto from 'node:crypto';
import { config } from '../config.js';
import { db, now } from '../db.js';
import { wallet, WalletError } from '../wallet.js';
import { AI_PROFILES, aiGuess, aiHide, aiThinkTime, aiLine } from './ai.js';

const G = config.game;
const SHUFFLE_PATTERN_COUNT = 5;

const insertMatch = db.prepare(`
  INSERT INTO matches (id, mode, p1_id, p2_id, ai_profile, created_at)
  VALUES (?, ?, ?, ?, ?, ?)`);
const endMatchStmt = db.prepare(`
  UPDATE matches SET status = ?, rounds_played = ?, p1_score = ?, p2_score = ?, ended_at = ?
  WHERE id = ?`);
const insertRound = db.prepare(`
  INSERT INTO rounds (match_id, round_no, hider_id, guesser_id, hidden_index, guess_index,
                      stake, pot, winner_id, result, shuffle_seed, started_at, ended_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const getStats = db.prepare('SELECT * FROM user_stats WHERE user_id = ?');
const upsertStats = db.prepare(`
  INSERT INTO user_stats (user_id, games, wins, losses, cur_streak, best_streak, ai_games, ai_wins)
  VALUES (@userId, @games, @wins, @losses, @curStreak, @bestStreak, @aiGames, @aiWins)
  ON CONFLICT(user_id) DO UPDATE SET
    games = @games, wins = @wins, losses = @losses, cur_streak = @curStreak,
    best_streak = @bestStreak, ai_games = @aiGames, ai_wins = @aiWins`);

export class Match {
  /**
   * @param {object} opts
   * @param {'ai'|'private'|'public'} opts.mode
   * @param {Array} opts.players two entries: {id, name, avatar, isAI?, aiProfile?, difficulty?}
   * @param {function} opts.send (playerId, type, payload) => void
   * @param {function} opts.onEnd (match) => void
   */
  constructor({ mode, players, send, onEnd }) {
    this.id = `m_${crypto.randomBytes(8).toString('base64url')}`;
    this.mode = mode;
    this.send = send;
    this.onEnd = onEnd;
    this.stake = G.stake;
    this.players = players.map((p, seat) => ({
      ...p,
      seat,
      connected: true,
      score: 0,
      streak: p.isAI ? 0 : (getStats.get(p.id)?.cur_streak ?? 0),
      aiBalance: p.isAI ? 100_000 : null,
      // Per-match behavioural history visible to both sides (used by hard AI).
      hides: [],
      guesses: [],
      hideResults: [], // for each of my hiding rounds: did I (the hider) win?
    }));
    this.roundNo = 0;
    this.phase = 'created';
    this.phaseDeadline = 0;
    this.hiderSeat = 0;
    this.hiddenIndex = null;
    this.guessIndex = null;
    this.nonce = null;
    this.commit = null;
    this.shuffleSeed = 0;
    this.shufflePattern = 0;
    this.roundStartedAt = 0;
    this.stakesLocked = false;
    this.ended = false;
    this.timer = null;
    this.pausedRemaining = null;
    this.graceTimer = null;
    this.aiTimer = null;

    insertMatch.run(
      this.id,
      mode,
      this.players[0].id,
      this.players[1].id,
      this.players.find((p) => p.isAI)?.aiProfile ?? null,
      now()
    );
  }

  // ── helpers ──────────────────────────────────────────────────────────────
  get hider() { return this.players[this.hiderSeat]; }
  get guesser() { return this.players[1 - this.hiderSeat]; }
  get pot() { return this.stakesLocked ? this.stake * 2 : 0; }
  humanPlayers() { return this.players.filter((p) => !p.isAI); }
  playerById(id) { return this.players.find((p) => p.id === id); }
  isAIMatch() { return this.players.some((p) => p.isAI); }

  broadcast(type, payload) {
    for (const p of this.humanPlayers()) this.send(p.id, type, payload);
  }

  pushState(eventName = null) {
    for (const p of this.humanPlayers()) {
      this.send(p.id, 'state', { match: this.snapshot(p.id), event: eventName });
    }
  }

  balanceOf(p) {
    return p.isAI ? p.aiBalance : wallet.balance(p.id);
  }

  /** Redacted view of the match for one player. */
  snapshot(forPlayerId) {
    const revealAll = this.phase === 'reveal' || this.phase === 'intermission' || this.phase === 'ended';
    const me = this.playerById(forPlayerId);
    return {
      id: this.id,
      mode: this.mode,
      phase: this.phase,
      phaseEndsAt: this.phaseDeadline,
      serverNow: now(),
      roundNo: this.roundNo,
      stake: this.stake,
      pot: this.pot,
      hiderSeat: this.hiderSeat,
      yourSeat: me?.seat ?? -1,
      yourRole: me ? (me.seat === this.hiderSeat ? 'hider' : 'guesser') : 'spectator',
      commit: this.commit,
      shuffle: this.phase === 'shuffle' || revealAll
        ? { seed: this.shuffleSeed, pattern: this.shufflePattern, durationMs: G.shuffleMs }
        : null,
      hiddenIndex:
        revealAll || (me && me.seat === this.hiderSeat && this.hiddenIndex !== null)
          ? this.hiddenIndex
          : null,
      guessIndex: this.guessIndex,
      reveal: revealAll && this.lastResult ? this.lastResult : null,
      players: this.players.map((p) => ({
        id: p.id,
        seat: p.seat,
        name: p.name,
        avatar: p.avatar,
        isAI: !!p.isAI,
        aiProfile: p.aiProfile ?? null,
        difficulty: p.difficulty ?? null,
        connected: p.connected,
        score: p.score,
        streak: p.streak,
        balance: this.balanceOf(p),
      })),
    };
  }

  setPhase(phase, durationMs, onExpire) {
    clearTimeout(this.timer);
    this.timer = null;
    this.phase = phase;
    this.phaseDeadline = durationMs ? now() + durationMs : 0;
    this.onExpire = onExpire || null;
    if (durationMs && onExpire) {
      this.timer = setTimeout(() => onExpire(), durationMs);
    }
  }

  // ── lifecycle ────────────────────────────────────────────────────────────
  start() {
    const startLine = this.aiSay('matchStart');
    this.pushState('match:start');
    if (startLine) this.aiChat(startLine, 1200);
    this.beginRound();
  }

  beginRound() {
    if (this.ended) return;
    // Both real players must afford the stake (PRD §27.7).
    for (const p of this.humanPlayers()) {
      if (wallet.balance(p.id) < this.stake) {
        return this.end('insufficient_tokens', { brokeId: p.id });
      }
    }
    try {
      const realIds = this.humanPlayers().map((p) => p.id);
      wallet.lockStakes(realIds, this.stake, this.id);
    } catch (err) {
      if (err instanceof WalletError) return this.end('insufficient_tokens', {});
      throw err;
    }
    for (const p of this.players) if (p.isAI) p.aiBalance -= this.stake;
    this.stakesLocked = true;
    this.roundNo += 1;
    this.roundStartedAt = now();
    this.hiddenIndex = null;
    this.guessIndex = null;
    this.nonce = null;
    this.commit = null;
    this.lastResult = null;

    const introMs = this.roundNo === 1 ? G.introMsFirstRound : G.introMs;
    this.setPhase('intro', introMs, () => this.enterHiding());
    this.pushState('round:start');
  }

  enterHiding() {
    if (this.ended) return;
    this.setPhase('hiding', G.hideTimeoutMs, () => {
      // Hider stalled: auto-place at random so the round keeps moving.
      this.placeBall(this.hider.id, crypto.randomInt(3), { auto: true });
    });
    this.pushState('phase:hiding');
    if (this.hider.isAI) this.scheduleAIHide();
  }

  placeBall(playerId, index, { auto = false } = {}) {
    if (this.ended || this.phase !== 'hiding') return { ok: false, error: 'WRONG_PHASE' };
    if (playerId !== this.hider.id) return { ok: false, error: 'NOT_HIDER' };
    if (![0, 1, 2].includes(index)) return { ok: false, error: 'BAD_INDEX' };

    this.hiddenIndex = index;
    this.hider.hides.push(index);
    // Commit-reveal fairness proof.
    this.nonce = crypto.randomBytes(12).toString('hex');
    this.commit = crypto
      .createHash('sha256')
      .update(`${this.id}:${this.roundNo}:${index}:${this.nonce}`)
      .digest('hex');

    this.shuffleSeed = crypto.randomInt(2 ** 31);
    this.shufflePattern = crypto.randomInt(SHUFFLE_PATTERN_COUNT);
    this.setPhase('shuffle', G.shuffleMs, () => this.enterGuessing());
    this.pushState('phase:shuffle');
    const line = this.hider.isAI && !auto ? this.aiSay('aiHides') : null;
    if (line) this.aiChat(line, 600);
    return { ok: true };
  }

  enterGuessing() {
    if (this.ended) return;
    this.setPhase('guessing', G.guessTimeoutMs, () => {
      // Guesser stalled: automatic loss (PRD §7.4).
      this.resolveRound(null, 'timeout');
    });
    this.pushState('phase:guessing');
    if (this.guesser.isAI) this.scheduleAIGuess();
  }

  submitGuess(playerId, index) {
    if (this.ended || this.phase !== 'guessing') return { ok: false, error: 'WRONG_PHASE' };
    if (playerId !== this.guesser.id) return { ok: false, error: 'NOT_GUESSER' };
    if (![0, 1, 2].includes(index)) return { ok: false, error: 'BAD_INDEX' };
    this.resolveRound(index, index === this.hiddenIndex ? 'correct' : 'wrong');
    return { ok: true };
  }

  resolveRound(guessIndex, result) {
    if (this.ended || (this.phase !== 'guessing' && this.phase !== 'shuffle')) return;
    clearTimeout(this.aiTimer);
    this.guessIndex = guessIndex;
    const guesserWon = result === 'correct';
    const winner = guesserWon ? this.guesser : this.hider;
    const loser = guesserWon ? this.hider : this.guesser;
    const pot = this.stake * 2;

    if (guessIndex !== null) this.guesser.guesses.push(guessIndex);
    this.hider.hideResults.push(!guesserWon);

    // Settlement — server-side only (PRD §7.6, §16.4).
    if (winner.isAI) winner.aiBalance += pot;
    else wallet.payPot(winner.id, pot, this.id);
    this.stakesLocked = false;

    winner.score += 1;
    winner.streak += 1;
    loser.streak = 0;
    this.updateStats(winner, loser);

    this.lastResult = {
      roundNo: this.roundNo,
      result,
      guessIndex,
      hiddenIndex: this.hiddenIndex,
      winnerId: winner.id,
      winnerSeat: winner.seat,
      pot,
      nonce: this.nonce,
      commit: this.commit,
      streak: winner.streak,
    };

    insertRound.run(
      this.id, this.roundNo, this.hider.id, this.guesser.id, this.hiddenIndex,
      guessIndex, this.stake, pot, winner.id, result, this.shuffleSeed,
      this.roundStartedAt, now()
    );

    this.setPhase('reveal', G.revealMs, () => this.enterIntermission());
    this.pushState('round:reveal');
    const line = winner.isAI ? this.aiSay('aiWins') : this.aiSay('aiLoses');
    if (line) this.aiChat(line, 2200);
    if (!winner.isAI && winner.streak >= 3) {
      const streakLine = this.aiSay('playerStreak');
      if (streakLine) this.aiChat(streakLine, 3200);
    }
  }

  enterIntermission() {
    if (this.ended) return;
    // Roles switch every round (PRD §3.2).
    this.hiderSeat = 1 - this.hiderSeat;
    this.setPhase('intermission', G.interRoundMs, () => this.beginRound());
    this.pushState('round:intermission');
  }

  // ── AI behaviour ─────────────────────────────────────────────────────────
  aiPlayer() { return this.players.find((p) => p.isAI); }

  aiSay(kind) {
    const ai = this.aiPlayer();
    return ai ? aiLine(ai.aiProfile, kind) : null;
  }

  aiChat(line, delayMs = 0) {
    const ai = this.aiPlayer();
    if (!ai || !line) return;
    setTimeout(() => {
      if (!this.ended) this.broadcast('chat', { from: ai.id, name: ai.name, avatar: ai.avatar, line });
    }, delayMs);
  }

  scheduleAIHide() {
    const ai = this.hider;
    const delay = Math.min(aiThinkTime(ai.aiProfile, 'hide'), G.hideTimeoutMs - 2000);
    this.aiTimer = setTimeout(() => {
      if (this.ended || this.phase !== 'hiding') return;
      const opponent = this.guesser;
      const index = aiHide(ai.difficulty, {
        opponentGuesses: opponent.guesses,
        myHides: ai.hides,
      });
      this.placeBall(ai.id, index);
    }, delay);
  }

  scheduleAIGuess() {
    const ai = this.guesser;
    const delay = Math.min(aiThinkTime(ai.aiProfile, 'guess'), G.guessTimeoutMs - 2000);
    this.aiTimer = setTimeout(() => {
      if (this.ended || this.phase !== 'guessing') return;
      const opponent = this.hider;
      // The AI sees only behavioural history — never this.hiddenIndex (PRD §10.6).
      const index = aiGuess(ai.difficulty, {
        opponentHides: opponent.hides,
        opponentResults: opponent.hideResults,
      });
      this.submitGuess(ai.id, index);
    }, delay);
  }

  // ── stats ────────────────────────────────────────────────────────────────
  updateStats(winner, loser) {
    const vsAI = this.isAIMatch();
    for (const [p, won] of [[winner, true], [loser, false]]) {
      if (p.isAI) continue;
      const s = getStats.get(p.id) || {
        games: 0, wins: 0, losses: 0, cur_streak: 0, best_streak: 0, ai_games: 0, ai_wins: 0,
      };
      const curStreak = won ? s.cur_streak + 1 : 0;
      upsertStats.run({
        userId: p.id,
        games: s.games + 1,
        wins: s.wins + (won ? 1 : 0),
        losses: s.losses + (won ? 0 : 1),
        curStreak,
        bestStreak: Math.max(s.best_streak, curStreak),
        aiGames: s.ai_games + (vsAI ? 1 : 0),
        aiWins: s.ai_wins + (vsAI && won ? 1 : 0),
      });
    }
  }

  // ── connection handling (PRD §9.4) ───────────────────────────────────────
  setConnected(playerId, connected) {
    const p = this.playerById(playerId);
    if (!p || this.ended) return;
    p.connected = connected;
    if (!connected) {
      // Pause the active phase timer and give a reconnect grace period.
      if (this.timer && this.phaseDeadline) {
        this.pausedRemaining = Math.max(0, this.phaseDeadline - now());
        clearTimeout(this.timer);
        this.timer = null;
      }
      this.pushState('opponent:disconnected');
      this.graceTimer = setTimeout(() => this.handleAbandon(p), G.disconnectGraceMs);
    } else {
      clearTimeout(this.graceTimer);
      this.graceTimer = null;
      if (this.pausedRemaining !== null && this.onExpire) {
        this.phaseDeadline = now() + this.pausedRemaining;
        this.timer = setTimeout(this.onExpire, this.pausedRemaining);
        this.pausedRemaining = null;
      }
      this.pushState('opponent:reconnected');
    }
  }

  handleAbandon(p) {
    if (this.ended) return;
    if (this.stakesLocked) {
      if (this.phase === 'guessing' && p.seat !== this.hiderSeat) {
        // Guesser abandoned mid-guess: timeout loss after grace (PRD §9.4).
        this.resolveRound(null, 'timeout');
        setTimeout(() => this.end('opponent_left', { leaverId: p.id }), G.revealMs + 200);
        return;
      }
      // Hider gone before placing, or round otherwise unresolved: refund stakes.
      this.cancelRound('disconnect');
    }
    this.end('opponent_left', { leaverId: p.id });
  }

  /** Explicit leave. Leaving mid-round forfeits the pot to the opponent (anti-abuse). */
  leave(playerId) {
    if (this.ended) return;
    const leaver = this.playerById(playerId);
    if (!leaver) return;
    if (this.stakesLocked) {
      const opponent = this.players[1 - leaver.seat];
      const pot = this.stake * 2;
      if (opponent.isAI) opponent.aiBalance += pot;
      else wallet.payPot(opponent.id, pot, this.id);
      this.stakesLocked = false;
      insertRound.run(
        this.id, this.roundNo, this.hider.id, this.guesser.id, this.hiddenIndex,
        this.guessIndex, this.stake, pot, opponent.id, 'forfeit', this.shuffleSeed,
        this.roundStartedAt, now()
      );
    }
    this.end('opponent_left', { leaverId: playerId });
  }

  cancelRound(reason) {
    if (!this.stakesLocked) return;
    const realIds = this.humanPlayers().map((p) => p.id);
    wallet.refundStakes(realIds, this.stake, this.id);
    for (const p of this.players) if (p.isAI) p.aiBalance += this.stake;
    this.stakesLocked = false;
    insertRound.run(
      this.id, this.roundNo, this.hider.id, this.guesser.id, this.hiddenIndex,
      this.guessIndex, this.stake, this.stake * 2, null, 'cancelled', this.shuffleSeed,
      this.roundStartedAt, now()
    );
    this.broadcast('round:cancelled', { reason });
  }

  end(reason, extra = {}) {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.timer);
    clearTimeout(this.graceTimer);
    clearTimeout(this.aiTimer);
    this.setPhase('ended', 0, null);
    endMatchStmt.run('ended', this.roundNo, this.players[0].score, this.players[1].score, now(), this.id);
    for (const p of this.humanPlayers()) {
      this.send(p.id, 'match:end', {
        reason,
        ...extra,
        match: this.snapshot(p.id),
        yourBalance: wallet.balance(p.id),
      });
    }
    this.onEnd?.(this);
  }
}
