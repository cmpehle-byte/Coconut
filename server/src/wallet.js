/**
 * Token wallet & ledger.
 *
 * Every token movement in the system goes through this module so that the
 * ledger is a complete, append-only record of all balance changes. All writes
 * happen inside SQLite transactions; the server is the single authority on
 * balances (clients never compute or report token amounts).
 *
 * Transaction types:
 *   GRANT_START   – starting balance for a new account
 *   DAILY_BONUS   – daily login bonus
 *   PURCHASE      – tokens credited after a verified payment
 *   STAKE_LOCK    – stake deducted at round start
 *   STAKE_REFUND  – stake returned (cancelled round / disconnect before play)
 *   ROUND_WIN     – pot paid to the round winner
 *   ADMIN_ADJUST  – manual adjustment via the admin dashboard
 */
import { db, now } from './db.js';

const getBalanceStmt = db.prepare('SELECT balance FROM users WHERE id = ?');
const setBalanceStmt = db.prepare('UPDATE users SET balance = ? WHERE id = ?');
const insertLedgerStmt = db.prepare(`
  INSERT INTO ledger (user_id, type, amount, balance_before, balance_after,
                      match_id, payment_id, meta, created_at)
  VALUES (@userId, @type, @amount, @before, @after, @matchId, @paymentId, @meta, @createdAt)
`);

export class WalletError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Apply a single ledger entry. Must be called inside a transaction for multi-step ops. */
function applyEntry(userId, type, amount, { matchId = null, paymentId = null, meta = null } = {}) {
  const row = getBalanceStmt.get(userId);
  if (!row) throw new WalletError('NO_USER', `Unknown user ${userId}`);
  const before = row.balance;
  const after = before + amount;
  if (after < 0) throw new WalletError('INSUFFICIENT', 'Insufficient tokens');
  setBalanceStmt.run(after, userId);
  insertLedgerStmt.run({
    userId,
    type,
    amount,
    before,
    after,
    matchId,
    paymentId,
    meta: meta ? JSON.stringify(meta) : null,
    createdAt: now(),
  });
  return after;
}

export const wallet = {
  balance(userId) {
    return getBalanceStmt.get(userId)?.balance ?? 0;
  },

  credit: db.transaction((userId, type, amount, opts) => {
    if (!Number.isInteger(amount) || amount <= 0) throw new WalletError('BAD_AMOUNT', 'Invalid amount');
    return applyEntry(userId, type, amount, opts);
  }),

  debit: db.transaction((userId, type, amount, opts) => {
    if (!Number.isInteger(amount) || amount <= 0) throw new WalletError('BAD_AMOUNT', 'Invalid amount');
    return applyEntry(userId, type, -amount, opts);
  }),

  adminAdjust: db.transaction((userId, amount, reason) => {
    if (!Number.isInteger(amount) || amount === 0) throw new WalletError('BAD_AMOUNT', 'Invalid amount');
    return applyEntry(userId, 'ADMIN_ADJUST', amount, { meta: { reason } });
  }),

  /** Lock both players' stakes atomically: either both are locked or neither is. */
  lockStakes: db.transaction((userIds, stake, matchId) => {
    const balances = {};
    for (const id of userIds) {
      balances[id] = applyEntry(id, 'STAKE_LOCK', -stake, { matchId });
    }
    return balances;
  }),

  refundStakes: db.transaction((userIds, stake, matchId) => {
    const balances = {};
    for (const id of userIds) {
      balances[id] = applyEntry(id, 'STAKE_REFUND', stake, { matchId });
    }
    return balances;
  }),

  payPot: db.transaction((winnerId, pot, matchId) => {
    return applyEntry(winnerId, 'ROUND_WIN', pot, { matchId });
  }),

  ledger(userId, limit = 50, offset = 0) {
    return db
      .prepare(
        `SELECT id, type, amount, balance_before, balance_after, match_id, payment_id, meta, created_at
         FROM ledger WHERE user_id = ? ORDER BY id DESC LIMIT ? OFFSET ?`
      )
      .all(userId, limit, offset);
  },
};
