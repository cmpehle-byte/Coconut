import { useEffect, useState } from 'react';
import { useStore } from '../state/store';
import { api, send } from '../net/connection';
import { audio } from '../audio/audio';
import type { TokenPack } from '../types';
import { AISetupModal, JoinRoomModal } from './Menu';

export function ModalHost() {
  const modal = useStore((s) => s.modal);
  const set = useStore((s) => s.set);
  if (!modal) return null;
  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) set({ modal: null });
      }}
    >
      {modal === 'buy' && <BuyModal />}
      {modal === 'insufficient' && <InsufficientModal />}
      {modal === 'settings' && <SettingsModal />}
      {modal === 'help' && <HelpModal />}
      {modal === 'leaderboard' && <LeaderboardModal />}
      {modal === 'profile' && <ProfileModal />}
      {modal === 'aiSetup' && <AISetupModal />}
      {modal === 'joinRoom' && <JoinRoomModal />}
    </div>
  );
}

function priceLabel(p: TokenPack) {
  return `R${(p.priceCents / 100).toFixed(0)}`;
}

function BuyModal() {
  const { packs, packsProvider, set, updateBalance, showError } = useStore();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<{ pack: TokenPack; paymentId: string } | null>(null);
  const [success, setSuccess] = useState<number | null>(null);

  useEffect(() => {
    if (packs.length) return;
    api<{ provider: string; packs: TokenPack[] }>('/api/packs')
      .then((d) => set({ packs: d.packs, packsProvider: d.provider }))
      .catch(() => showError('Could not load token packs'));
  }, [packs.length, set, showError]);

  const buy = async (pack: TokenPack) => {
    audio.uiClick();
    setBusy(pack.id);
    try {
      const order = await api<{ paymentId: string; provider: string; approveUrl?: string }>(
        '/api/purchase/create',
        { method: 'POST', body: { packId: pack.id } }
      );
      if (order.provider === 'paypal' && order.approveUrl) {
        window.location.href = order.approveUrl; // returns to /?purchase=…&token=orderId
        return;
      }
      setConfirming({ pack, paymentId: order.paymentId });
    } catch (err: any) {
      showError(err.message);
    } finally {
      setBusy(null);
    }
  };

  const confirmMock = async () => {
    if (!confirming) return;
    setBusy(confirming.pack.id);
    try {
      const res = await api<{ balance: number; tokens: number }>('/api/purchase/mock-complete', {
        method: 'POST',
        body: { paymentId: confirming.paymentId },
      });
      updateBalance(res.balance);
      audio.winChime();
      setSuccess(res.tokens);
      setConfirming(null);
    } catch (err: any) {
      showError(err.message);
    } finally {
      setBusy(null);
    }
  };

  const set0 = useStore((s) => s.set);

  if (success !== null) {
    return (
      <div className="modal panel" style={{ textAlign: 'center' }}>
        <h2 style={{ paddingRight: 0 }}>Purchase Complete</h2>
        <p style={{ fontSize: 40 }}>🪙</p>
        <p>
          <b style={{ color: 'var(--gold)', fontSize: 22 }}>+{success.toLocaleString()} tokens</b>
          <br />
          have been added to your wallet.
        </p>
        <button className="btn primary" style={{ marginTop: 18 }} onClick={() => set0({ modal: null })}>
          Back to the table
        </button>
      </div>
    );
  }

  if (confirming) {
    return (
      <div className="modal panel">
        <button className="close" onClick={() => setConfirming(null)}>×</button>
        <h2>Confirm Purchase</h2>
        <p>
          <b style={{ color: 'var(--gold)' }}>{confirming.pack.name}</b> —{' '}
          {confirming.pack.tokens.toLocaleString()} tokens for {priceLabel(confirming.pack)}
          {confirming.pack.bonus > 0 && (
            <span style={{ color: 'var(--jade)' }}> (includes {confirming.pack.bonus} bonus)</span>
          )}
        </p>
        <p className="fine">
          Tokens are in-game entertainment credits with no cash value. They cannot be withdrawn,
          transferred or redeemed for money, goods or services. Purchases are final, subject to our
          refund policy and applicable consumer law.
        </p>
        <p className="fine" style={{ color: 'var(--gold)' }}>
          Sandbox checkout is active on this deployment — no real money will be charged.
        </p>
        <div className="result-actions" style={{ marginTop: 16 }}>
          <button className="btn primary" disabled={!!busy} onClick={confirmMock}>
            {busy ? 'Processing…' : `Pay ${priceLabel(confirming.pack)} (sandbox)`}
          </button>
          <button className="btn ghost" onClick={() => setConfirming(null)}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="modal panel">
      <button className="close" onClick={() => set0({ modal: null })}>×</button>
      <h2>Buy Tokens</h2>
      <div className="packs">
        {packs.map((p) => (
          <div key={p.id} className="pack" onClick={() => !busy && buy(p)}>
            {p.badge && <div className="p-badge">{p.badge}</div>}
            <div className="p-tokens">🪙 {p.tokens.toLocaleString()}</div>
            <div className="p-bonus">{p.bonus > 0 ? `+${p.bonus} bonus included` : ''}</div>
            <div className="p-price">{busy === p.id ? '…' : priceLabel(p)}</div>
          </div>
        ))}
      </div>
      <p className="fine">
        Payment via {packsProvider === 'paypal' ? 'PayPal' : 'sandbox checkout (demo mode)'}. Tokens
        are closed-loop in-game credits: no cash value, no withdrawals, no transfers. R1 ≈ 1 token.
        Set purchase limits in Settings → play responsibly.
      </p>
    </div>
  );
}

function InsufficientModal() {
  const set = useStore((s) => s.set);
  return (
    <div className="modal panel" style={{ textAlign: 'center' }}>
      <button className="close" onClick={() => set({ modal: null })}>×</button>
      <h2 style={{ paddingRight: 0 }}>Out of Tokens</h2>
      <p style={{ fontSize: 38 }}>🥥</p>
      <p>
        Every round requires a 10-token stake.
        <br />
        Top up your wallet — or come back tomorrow for your free daily bonus.
      </p>
      <div className="result-actions" style={{ marginTop: 18 }}>
        <button className="btn primary" onClick={() => set({ modal: 'buy' })}>
          Buy tokens
        </button>
        <button className="btn ghost" onClick={() => set({ modal: null })}>
          Maybe later
        </button>
      </div>
    </div>
  );
}

function SettingsModal() {
  const { settings, setSettings, set } = useStore();
  const upd = (k: keyof typeof settings, v: number | boolean | string) => {
    setSettings({ [k]: v } as any);
    audio.ensure();
    audio.setVolumes({
      master: k === 'master' ? (v as number) : settings.master,
      music: k === 'music' ? (v as number) : settings.music,
      sfx: k === 'sfx' ? (v as number) : settings.sfx,
      muted: k === 'muted' ? (v as boolean) : settings.muted,
    });
  };
  return (
    <div className="modal panel">
      <button className="close" onClick={() => set({ modal: null })}>×</button>
      <h2>Settings</h2>
      <h3>Audio</h3>
      {(['master', 'music', 'sfx'] as const).map((k) => (
        <div className="slider-row" key={k}>
          <label>{k === 'sfx' ? 'Sound effects' : k[0].toUpperCase() + k.slice(1)}</label>
          <input
            type="range" min={0} max={1} step={0.05}
            value={settings[k]}
            onChange={(e) => upd(k, Number(e.target.value))}
          />
        </div>
      ))}
      <div className="slider-row">
        <label>Mute all</label>
        <input
          type="checkbox" style={{ width: 'auto' }}
          checked={settings.muted}
          onChange={(e) => upd('muted', e.target.checked)}
        />
      </div>
      <h3>Graphics</h3>
      <div className="diff-row">
        {(['high', 'low'] as const).map((q) => (
          <button
            key={q}
            className={`btn small ${settings.quality === q ? 'primary' : 'ghost'}`}
            onClick={() => setSettings({ quality: q })}
          >
            {q === 'high' ? 'Cinematic' : 'Performance'}
          </button>
        ))}
      </div>
      <p className="fine">
        Performance mode lowers resolution, disables shadows and reduces particles — recommended on
        older phones.
      </p>
    </div>
  );
}

function HelpModal() {
  const set = useStore((s) => s.set);
  return (
    <div className="modal panel">
      <button className="close" onClick={() => set({ modal: null })}>×</button>
      <h2>How to Play</h2>
      <p>
        <b style={{ color: 'var(--gold)' }}>Coconuts</b> is a duel of nerve. Each round, both players
        stake <b>10 tokens</b> — a pot of 20.
      </p>
      <h3>The Round</h3>
      <p>
        1. The <b>hider</b> secretly tucks the jade orb under one of three coconuts.
        <br />
        2. The shells dance — a cinematic shuffle.
        <br />
        3. The <b>guesser</b> has 15 seconds to choose one coconut.
        <br />
        4. <b style={{ color: 'var(--jade)' }}>Correct</b>: the guesser takes the pot.{' '}
        <b style={{ color: '#ff8a70' }}>Wrong</b>: the hider takes it.
        <br />
        5. Roles switch. New stakes. Next round.
      </p>
      <h3>Streaks</h3>
      <p>
        Win consecutive rounds to ignite hot streaks — flames at 2, banners at 3, a glowing board at
        5, the dragon aura at 7, legend status at 10.
      </p>
      <h3>Fair Play</h3>
      <p>
        The hidden position lives only on the server. Before each reveal we publish a SHA-256
        commitment of the hidden slot; the proof key is revealed with the result so you can verify
        nothing moved. AI opponents never see the answer — they only study your habits.
      </p>
      <h3>Responsible Play</h3>
      <p className="fine">
        Tokens are entertainment credits with no cash value: they cannot be withdrawn, transferred or
        redeemed. Coconuts is entertainment, not income. Take breaks, set limits, and step away when
        it stops being fun.
      </p>
    </div>
  );
}

function LeaderboardModal() {
  const set = useStore((s) => s.set);
  const [board, setBoard] = useState('wins');
  const [rows, setRows] = useState<any[]>([]);
  useEffect(() => {
    api<any[]>(`/api/leaderboard?board=${board}`).then(setRows).catch(() => setRows([]));
  }, [board]);
  const tabs = [
    ['wins', 'Most Wins'],
    ['streak', 'Best Streak'],
    ['winrate', 'Win Rate'],
    ['games', 'Most Games'],
  ];
  return (
    <div className="modal panel">
      <button className="close" onClick={() => set({ modal: null })}>×</button>
      <h2>Leaderboard</h2>
      <div className="tabs">
        {tabs.map(([id, label]) => (
          <button key={id} className={board === id ? 'active' : ''} onClick={() => setBoard(id)}>
            {label}
          </button>
        ))}
      </div>
      {rows.length === 0 ? (
        <p style={{ opacity: 0.7 }}>
          No champions yet{board === 'winrate' ? ' — win rate requires at least 10 games' : ''}. Be
          the first.
        </p>
      ) : (
        <table className="lb-table">
          <thead>
            <tr><th>#</th><th>Player</th><th>Wins</th><th>Streak</th><th>Rate</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.rank}>
                <td>{r.rank}</td>
                <td>{r.avatar} {r.name}</td>
                <td>{r.wins}</td>
                <td>{r.bestStreak}</td>
                <td>{r.winRate}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function ProfileModal() {
  const { user, stats, avatars, set, showError } = useStore();
  const [tab, setTab] = useState<'stats' | 'history' | 'account'>('stats');
  const [history, setHistory] = useState<any[]>([]);
  const [name, setName] = useState(user?.name || '');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authMode, setAuthMode] = useState<'register' | 'login'>('register');

  useEffect(() => {
    if (tab === 'history') api<any[]>('/api/me/history').then(setHistory).catch(() => {});
  }, [tab]);

  if (!user) return null;
  return (
    <div className="modal panel">
      <button className="close" onClick={() => set({ modal: null })}>×</button>
      <h2>
        {user.avatar} {user.name}
      </h2>
      <div className="tabs">
        <button className={tab === 'stats' ? 'active' : ''} onClick={() => setTab('stats')}>Stats</button>
        <button className={tab === 'history' ? 'active' : ''} onClick={() => setTab('history')}>History</button>
        <button className={tab === 'account' ? 'active' : ''} onClick={() => setTab('account')}>Account</button>
      </div>

      {tab === 'stats' && stats && (
        <div className="stat-grid">
          <div className="stat"><b>{user.balance.toLocaleString()}</b><span>Tokens</span></div>
          <div className="stat"><b>{stats.games}</b><span>Rounds played</span></div>
          <div className="stat"><b>{stats.wins}</b><span>Wins</span></div>
          <div className="stat"><b>{stats.winRate}%</b><span>Win rate</span></div>
          <div className="stat"><b>🔥 {stats.curStreak}</b><span>Current streak</span></div>
          <div className="stat"><b>👑 {stats.bestStreak}</b><span>Best streak</span></div>
        </div>
      )}

      {tab === 'history' && (
        <div className="history-list">
          {history.length === 0 && <p style={{ opacity: 0.7 }}>No matches yet. Go make history.</p>}
          {history.map((h) => (
            <div className="history-item" key={h.id}>
              <span>
                {h.mode === 'ai' ? '🥷' : h.mode === 'private' ? '🏮' : '⚔️'} vs {h.opponent}
              </span>
              <span className={`hi-result ${h.yourScore >= h.theirScore ? 'win' : 'loss'}`}>
                {h.yourScore} – {h.theirScore}
              </span>
            </div>
          ))}
        </div>
      )}

      {tab === 'account' && (
        <div>
          <h3>Display name & avatar</h3>
          <div className="field">
            <input value={name} maxLength={24} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="avatar-grid" style={{ marginBottom: 12 }}>
            {avatars.map((a) => (
              <button
                key={a}
                className={user.avatar === a ? 'sel' : ''}
                onClick={() => send({ t: 'profile:update', avatar: a })}
              >
                {a}
              </button>
            ))}
          </div>
          <button
            className="btn small"
            onClick={() => send({ t: 'profile:update', name })}
          >
            Save name
          </button>

          {user.isGuest ? (
            <>
              <h3>Secure your account</h3>
              <p className="fine" style={{ marginTop: 0, marginBottom: 10 }}>
                You're playing as a guest. Add an email and password to keep your tokens, stats and
                streaks on any device.
              </p>
              <div className="tabs">
                <button className={authMode === 'register' ? 'active' : ''} onClick={() => setAuthMode('register')}>Create account</button>
                <button className={authMode === 'login' ? 'active' : ''} onClick={() => setAuthMode('login')}>Sign in</button>
              </div>
              <div className="field">
                <label>Email</label>
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              </div>
              <div className="field">
                <label>Password {authMode === 'register' && '(min 8 characters)'}</label>
                <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </div>
              <button
                className="btn primary"
                onClick={() => {
                  if (!email || password.length < 8) return showError('Enter an email and a password of at least 8 characters');
                  send(
                    authMode === 'register'
                      ? { t: 'auth:register', email, password }
                      : { t: 'auth:login', email, password }
                  );
                }}
              >
                {authMode === 'register' ? 'Create account' : 'Sign in'}
              </button>
            </>
          ) : (
            <p className="fine">Signed in as {user.email}</p>
          )}
        </div>
      )}
    </div>
  );
}
