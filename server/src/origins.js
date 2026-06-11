/**
 * Cross-origin policy for hybrid deploys (client on one domain, game server on
 * another). A single allowlist drives both the CORS headers on the REST API
 * and origin verification on the WebSocket upgrade.
 *
 * Single-service deploys need none of this: same-origin requests carry no
 * cross-origin semantics, so when no ALLOWED_ORIGINS are configured the
 * middleware stays inert and WebSocket origins are not enforced.
 */
import { config } from './config.js';

function normalize(origin) {
  return String(origin || '').replace(/\/+$/, '');
}

/** All configured cross-origin clients (PUBLIC_ORIGIN is always trusted). */
function allowlist() {
  return [normalize(config.publicOrigin), ...config.allowedOrigins];
}

function matches(pattern, origin) {
  if (pattern === origin) return true;
  // Wildcard subdomain entries, e.g. "https://*.vercel.app" — useful for
  // Vercel preview deployments.
  if (pattern.includes('*')) {
    const [scheme, rest] = pattern.split('://');
    const [oScheme, oRest] = origin.split('://');
    if (!rest || !oRest || scheme !== oScheme) return false;
    const suffix = rest.replace(/^\*\./, '');
    return oRest === suffix || oRest.endsWith(`.${suffix}`);
  }
  return false;
}

export function isAllowedOrigin(origin, requestHost) {
  const o = normalize(origin);
  if (!o) return true; // same-origin / non-browser clients send no Origin
  // Always allow the server's own host (covers single-service deploys where
  // PUBLIC_ORIGIN was never configured).
  try {
    if (requestHost && new URL(o).host === requestHost) return true;
  } catch {
    return false;
  }
  return allowlist().some((p) => matches(p, o));
}

/** Express middleware: CORS headers + preflight for allowed origins. */
export function corsMiddleware(req, res, next) {
  const origin = req.headers.origin;
  if (origin && isAllowedOrigin(origin, req.headers.host)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Admin-Key');
    res.setHeader('Access-Control-Max-Age', '86400');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
}
