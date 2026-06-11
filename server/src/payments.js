/**
 * Token purchases.
 *
 * Tokens are closed-loop entertainment credits (PRD §4.2): no cash value, no
 * withdrawal, no transfers. Crediting NEVER happens on front-end success —
 * only after server-side verification (PRD §15.3), and crediting is idempotent
 * (a payment row can transition to 'completed' exactly once).
 *
 * Providers:
 *   mock   – built-in sandbox checkout for development/demo deployments.
 *   paypal – real PayPal Orders API v2 (create → approve → capture) with
 *            webhook signature verification.
 */
import crypto from 'node:crypto';
import { db, now } from './db.js';
import { config } from './config.js';
import { wallet } from './wallet.js';

export const TOKEN_PACKS = [
  { id: 'starter', name: 'Starter', priceCents: 5000, currency: 'ZAR', tokens: 50, bonus: 0 },
  { id: 'casual', name: 'Casual', priceCents: 10000, currency: 'ZAR', tokens: 100, bonus: 0 },
  { id: 'popular', name: 'Popular', priceCents: 25000, currency: 'ZAR', tokens: 260, bonus: 10, badge: 'Most popular' },
  { id: 'premium', name: 'Premium', priceCents: 50000, currency: 'ZAR', tokens: 540, bonus: 40 },
  { id: 'highroller', name: 'High Roller', priceCents: 100000, currency: 'ZAR', tokens: 1100, bonus: 100, badge: 'Best value' },
];

export class PaymentError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const insertPayment = db.prepare(`
  INSERT INTO payments (id, user_id, pack_id, amount_cents, currency, tokens, status,
                        provider, provider_order_id, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, 'created', ?, ?, ?, ?)`);

/**
 * Idempotently complete a payment and credit tokens. Returns the new balance,
 * or null if the payment was already completed (duplicate webhook/capture).
 */
const completePayment = db.transaction((paymentId, captureId) => {
  const p = db.prepare('SELECT * FROM payments WHERE id = ?').get(paymentId);
  if (!p) throw new PaymentError('NO_PAYMENT', 'Unknown payment');
  if (p.status === 'completed') return null; // duplicate webhook protection (PRD §15.1)
  if (p.status !== 'created') throw new PaymentError('BAD_STATE', `Payment is ${p.status}`);
  db.prepare('UPDATE payments SET status = ?, provider_capture_id = ?, updated_at = ? WHERE id = ?')
    .run('completed', captureId || null, now(), paymentId);
  return wallet.credit(p.user_id, 'PURCHASE', p.tokens, {
    paymentId,
    meta: { packId: p.pack_id, amountCents: p.amount_cents, currency: p.currency },
  });
});

const failPayment = db.transaction((paymentId, status) => {
  db.prepare("UPDATE payments SET status = ?, updated_at = ? WHERE id = ? AND status = 'created'")
    .run(status, now(), paymentId);
});

// ── PayPal REST client ──────────────────────────────────────────────────────
let paypalToken = { value: null, expiresAt: 0 };

async function paypalAccessToken() {
  const { clientId, clientSecret, apiBase } = config.payment.paypal;
  if (paypalToken.value && paypalToken.expiresAt > now() + 60_000) return paypalToken.value;
  const res = await fetch(`${apiBase}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) throw new PaymentError('PAYPAL_AUTH', `PayPal auth failed (${res.status})`);
  const data = await res.json();
  paypalToken = { value: data.access_token, expiresAt: now() + data.expires_in * 1000 };
  return paypalToken.value;
}

async function paypalApi(method, path, body) {
  const token = await paypalAccessToken();
  const res = await fetch(`${config.payment.paypal.apiBase}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new PaymentError('PAYPAL_API', `PayPal ${path} failed (${res.status}): ${data.message || ''}`);
  }
  return data;
}

