import { useEffect, useState } from 'react';
import { useStore } from '../state/store';
import { send } from '../net/connection';
import { audio } from '../audio/audio';

function click(fn: () => void) {
  return () => {
    audio.ensure();
    audio.uiClick();
    fn();
  };
}

export function Menu() {
  const { user, set, bonusReadyAt, room, queueing, pendingRoomCode } = useStore();
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  // Invite link landing: ?room=CODE
  useEffect(() => {
    if (pendingRoomCode && user) {
      set({ pendingRoomCode: null });
      send({ t: 'room:join', code: pendingRoomCode });
    }
  }, [pendingRoomCode, user, set]);

  const bonusReady = bonusReadyAt <= now;

  return (
    <div className="menu">
      <button className="wallet-chip profile-chip" onClick={click(() => set({ modal: 'profile' }))}>
        <span style={{ fontSize: 22 }}>{user?.avatar}</span>
        <span>{user?.name}</span>
      </button>
      <button className="wallet-chip" onClick={click(() => set({ modal: 'buy' }))}>
        <span style={{ fontSize: 18 }}>🪙</span>
        <span>{user?.balance.toLocaleString()}</span>
        <span style={{ opacity: 0.7, fontSize: 18, lineHeight: 0.8 }}>＋</span>
      </button>
      {bonusReady && (
        <button className="wallet-chip bonus-chip" onClick={click(() => send({ t: 'bonus:claim' }))}>
          🧧 Daily bonus
        </button>
      )}

      <h1 className="menu-title">COCONUTS</h1>
      <div className="menu-subtitle">~ The Cinematic Shell Duel ~</div>

      <div className="menu-buttons">
        <button className="btn primary" onClick={click(() => set({ modal: 'aiSetup' }))}>
          🥷 Play vs AI
        </button>
        <button className="btn" onClick={click(() => send({ t: 'queue:join' }))}>
          ⚔️ Play Online
        </button>
        <div className="menu-row">
          <button className="btn" onClick={click(() => send({ t: 'room:create' }))}>
            🏮 Create Match
          </button>
          <button className="btn" onClick={click(() => set({ modal: 'joinRoom' }))}>
            🎴 Join Match
          </button>
        </div>
        <div className="menu-row">
          <button className="btn ghost" onClick={click(() => set({ modal: 'leaderboard' }))}>
            🏆 Leaders
          </button>
          <button className="btn ghost" onClick={click(() => set({ modal: 'help' }))}>
            📜 Rules
          </button>
          <button className="btn ghost" onClick={click(() => set({ modal: 'settings' }))}>
            ⚙️
          </button>
        </div>
      </div>

      <div className="menu-footer">
        Tokens are in-game entertainment credits only. They have no cash value and cannot be
        withdrawn, transferred or redeemed. Play responsibly — Coconuts is a game, not income.
      </div>

      {queueing && (
        <div className="waiting-overlay">
          <div className="panel" style={{ textAlign: 'center' }}>
            <div className="spinner" />
            <h2 style={{ fontFamily: 'var(--font-display)', color: 'var(--gold)', marginBottom: 8 }}>
              Searching for an opponent…
            </h2>
            <p style={{ marginBottom: 16, fontSize: 14, opacity: 0.8 }}>
              The lanterns are lit. Someone will step up to the table.
            </p>
            <button className="btn ghost" onClick={click(() => send({ t: 'queue:leave' }))}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {room && (
        <div className="waiting-overlay">
          <div className="panel" style={{ textAlign: 'center' }}>
            <h2 style={{ fontFamily: 'var(--font-display)', color: 'var(--gold)' }}>Private Table</h2>
            <div className="room-code">{room.code}</div>
            <p style={{ fontSize: 13.5, opacity: 0.8, marginBottom: 14 }}>
              Share this code — or the invite link — with a friend. The duel starts the moment they
              join.
            </p>
            <div className="result-actions">
              <button
                className="btn primary"
                onClick={click(() => {
                  void navigator.clipboard?.writeText(room.link).catch(() => {});
                })}
              >
                Copy invite link
              </button>
              <button
                className="btn ghost"
                onClick={click(() => {
                  send({ t: 'room:cancel' });
                })}
              >
                Cancel
              </button>
            </div>
            <div className="spinner" style={{ marginTop: 18 }} />
          </div>
        </div>
      )}
    </div>
  );
}

export function AISetupModal() {
  const { aiProfiles, aiDifficulties, set } = useStore();
  const [profile, setProfile] = useState('lao');
  const [difficulty, setDifficulty] = useState('normal');

  return (
    <div className="modal panel">
      <button className="close" onClick={() => set({ modal: null })}>×</button>
      <h2>Choose Your Opponent</h2>
      <div className="ai-options">
        {aiProfiles.map((p) => (
          <div
            key={p.id}
            className={`ai-card ${profile === p.id ? 'sel' : ''}`}
            onClick={click(() => setProfile(p.id))}
          >
            <div className="a-face">{p.avatar}</div>
            <div className="a-name">{p.name}</div>
            <div className="a-tag">{p.tagline}</div>
          </div>
        ))}
      </div>
      <h3>Difficulty</h3>
      <div className="diff-row">
        {aiDifficulties.map((d) => (
          <button
            key={d}
            className={`btn small ${difficulty === d ? 'primary' : 'ghost'}`}
            onClick={click(() => setDifficulty(d))}
          >
            {d.charAt(0).toUpperCase() + d.slice(1)}
          </button>
        ))}
      </div>
      <button
        className="btn primary"
        style={{ width: '100%' }}
        onClick={click(() => {
          set({ modal: null });
          send({ t: 'match:ai', difficulty, profile });
        })}
      >
        Begin the Duel — stake 10 🪙 per round
      </button>
    </div>
  );
}

export function JoinRoomModal() {
  const set = useStore((s) => s.set);
  const [code, setCode] = useState('');
  const join = () => {
    if (code.trim().length >= 4) {
      set({ modal: null });
      send({ t: 'room:join', code: code.trim() });
    }
  };
  return (
    <div className="modal panel">
      <button className="close" onClick={() => set({ modal: null })}>×</button>
      <h2>Join a Private Table</h2>
      <div className="field">
        <label>Room code</label>
        <input
          autoFocus
          value={code}
          maxLength={6}
          placeholder="e.g. KX7M2P"
          style={{ textTransform: 'uppercase', letterSpacing: '0.3em', fontFamily: 'var(--font-display)', fontSize: 20, textAlign: 'center' }}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          onKeyDown={(e) => e.key === 'Enter' && join()}
        />
      </div>
      <button className="btn primary" style={{ width: '100%' }} onClick={click(join)}>
        Join Table
      </button>
    </div>
  );
}
