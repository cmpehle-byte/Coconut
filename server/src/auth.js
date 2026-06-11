/**
 * Authentication: guest accounts (instant play) plus optional email/password
 * upgrade. Sessions are stateless HMAC-signed tokens so they survive server
 * restarts when SESSION_SECRET is configured.
 */
import crypto from 'node:crypto';
import { db, now } from './db.js';
import { config } from './config.js';
import { wallet } from './wallet.js';

const TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days

const GUEST_ADJECTIVES = ['Jade', 'Golden', 'Silent', 'Lucky', 'Crimson', 'Misty', 'Iron', 'Silk', 'Amber', 'Lotus'];
const GUEST_ANIMALS = ['Tiger', 'Crane', 'Dragon', 'Fox', 'Panda', 'Koi', 'Monkey', 'Serpent', 'Phoenix', 'Turtle'];
const AVATARS = ['🥥', '🐉', '🦊', '🐼', '🐯', '🦢', '🐒', '🎋', '🏮', '🪷', '🐢', '🎴'];

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = crypto.createHmac('sha256', config.sessionSecret).update(body).digest('base64url');
  return `${body}.${mac}`;
}

export function verifyToken(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [body, mac] = token.split('.');
  const expected = crypto.createHmac('sha256', config.sessionSecret).update(body).digest('base64url');
  if (mac.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (!payload.uid || payload.exp < now()) return null;
    return payload;
  } catch {
    return null;
  }
}

export function issueToken(userId) {
  return sign({ uid: userId, exp: now() + TOKEN_TTL_MS });
}

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

export function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    avatar: row.avatar,
    balance: row.balance,
    isGuest: !!row.is_guest,
    email: row.email || null,
  };
}

export const auth = {
  getUser(id) {
    return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  },

  createGuest(name) {
    const id = `u_${crypto.randomBytes(9).toString('base64url')}`;
    const safeName =
      sanitizeName(name) ||
      `${pick(GUEST_ADJECTIVES)} ${pick(GUEST_ANIMALS)} ${Math.floor(Math.random() * 90) + 10}`;
    const t = now();
    db.prepare(
      `INSERT INTO users (id, name, avatar, balance, is_guest, created_at, last_seen)
       VALUES (?, ?, ?, 0, 1, ?, ?)`
    ).run(id, safeName, pick(AVATARS), t, t);
    db.prepare('INSERT INTO user_stats (user_id) VALUES (?)').run(id);
    wallet.credit(id, 'GRANT_START', config.game.startingTokens, { meta: { reason: 'starting balance' } });
    return this.getUser(id);
  },

  register(userId, email, password, name) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || '')) throw new AuthError('BAD_EMAIL', 'Invalid email address');
    if (typeof password !== 'string' || password.length < 8) {
      throw new AuthError('WEAK_PASSWORD', 'Password must be at least 8 characters');
    }
    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email.toLowerCase());
    if (existing) throw new AuthError('EMAIL_TAKEN', 'An account with this email already exists');
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = hashPassword(password, salt);
    const newName = sanitizeName(name);
    db.prepare(
      `UPDATE users SET email = ?, pass_hash = ?, pass_salt = ?, is_guest = 0,
        name = COALESCE(?, name) WHERE id = ?`
    ).run(email.toLowerCase(), hash, salt, newName, userId);
    return this.getUser(userId);
  },

  login(email, password) {
    const row = db.prepare('SELECT * FROM users WHERE email = ?').get((email || '').toLowerCase());
    if (!row || !row.pass_hash) throw new AuthError('BAD_CREDENTIALS', 'Invalid email or password');
    const hash = hashPassword(password || '', row.pass_salt);
    if (!crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(row.pass_hash))) {
      throw new AuthError('BAD_CREDENTIALS', 'Invalid email or password');
    }
    if (row.banned) throw new AuthError('BANNED', 'This account has been suspended');
    return row;
  },

  rename(userId, name, avatar) {
    const safeName = sanitizeName(name);
    const safeAvatar = AVATARS.includes(avatar) ? avatar : null;
    if (!safeName && !safeAvatar) throw new AuthError('BAD_NAME', 'Invalid name');
    db.prepare(
      'UPDATE users SET name = COALESCE(?, name), avatar = COALESCE(?, avatar) WHERE id = ?'
    ).run(safeName, safeAvatar, userId);
    return this.getUser(userId);
  },

  touch(userId) {
    db.prepare('UPDATE users SET last_seen = ? WHERE id = ?').run(now(), userId);
  },

  claimDailyBonus(userId) {
    const row = this.getUser(userId);
    if (!row) throw new AuthError('NO_USER', 'Unknown user');
    const elapsed = now() - row.last_bonus_at;
    if (elapsed < config.game.dailyBonusCooldownMs) {
      throw new AuthError('BONUS_COOLDOWN', 'Daily bonus already claimed', {
        nextAt: row.last_bonus_at + config.game.dailyBonusCooldownMs,
      });
    }
    db.prepare('UPDATE users SET last_bonus_at = ? WHERE id = ?').run(now(), userId);
    const balance = wallet.credit(userId, 'DAILY_BONUS', config.game.dailyBonusTokens, {
      meta: { reason: 'daily bonus' },
    });
    return { balance, tokens: config.game.dailyBonusTokens };
  },

  avatars: AVATARS,
};

export class AuthError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    this.extra = extra;
  }
}

function sanitizeName(name) {
  if (typeof name !== 'string') return null;
  const cleaned = name.replace(/[^\p{L}\p{N} _.\-]/gu, '').trim().slice(0, 24);
  return cleaned.length >= 2 ? cleaned : null;
}

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}