// ── public API ──────────────────────────────────────────────────────────────
export const payments = {
  packs() {
    return TOKEN_PACKS.map((p) => ({ ...p, totalTokens: p.tokens }));
  },

  provider() {
    const { provider, paypal } = config.payment;
    if (provider === 'paypal' && paypal.clientId && paypal.clientSecret) return 'paypal';
    return 'mock';
  },

  /** Start a purchase. Returns what the client needs to continue checkout. */
  async createPurchase(userId, packId) {
    const pack = TOKEN_PACKS.find((p) => p.id === packId);
    if (!pack) throw new PaymentError('NO_PACK', 'Unknown token pack');
    const paymentId = `pay_${crypto.randomBytes(10).toString('base64url')}`;
    const provider = this.provider();

    if (provider === 'paypal') {
      const order = await paypalApi('POST', '/v2/checkout/orders', {
        intent: 'CAPTURE',
        purchase_units: [
          {
            reference_id: paymentId,
            description: `Coconuts — ${pack.name} pack (${pack.tokens} tokens, in-game credits only)`,
            amount: { currency_code: pack.currency, value: (pack.priceCents / 100).toFixed(2) },
          },
        ],
        application_context: {
          brand_name: 'Coconuts',
          user_action: 'PAY_NOW',
          return_url: `${config.publicOrigin}/?purchase=${paymentId}`,
          cancel_url: `${config.publicOrigin}/?purchase_cancelled=${paymentId}`,
        },
      });
      insertPayment.run(paymentId, userId, pack.id, pack.priceCents, pack.currency,
        pack.tokens, 'paypal', order.id, now(), now());
      const approveUrl = order.links?.find((l) => l.rel === 'approve')?.href;
      return { paymentId, provider: 'paypal', orderId: order.id, approveUrl };
    }

    insertPayment.run(paymentId, userId, pack.id, pack.priceCents, pack.currency,
      pack.tokens, 'mock', `mock_${paymentId}`, now(), now());
    return { paymentId, provider: 'mock' };
  },

  /** Mock provider only: simulate the processor confirming payment. */
  completeMock(userId, paymentId) {
    if (this.provider() !== 'mock') throw new PaymentError('DISABLED', 'Mock payments are disabled');
    const p = db.prepare('SELECT * FROM payments WHERE id = ?').get(paymentId);
    if (!p || p.user_id !== userId) throw new PaymentError('NO_PAYMENT', 'Unknown payment');
    const balance = completePayment(paymentId, `mockcap_${paymentId}`);
    return { balance: balance ?? wallet.balance(userId), tokens: p.tokens, alreadyCompleted: balance === null };
  },

  /** PayPal: capture an approved order server-side, then credit. */
  async capturePaypalOrder(userId, orderId) {
    const p = db.prepare('SELECT * FROM payments WHERE provider_order_id = ?').get(orderId);
    if (!p || p.user_id !== userId) throw new PaymentError('NO_PAYMENT', 'Unknown order');
    const result = await paypalApi('POST', `/v2/checkout/orders/${orderId}/capture`, {});
    if (result.status !== 'COMPLETED') {
      failPayment(p.id, 'failed');
      throw new PaymentError('NOT_COMPLETED', `Capture status: ${result.status}`);
    }
    const captureId = result.purchase_units?.[0]?.payments?.captures?.[0]?.id || null;
    const balance = completePayment(p.id, captureId);
    return { balance: balance ?? wallet.balance(userId), tokens: p.tokens };
  },

  /** PayPal webhook with signature verification (PRD §15.3, §28.3). */
  async handlePaypalWebhook(headers, rawBody) {
    const { webhookId } = config.payment.paypal;
    if (!webhookId) throw new PaymentError('NO_WEBHOOK_ID', 'PAYPAL_WEBHOOK_ID not configured');
    const event = JSON.parse(rawBody);
    const verification = await paypalApi('POST', '/v1/notifications/verify-webhook-signature', {
      auth_algo: headers['paypal-auth-algo'],
      cert_url: headers['paypal-cert-url'],
      transmission_id: headers['paypal-transmission-id'],
      transmission_sig: headers['paypal-transmission-sig'],
      transmission_time: headers['paypal-transmission-time'],
      webhook_id: webhookId,
      webhook_event: event,
    });
    if (verification.verification_status !== 'SUCCESS') {
      throw new PaymentError('BAD_SIGNATURE', 'Webhook signature verification failed');
    }
    if (event.event_type === 'PAYMENT.CAPTURE.COMPLETED') {
      const orderId = event.resource?.supplementary_data?.related_ids?.order_id;
      const p = orderId
        ? db.prepare('SELECT * FROM payments WHERE provider_order_id = ?').get(orderId)
        : null;
      if (p) completePayment(p.id, event.resource?.id || null);
    } else if (event.event_type === 'PAYMENT.CAPTURE.REFUNDED') {
      const orderId = event.resource?.supplementary_data?.related_ids?.order_id;
      if (orderId) {
        db.prepare("UPDATE payments SET status = 'refunded', updated_at = ? WHERE provider_order_id = ?")
          .run(now(), orderId);
      }
    }
    return { handled: true, eventType: event.event_type };
  },

  history(userId, limit = 20) {
    return db
      .prepare(
        `SELECT id, pack_id, amount_cents, currency, tokens, status, provider, created_at
         FROM payments WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`
      )
      .all(userId, limit);
  },
};
