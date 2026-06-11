/**
 * Coconuts server entry point.
 * Serves: REST API (/api), WebSocket gameplay (/ws), the admin dashboard
 * (/admin) and the built client app (client/dist) as static files.
 */
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { verifyToken, auth } from './auth.js';
import { wallet } from './wallet.js';
import { stats } from './stats.js';
import { payments, PaymentError } from './payments.js';
import { adminRouter } from './admin.js';
import { corsMiddleware } from './origins.js';
import { createGameGateway } from './ws.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const server = http.createServer(app);
const { lobby } = createGameGateway(server);

app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});
app.use(corsMiddleware);

// PayPal webhooks need the raw body for signature verification.
app.use('/api/paypal/webhook', express.raw({ type: '*/*', limit: '64kb' }));
app.use(express.json({ limit: '16kb' }));

/** Resolve the authenticated user from a Bearer session token. */
function requireUser(req, res) {
  const header = req.header('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  const payload = token ? verifyToken(token) : null;
  const user = payload ? auth.getUser(payload.uid) : null;
  if (!user || user.banned) {
    res.status(401).json({ error: 'Unauthorized' });
    return null;
  }
  return user;
}

// ── public API ──────────────────────────────────────────────────────────────
app.get('/api/health', (req, res) =>
  res.json({ ok: true, uptime: process.uptime(), ...lobby.liveStats() })
);

app.get('/api/packs', (req, res) =>
  res.json({
    provider: payments.provider(),
    packs: payments.packs(),
    notice:
      'Tokens are closed-loop in-game entertainment credits. They have no cash value, ' +
      'cannot be withdrawn, transferred or redeemed, and are used only for gameplay.',
  })
);

app.get('/api/leaderboard', (req, res) =>
  res.json(stats.leaderboard(String(req.query.board || 'wins'), 20))
);

// ── authenticated API ───────────────────────────────────────────────────────
app.get('/api/me/history', (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  res.json(stats.matchHistory(user.id));
});

app.get('/api/me/ledger', (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  res.json(wallet.ledger(user.id, 50));
});

app.get('/api/me/payments', (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  res.json(payments.history(user.id));
});

app.post('/api/purchase/create', async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  try {
    res.json(await payments.createPurchase(user.id, String(req.body?.packId || '')));
  } catch (err) {
    handlePaymentError(err, res);
  }
});

app.post('/api/purchase/mock-complete', (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  try {
    res.json(payments.completeMock(user.id, String(req.body?.paymentId || '')));
  } catch (err) {
    handlePaymentError(err, res);
  }
});

app.post('/api/purchase/capture', async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  try {
    res.json(await payments.capturePaypalOrder(user.id, String(req.body?.orderId || '')));
  } catch (err) {
    handlePaymentError(err, res);
  }
});

app.post('/api/paypal/webhook', async (req, res) => {
  try {
    const result = await payments.handlePaypalWebhook(req.headers, req.body.toString('utf8'));
    res.json(result);
  } catch (err) {
    console.error('[paypal webhook]', err.message);
    res.status(400).json({ error: 'Webhook rejected' });
  }
});

function handlePaymentError(err, res) {
  if (err instanceof PaymentError) {
    res.status(400).json({ error: err.message, code: err.code });
  } else {
    console.error('[payments]', err);
    res.status(500).json({ error: 'Payment processing failed' });
  }
}

// ── admin ───────────────────────────────────────────────────────────────────
app.use('/api/admin', adminRouter(lobby));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, '../public/admin.html')));

// ── static client ───────────────────────────────────────────────────────────
const clientDist = path.resolve(__dirname, '../../client/dist');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist, { maxAge: '1h', index: false }));
  app.get(/^\/(?!api\/|ws$|admin$).*/, (req, res) =>
    res.sendFile(path.join(clientDist, 'index.html'))
  );
} else {
  app.get('/', (req, res) =>
    res
      .status(503)
      .send('Coconuts server is running, but the client has not been built. Run: npm run build')
  );
}

server.listen(config.port, () => {
  console.log(`🥥 Coconuts server listening on http://localhost:${config.port}`);
  console.log(`   payment provider: ${payments.provider()}`);
  console.log(`   admin dashboard:  ${config.adminKey ? '/admin (key required)' : 'disabled (set ADMIN_KEY)'}`);
});
