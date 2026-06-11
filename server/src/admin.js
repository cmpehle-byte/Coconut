/**
 * Admin API (PRD §21). Protected by the X-Admin-Key header; disabled entirely
 * when ADMIN_KEY is not configured. Every action is written to admin_log.
 */
import crypto from 'node:crypto';
import express from 'express';
import { db, now } from './db.js';
import { config } from './config.js';
import { wallet } from './wallet.js';

function logAction(action, target, meta) {
  db.prepare('INSERT INTO admin_log (action, target, meta, created_at) VALUES (?, ?, ?, ?)')
    .run(action, target || null, meta ? JSON.stringify(meta) : null, now());
}

export function adminRouter(lobby) {
  const router = express.Router();

  router.use((req, res, next) => {
    const key = req.header('x-admin-key') || '';
    const expected = config.adminKey;
    const ok =
      expected &&
      key.length === expected.length &&
      crypto.timingSafeEqual(Buffer.from(key), Buffer.from(expected));
    if (!ok) return res.status(expected ? 401 : 404).json({ error: expected ? 'Invalid admin key' : 'Not found' });
    next();
  });

  router.get('/overview', (req, res) => {
    const counts = {
      users: db.prepare('SELECT COUNT(*) c FROM users').get().c,
      registered: db.prepare('SELECT COUNT(*) c FROM users WHERE is_guest = 0').get().c,
      matches: db.prepare('SELECT COUNT(*) c FROM matches').get().c,
      rounds: db.prepare('SELECT COUNT(*) c FROM rounds').get().c,
      payments: db.prepare("SELECT COUNT(*) c FROM payments WHERE status = 'completed'").get().c,
      revenueCents: db.prepare("SELECT COALESCE(SUM(amount_cents),0) s FROM payments WHERE status = 'completed'").get().s,
      tokensInCirculation: db.prepare('SELECT COALESCE(SUM(balance),0) s FROM users').get().s,
      dau: db.prepare('SELECT COUNT(*) c FROM users WHERE last_seen > ?').get(now() - 86_400_000).c,
      ...lobby.liveStats(),
    };
    res.json(counts);
  });

  router.get('/users', (req, res) => {
    const q = `%${(req.query.q || '').trim()}%`;
    const rows = db
      .prepare(
        `SELECT id, name, avatar, email, balance, is_guest, banned, created_at, last_seen
         FROM users WHERE name LIKE ? OR id LIKE ? OR COALESCE(email,'') LIKE ?
         ORDER BY last_seen DESC LIMIT 50`
      )
      .all(q, q, q);
    res.json(rows);
  });

  router.get('/users/:id/ledger', (req, res) => {
    res.json(wallet.ledger(req.params.id, Number(req.query.limit) || 100));
  });

  router.post('/users/:id/adjust', (req, res) => {
    const amount = Number(req.body?.amount);
    const reason = String(req.body?.reason || '').slice(0, 200);
    if (!Number.isInteger(amount) || amount === 0 || !reason) {
      return res.status(400).json({ error: 'amount (non-zero integer) and reason are required' });
    }
    try {
      const balance = wallet.adminAdjust(req.params.id, amount, reason);
      logAction('adjust_balance', req.params.id, { amount, reason });
      res.json({ balance });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/users/:id/ban', (req, res) => {
    const banned = req.body?.banned ? 1 : 0;
    db.prepare('UPDATE users SET banned = ? WHERE id = ?').run(banned, req.params.id);
    logAction(banned ? 'ban_user' : 'unban_user', req.params.id, null);
    res.json({ ok: true, banned: !!banned });
  });

  router.get('/matches', (req, res) => {
    const rows = db
      .prepare(
        `SELECT m.*, u1.name p1_name, u2.name p2_name FROM matches m
         LEFT JOIN users u1 ON u1.id = m.p1_id
         LEFT JOIN users u2 ON u2.id = m.p2_id
         ORDER BY m.created_at DESC LIMIT 50`
      )
      .all();
    res.json(rows);
  });

  router.get('/matches/:id/rounds', (req, res) => {
    res.json(db.prepare('SELECT * FROM rounds WHERE match_id = ? ORDER BY round_no').all(req.params.id));
  });

  router.get('/payments', (req, res) => {
    res.json(
      db.prepare(
        `SELECT p.*, u.name user_name FROM payments p
         LEFT JOIN users u ON u.id = p.user_id
         ORDER BY p.created_at DESC LIMIT 50`
      ).all()
    );
  });

  router.get('/log', (req, res) => {
    res.json(db.prepare('SELECT * FROM admin_log ORDER BY id DESC LIMIT 100').all());
  });

  return router;
}
