import { useEffect } from 'react';
import { useStore } from './state/store';
import { connect, api } from './net/connection';
import { GameCanvas } from './game/GameCanvas';
import { Menu } from './ui/Menu';
import { Hud, MatchEndOverlay } from './ui/Hud';
import { ModalHost } from './ui/Modals';
import { Toasts } from './ui/Toasts';
import { audio } from './audio/audio';

export default function App() {
  const screen = useStore((s) => s.screen);
  const connected = useStore((s) => s.connected);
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
      {screen === 'loading' && (
        <div className="waiting-overlay" style={{ background: 'var(--ink)' }}>
          <div style={{ textAlign: 'center' }}>
            <div className="spinner" />
            <div className="menu-subtitle">Lighting the lanterns…</div>
          </div>
        </div>
      )}
      {screen === 'menu' && <Menu />}
      {screen === 'game' && <Hud />}
      <MatchEndOverlay />
      <Toasts />
      <ModalHost />
    </div>
  );
}
