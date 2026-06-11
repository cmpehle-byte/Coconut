# 🥥 Coconuts — The Cinematic Shell Duel

A real-time 2-player web game: one player hides a glowing jade orb under one of three
coconuts, the shells dance, and the other player calls the bluff. Winner takes the pot.
Built as a **miniature cinematic casino-style duel** — lantern-lit 3D arena, dramatic
reveals, hot-streak effects and a fully synthesized oriental soundtrack.

![stack](https://img.shields.io/badge/stack-Node%20%2B%20React%20%2B%20Three.js-c9a227)

## Features

**Gameplay**
- ⚔️ Server-authoritative rounds: 10-token stakes, 20-token pots, role switching every round
- 🥷 **Play vs AI** — four personalities (Master Lao, The Red Lotus Gambler, Jade Fox,
  Iron Panda) × three difficulties. Hard mode studies *your* habits — it never reads the answer
- 🏮 **Private matches** — room codes + shareable invite links
- 🌏 **Public matchmaking** — queue and get paired
- ⏱️ 15-second guess timer (timeout = automatic loss), 20-second hider timer
- 📡 Disconnect grace period with timer pause, automatic refunds per PRD rules
- 🔐 Commit–reveal fairness proof: SHA-256 commitment of the hidden slot published
  before the guess, nonce revealed with the result

**Presentation**
- 🎥 Cinematic 3D arena (Three.js): polished wood table, red silk play mat, gold inlays,
  flickering lanterns, drifting embers, fog — every texture procedurally generated
- 🌀 Seeded cosmetic shuffle choreography (5 patterns), suspense reveals, gold particle
  bursts, token fly-aways, camera shake
- 🔥 Escalating streak effects: flames → banners → board glow (5) → dragon aura (7) → legendary (10)
- 🔊 Fully synthesized WebAudio score & SFX — gongs, plucks, drums, chimes; zero audio assets
- 📱 Mobile-ready: tap-friendly hit volumes, portrait camera framing, performance quality mode

**Economy & accounts**
- 🪙 1,000 starting tokens, daily 50-token bonus, full append-only wallet ledger
- 💳 Token packs (R50–R1,000) with PayPal Orders v2 integration (sandbox/live) **and** a
  built-in mock provider for demos — server-verified, idempotent crediting, webhook
  signature verification
- 👤 Guest play in one click; optional email/password account upgrade (scrypt)
- 🏆 Leaderboards (wins / streak / win-rate with anti-abuse minimum / games), match history
- 🛡️ Admin dashboard at `/admin`: users, wallets, ledger, matches, payments, balance
  adjustments with audit log, bans

> **Compliance posture (PRD §4):** tokens are closed-loop entertainment credits — no cash
> value, no withdrawals, no transfers. The UI carries responsible-play notices. Launching
> any real-money variant requires legal review and licensing first.

## Quick start

```bash
npm install        # installs server + client workspaces
npm run build      # typecheck + build the client
npm start          # serve everything on http://localhost:8080
```

Development (API on :8080 with hot reload, Vite client on :5173):

```bash
npm run dev
```

Tests — boots the real server and verifies the full protocol end-to-end
(settlement maths, role switching, hidden-index redaction, fairness proofs,
timeouts, idempotent payments, leaderboards, admin auth):

```bash
npm test
```

Browser-level verification (requires Playwright + Chromium): plays a complete
round vs the AI through the real UI, including canvas raycast clicks, and
screenshots every phase:

```bash
node scripts/browser-check.mjs
```

## Deployment

Single service: the Node server hosts the REST API, the WebSocket gateway, the
admin dashboard and the built client. State lives in SQLite (WAL mode) on disk.

**Render** — `render.yaml` blueprint included (persistent disk, generated secrets).

**Docker**

```bash
docker build -t coconuts .
docker run -p 8080:8080 -v coconuts-data:/data \
  -e SESSION_SECRET=$(openssl rand -hex 32) \
  -e ADMIN_KEY=$(openssl rand -hex 16) \
  coconuts
```

**Any Node host** (Railway, Fly.io, a VPS): `npm ci && npm run build && npm start`.

### Hybrid deploy: client on Vercel, game server on Render

> ⚠️ The game server itself **cannot run on Vercel** — it needs a long-lived
> process (WebSockets, in-memory match state, phase timers) and a writable disk
> (SQLite). Deploying the whole repo to Vercel fails with
> `FUNCTION_INVOCATION_FAILED`. In the hybrid setup Vercel serves only the
> static client; all gameplay traffic goes to the Render service.

**1. Deploy the server on Render** using the blueprint (`render.yaml`), then set
these environment variables on the service:

```
PUBLIC_ORIGIN    = https://<your-app>.vercel.app          # the CLIENT url players visit
ALLOWED_ORIGINS  = https://*.vercel.app                   # optional: allow preview deploys too
```

`PUBLIC_ORIGIN` drives invite links and PayPal return URLs; it is automatically
trusted for CORS and WebSocket origins. `ALLOWED_ORIGINS` adds extra client
origins (comma-separated, `https://*.domain` wildcards supported).

**2. Deploy the client on Vercel**: import the repo. Both project layouts work —
leave the Root Directory at the repo root (the root `vercel.json` builds only
the client; no native server modules) **or** set Root Directory to `client`
(covered by `client/vercel.json`). Then set one environment variable in the
Vercel project (build-time — redeploy after adding it):

```
VITE_SERVER_ORIGIN = https://<your-server>.onrender.com
```

That's it. The client sends REST calls and opens its WebSocket against
`VITE_SERVER_ORIGIN` when set, and falls back to its own origin when not — so
single-service deploys keep working with zero configuration.

**3. Verify**: open the Vercel URL, check the wallet loads (REST + CORS), start
an AI match (WebSocket), and confirm an invite link points at the Vercel domain.

Trade-offs: the hybrid buys you Vercel's CDN for the static bundle at the cost
of a second deployment and the CORS surface. For most cases the single Render
service is simpler; the hybrid is there when you want it.

### Configuration

See [`.env.example`](.env.example). Highlights:

| Variable | Purpose |
| --- | --- |
| `SESSION_SECRET` | Signs session tokens — **required in production** |
| `ADMIN_KEY` | Enables `/admin` and the admin API |
| `PAYMENT_PROVIDER` | `mock` (demo checkout) or `paypal` |
| `PAYPAL_CLIENT_ID` / `PAYPAL_CLIENT_SECRET` / `PAYPAL_ENV` / `PAYPAL_WEBHOOK_ID` | PayPal Orders v2 + webhook verification |
| `PUBLIC_ORIGIN` | Public URL, used for invite links & PayPal return URLs |
| `DATA_DIR` | SQLite location (mount a persistent disk here) |

To go live with PayPal: create a REST app in the PayPal developer dashboard, set the
four `PAYPAL_*` variables, point a webhook at `POST /api/paypal/webhook`
(event: `PAYMENT.CAPTURE.COMPLETED`), and set `PAYMENT_PROVIDER=paypal`.

## Architecture

```
client/  Vite + React + TypeScript + Zustand + Three.js
         └─ procedural everything: geometry, canvas textures, WebAudio score
server/  Node + Express + ws + better-sqlite3
         ├─ game/engine.js   server-authoritative match state machine
         ├─ game/ai.js       AI personalities, behavioural modelling (no cheating)
         ├─ game/lobby.js    AI matches, room codes, matchmaking queue
         ├─ wallet.js        append-only token ledger (all balance changes)
         ├─ payments.js      PayPal Orders v2 + mock provider, idempotent crediting
         ├─ auth.js          guest + email/password, HMAC session tokens
         └─ admin.js         operator API with audit logging
```

**Trust model:** the hidden coconut index exists only on the server and is sent
exclusively to the hider until the reveal phase. Clients never decide winners or
compute balances; every token movement is a ledger row written inside a SQLite
transaction. WebSocket messages are validated and rate-limited; admin and webhook
calls are signature-checked.

## Game rules

1. Both players stake **10 tokens** → 20-token pot.
2. The **hider** secretly places the jade orb under one of three coconuts.
3. The shells shuffle (cinematic, seeded — both clients see the same dance).
4. The **guesser** picks one coconut within 15 seconds.
5. Correct → guesser takes the pot. Wrong (or timeout) → hider takes it.
6. Roles switch; next round starts with fresh stakes until someone leaves or
   can no longer afford the stake.
