import { useEffect } from 'react';
import { useStore } from './state/store';
import { connect, api, SERVER_ORIGIN } from './net/connection';
import { GameCanvas } from './game/GameCanvas';
import { Menu } from './ui/Menu';
import { Hud, MatchEndOverlay } from './ui/Hud';
import { ModalHost } from './ui/Modals';
import { Toasts } from './ui/Toasts';
import { audio } from './audio/audio';

/**
 * Shown instead of an endless spinner when the game server is unreachable —
 * with deploy-specific guidance, since the most common cause is a static-only
 * hosting setup (e.g. Vercel) without a configured backend.
 */
function ConnectionFailed() {
  const isLocal = ['localhost', '127.0.0.1'].includes(location.hostname);
  return (
    <div className="waiting-overlay" style={{ background: 'var(--ink)' }}>
      <div className="panel" style={{ maxWidth: 460 }}>
        <h2 style={{ fontFamily: 'var(--font-display)', color: 'var(--gold)', marginBottom: 12 }}>
          Can't reach the game server
        </h2>
        {SERVER_ORIGIN ? (
          <p style={{ fontSize: 14, lineHeight: 1.6 }}>
            This site is trying to reach <b style={{ color: 'var(--gold)' }}>{SERVER_ORIGIN}</b> and
            getting no answer. Check that the server is deployed and running, and that its{' '}
            <code>PUBLIC_ORIGIN</code> / <code>ALLOWED_ORIGINS</code> settings include{' '}
            <b>{location.origin}</b>.
          </p>
        ) : isLocal ? (
          <p style={{ fontSize: 14, lineHeight: 1.6 }}>
            No server is responding on <b>{location.origin}</b>. Start it with{' '}
            <code>npm start</code> from the project folder, then reload this page.
          </p>
        ) : (
          <p style={{ fontSize: 14, lineHeight: 1.6 }}>
            This deployment hosts only the game client — the realtime game server runs as a
            separate service (it needs WebSockets and a database, which static hosting doesn't
            provide). Deploy the server (e.g. on Render using the repo's <code>render.yaml</code>),
            then rebuild this site with <code>VITE_SERVER_ORIGIN</code> set to the server's URL.
            See the README's “Hybrid deploy” section.
          </p>
        )}
        <p style={{ fontSize: 12.5, opacity: 0.65, marginTop: 10 }}>
          Retrying automatically in the background…
        </p>
      </div>
    </div>
  );
}

export default function App() {
  const screen = useStore((s) => s.screen);
  const connected = useStore((s) => s.connected);
  const connFailed = useStore((s) => s.connFailed);
  const settings = useStore((s) => s.settings);

  useEffect(() => {
    connect();

    // Apply persisted audio settings once the engine starts (first gesture).
    const onFirstGesture = () => {
      audio.ensure();
      const s = useStore.getState().settings;
      audio.setVolumes({ master: s.master, music: s.music, sfx: s.sfx, muted: s.muted });
      window.removeEventListener('pointerdown', onFirstGesture);
    };
    window.addEventListener('pointerdown', onFirstGesture);

    // Deep links: ?room=CODE invite, ?purchase=…&token=ORDER PayPal return.
    const params = new URLSearchParams(location.search);
    const room = params.get('room');
    if (room) useStore.getState().set({ pendingRoomCode: room });
    const purchase = params.get('purchase');
    const orderId = params.get('token');
    if (purchase && orderId) {
      api<{ balance: number; tokens: number }>('/api/purchase/capture', {
        method: 'POST',
        body: { orderId },
      })
        .then((res) => {
          useStore.getState().updateBalance(res.balance);
          useStore.getState().pushToast({
            from: 'system', name: 'Purchase complete', avatar: '🪙',
            line: `+${res.tokens.toLocaleString()} tokens added to your wallet.`,
          });
        })
        .catch((err) => useStore.getState().showError(err.message));
    }
    if (room || purchase) history.replaceState(null, '', '/');
  }, []);

  useEffect(() => {
    audio.setVolumes({
      master: settings.master,
      music: settings.music,
      sfx: settings.sfx,
      muted: settings.muted,
    });
  }, [settings]);

  return (
    <div className="app">
      <GameCanvas />
      {!connected && screen !== 'loading' && (
        <div className="conn-banner">Reconnecting to the table…</div>
      )}
      {screen === 'loading' &&
        (connFailed ? (
          <ConnectionFailed />
        ) : (
          <div className="waiting-overlay" style={{ background: 'var(--ink)' }}>
            <div style={{ textAlign: 'center' }}>
              <div className="spinner" />
              <div className="menu-subtitle">Lighting the lanterns…</div>
            </div>
          </div>
        ))}
      {screen === 'menu' && <Menu />}
      {screen === 'game' && <Hud />}
      <MatchEndOverlay />
      <Toasts />
      <ModalHost />
    </div>
  );
}
