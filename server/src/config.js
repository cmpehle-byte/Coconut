import crypto from 'node:crypto';

const env = process.env;

export const config = {
  port: Number(env.PORT || 8080),
  dataDir: env.DATA_DIR || './data',
  sessionSecret: env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  adminKey: env.ADMIN_KEY || '',
  publicOrigin: env.PUBLIC_ORIGIN || `http://localhost:${env.PORT || 8080}`,

  /**
   * Extra origins allowed to call the API / open WebSockets, for hybrid
   * deploys where the client is hosted on a different domain (e.g. Vercel).
   * Comma-separated; supports a leading wildcard, e.g. "https://*.vercel.app".
   * PUBLIC_ORIGIN is always allowed. When neither cross-origin source is
   * configured, no CORS headers are emitted and WS origins are not enforced
   * (single-service deploys are same-origin and need neither).
   */
  allowedOrigins: (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean),

  payment: {
    provider: (env.PAYMENT_PROVIDER || 'mock').toLowerCase(),
    paypal: {
      clientId: env.PAYPAL_CLIENT_ID || '',
      clientSecret: env.PAYPAL_CLIENT_SECRET || '',
      env: (env.PAYPAL_ENV || 'sandbox').toLowerCase(),
      webhookId: env.PAYPAL_WEBHOOK_ID || '',
      get apiBase() {
        return this.env === 'live'
          ? 'https://api-m.paypal.com'
          : 'https://api-m.sandbox.paypal.com';
      },
    },
  },

  game: {
    startingTokens: 1000,
    stake: 10,
    hideTimeoutMs: 20_000,
    guessTimeoutMs: 15_000,
    introMsFirstRound: 4_500,
    introMs: 2_200,
    shuffleMs: 3_600,
    revealMs: 4_200,
    interRoundMs: 2_500,
    disconnectGraceMs: 20_000,
    dailyBonusTokens: 50,
    dailyBonusCooldownMs: 24 * 60 * 60 * 1000,
  },
};

if (!env.SESSION_SECRET && env.NODE_ENV === 'production') {
  console.warn(
    '[config] SESSION_SECRET is not set — sessions will not survive a restart. ' +
      'Set SESSION_SECRET in production.'
  );
}
