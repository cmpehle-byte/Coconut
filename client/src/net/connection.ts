/**
 * WebSocket client with automatic reconnection and session persistence.
 * Incoming events are routed into the zustand store; gameplay messages are
 * forwarded to the audio engine and the 3D director via store subscriptions.
 */
import { useStore } from '../state/store';
import type { MatchEndInfo } from '../types';

const TOKEN_KEY = 'coco.session';

/**
 * Backend origin. Empty string = same origin (single-service deploy).
 * For hybrid deploys (client on Vercel, server on Render) set
 * VITE_SERVER_ORIGIN at build time; REST and WebSocket traffic then target
 * that host instead.
 */
export const SERVER_ORIGIN = (import.meta.env.VITE_SERVER_ORIGIN || '').replace(/\/+$/, '');

function wsUrl(): string {
  if (SERVER_ORIGIN) return SERVER_ORIGIN.replace(/^http/, 'ws') + '/ws';
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${location.host}/ws`;
}

let ws: WebSocket | null = null;
let reconnectDelay = 1000;
let closedByApp = false;
let failedAttempts = 0;

export function getSessionToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function connect() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  closedByApp = false;
  ws = new WebSocket(wsUrl());

  ws.onopen = () => {
    reconnectDelay = 1000;
    send({ t: 'hello', token: getSessionToken() });
  };

  ws.onmessage = (ev) => {
    let msg: any;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    handle(msg);
  };

  ws.onclose = (ev) => {
    useStore.getState().set({ connected: false });
    if (closedByApp || ev.code === 4001) return; // replaced by another tab
    // Surface a diagnostic screen instead of spinning forever when the game
    // server is unreachable (e.g. a static-only deploy with no backend).
    failedAttempts++;
    if (failedAttempts >= 3) useStore.getState().set({ connFailed: true });
    setTimeout(connect, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 15_000);
  };
}

export function send(msg: Record<string, unknown>) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

function handle(msg: any) {
  const store = useStore.getState();
  switch (msg.t) {
    case 'welcome': {
      localStorage.setItem(TOKEN_KEY, msg.token);
      failedAttempts = 0;
      store.set({
        connected: true,
        connFailed: false,
        user: msg.user,
        stats: msg.stats,
        aiProfiles: msg.aiProfiles,
        aiDifficulties: msg.aiDifficulties,
        avatars: msg.avatars,
        bonusReadyAt: msg.bonusReadyAt,
        screen: store.screen === 'loading' ? 'menu' : store.screen,
      });
      break;
    }
    case 'state':
      store.applyMatch(msg.match, msg.event ?? null);
      break;
    case 'match:end': {
      const info: MatchEndInfo = { reason: msg.reason, match: msg.match, yourBalance: msg.yourBalance };
      store.set({ matchEnd: info, match: msg.match });
      store.updateBalance(msg.yourBalance);
      send({ t: 'state:request' });
      break;
    }
    case 'wallet':
      store.updateBalance(msg.balance);
      if (msg.stats) store.set({ stats: msg.stats });
      break;
    case 'chat':
      store.pushToast({ from: msg.from, name: msg.name, avatar: msg.avatar, line: msg.line });
      break;
    case 'room:created':
      store.set({ room: { code: msg.code, link: msg.link } });
      break;
    case 'room:cancelled':
      store.set({ room: null });
      break;
    case 'queue:waiting':
      store.set({ queueing: true });
      break;
    case 'queue:left':
      store.set({ queueing: false });
      break;
    case 'auth:ok':
      localStorage.setItem(TOKEN_KEY, msg.token);
      store.set({ user: msg.user });
      break;
    case 'profile:ok':
      store.set({ user: msg.user });
      break;
    case 'bonus:ok':
      store.updateBalance(msg.balance);
      store.set({ bonusReadyAt: msg.nextAt });
      store.pushToast({ from: 'system', name: 'Daily Bonus', avatar: '🧧', line: `+${msg.tokens} tokens! See you tomorrow.` });
      break;
    case 'error':
      if (msg.code === 'INSUFFICIENT') {
        store.set({ modal: 'insufficient' });
      } else if (msg.code === 'BONUS_COOLDOWN') {
        store.showError('Daily bonus already claimed — come back tomorrow!');
      } else {
        store.showError(msg.message || 'Something went wrong');
      }
      break;
    case 'pong':
      break;
  }
}

// ── REST helpers ─────────────────────────────────────────────────────────────
export async function api<T = any>(
  path: string,
  opts: { method?: string; body?: unknown } = {}
): Promise<T> {
  const res = await fetch(`${SERVER_ORIGIN}${path}`, {
    method: opts.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getSessionToken() || ''}`,
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data as T;
}
