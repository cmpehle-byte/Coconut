/**
 * Lobby: AI matches, private rooms (invite codes) and public matchmaking.
 * Owns the in-memory registry of live matches.
 */
import crypto from 'node:crypto';
import { Match } from './engine.js';
import { AI_PROFILES, AI_DIFFICULTIES } from './ai.js';

const ROOM_TTL_MS = 10 * 60 * 1000;
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L

export class Lobby {
  /** @param {function} send (userId, type, payload) => void */
  constructor(send) {
    this.send = send;
    this.matchesByUser = new Map(); // userId -> Match
    this.matchesById = new Map(); // matchId -> Match
    this.rooms = new Map(); // code -> {code, host:{...}, createdAt}
    this.queue = []; // [{user, queuedAt}]
    setInterval(() => this.sweepRooms(), 60_000).unref();
  }

  userInMatch(userId) {
    const m = this.matchesByUser.get(userId);
    return m && !m.ended ? m : null;
  }

  createMatch(mode, players) {
    const match = new Match({
      mode,
      players,
      send: this.send,
      onEnd: (m) => {
        for (const p of m.humanPlayers()) {
          if (this.matchesByUser.get(p.id) === m) this.matchesByUser.delete(p.id);
        }
        this.matchesById.delete(m.id);
      },
    });
    for (const p of match.humanPlayers()) this.matchesByUser.set(p.id, match);
    this.matchesById.set(match.id, match);
    match.start();
    return match;
  }

  startAIMatch(user, difficulty = 'normal', profileId = 'lao') {
    if (this.userInMatch(user.id)) throw new LobbyError('IN_MATCH', 'Already in a match');
    if (!AI_DIFFICULTIES.includes(difficulty)) difficulty = 'normal';
    const profile = AI_PROFILES[profileId] || AI_PROFILES.lao;
    this.leaveQueueAndRooms(user.id);
    return this.createMatch('ai', [
      { id: user.id, name: user.name, avatar: user.avatar },
      {
        id: `ai:${profile.id}`,
        name: profile.name,
        avatar: profile.avatar,
        isAI: true,
        aiProfile: profile.id,
        difficulty,
      },
    ]);
  }

  createRoom(user) {
    if (this.userInMatch(user.id)) throw new LobbyError('IN_MATCH', 'Already in a match');
    this.leaveQueueAndRooms(user.id);
    let code;
    do {
      code = Array.from({ length: 6 }, () =>
        ROOM_CODE_ALPHABET[crypto.randomInt(ROOM_CODE_ALPHABET.length)]
      ).join('');
    } while (this.rooms.has(code));
    this.rooms.set(code, { code, host: user, createdAt: Date.now() });
    return code;
  }

  joinRoom(user, code) {
    const room = this.rooms.get(String(code || '').trim().toUpperCase());
    if (!room) throw new LobbyError('NO_ROOM', 'Room not found — check the code');
    if (room.host.id === user.id) throw new LobbyError('OWN_ROOM', 'You cannot join your own room');
    if (this.userInMatch(user.id)) throw new LobbyError('IN_MATCH', 'Already in a match');
    if (this.userInMatch(room.host.id)) throw new LobbyError('HOST_BUSY', 'The host is already in a match');
    this.rooms.delete(room.code);
    this.leaveQueueAndRooms(user.id);
    return this.createMatch('private', [
      { id: room.host.id, name: room.host.name, avatar: room.host.avatar },
      { id: user.id, name: user.name, avatar: user.avatar },
    ]);
  }

  cancelRoom(userId) {
    for (const [code, room] of this.rooms) {
      if (room.host.id === userId) this.rooms.delete(code);
    }
  }

  joinQueue(user) {
    if (this.userInMatch(user.id)) throw new LobbyError('IN_MATCH', 'Already in a match');
    this.cancelRoom(user.id);
    if (this.queue.some((q) => q.user.id === user.id)) return { queued: true };
    const other = this.queue.shift();
    if (other) {
      const match = this.createMatch('public', [
        { id: other.user.id, name: other.user.name, avatar: other.user.avatar },
        { id: user.id, name: user.name, avatar: user.avatar },
      ]);
      return { matched: true, matchId: match.id };
    }
    this.queue.push({ user, queuedAt: Date.now() });
    return { queued: true };
  }

  leaveQueue(userId) {
    this.queue = this.queue.filter((q) => q.user.id !== userId);
  }

  leaveQueueAndRooms(userId) {
    this.leaveQueue(userId);
    this.cancelRoom(userId);
  }

  handleDisconnect(userId) {
    this.leaveQueueAndRooms(userId);
    const match = this.userInMatch(userId);
    if (match) match.setConnected(userId, false);
  }

  handleReconnect(userId) {
    const match = this.userInMatch(userId);
    if (match) match.setConnected(userId, true);
    return match;
  }

  sweepRooms() {
    const cutoff = Date.now() - ROOM_TTL_MS;
    for (const [code, room] of this.rooms) {
      if (room.createdAt < cutoff) this.rooms.delete(code);
    }
  }

  liveStats() {
    return {
      liveMatches: this.matchesById.size,
      openRooms: this.rooms.size,
      queueLength: this.queue.length,
    };
  }
}

export class LobbyError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
