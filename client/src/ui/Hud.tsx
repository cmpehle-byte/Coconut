import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../state/store';
import { send } from '../net/connection';
import { audio } from '../audio/audio';
import type { MatchPlayer, MatchSnapshot } from '../types';

function PlayerCard({ p, active, isYou }: { p: MatchPlayer; active: boolean; isYou: boolean }) {
  return (
    <div className={`player-card ${active ? 'active' : ''} ${p.connected ? '' : 'disconnected'}`}>
      <span className="avatar">{p.avatar}</span>
      <div>
        <div className="pc-name">
          {p.name} {isYou && '(you)'}
        </div>
        <div className="pc-sub">
          <span>🪙 {p.isAI ? '∞' : p.balance.toLocaleString()}</span>
          {p.streak >= 2 && <span className="streak-flame">🔥{p.streak}</span>}
          <span>★ {p.score}</span>
        </div>
      </div>
      {!p.connected && <span title="Disconnected">📡</span>}
    </div>
  );
}

function Timer({ match }: { match: MatchSnapshot }) {
  const [remaining, setRemaining] = useState(0);
  const offsetRef = useRef(0);
  const lastTickRef = useRef(0);

  useEffect(() => {
    offsetRef.current = match.serverNow - Date.now();
  }, [match.serverNow]);

  useEffect(() => {
    if (!match.phaseEndsAt) return;
    const update = () => {
      const left = Math.max(0, match.phaseEndsAt - (Date.now() + offsetRef.current));
      setRemaining(left);
      const secs = Math.ceil(left / 1000);
      if (
        (match.phase === 'guessing' || match.phase === 'hiding') &&
        secs <= 5 && secs > 0 && secs !== lastTickRef.current
      ) {
        lastTickRef.current = secs;
        audio.tick();
      }
    };
    update();
    const t = setInterval(update, 200);
    return () => clearInterval(t);
  }, [match.phaseEndsAt, match.phase]);

  const showFor = match.phase === 'guessing' || match.phase === 'hiding';
  if (!showFor || !match.phaseEndsAt) return null;
  const total = match.phase === 'guessing' ? 15000 : 20000;
  const frac = Math.min(1, remaining / total);
  const secs = Math.ceil(remaining / 1000);
  const C = 2 * Math.PI * 26;
  return (
    <div className={`timer-ring ${secs <= 5 ? 'urgent' : ''}`}>
      <svg width="64" height="64">
        <circle cx="32" cy="32" r="26" fill="rgba(15,10,5,0.8)" stroke="rgba(231,200,115,0.25)" strokeWidth="4" />
        <circle
          cx="32" cy="32" r="26" fill="none"
          stroke={secs <= 5 ? '#ff6a4a' : '#d4af37'}
          strokeWidth="4" strokeLinecap="round"
          strokeDasharray={C} strokeDashoffset={C * (1 - frac)}
        />
      </svg>
      <div className="timer-num">{secs}</div>
    </div>
  );
}

function phaseBanner(match: MatchSnapshot): { main: string; sub?: string; cls?: string } | null {
  const isHider = match.yourRole === 'hider';
  switch (match.phase) {
    case 'intro':
      return {
        main: match.roundNo === 1 ? 'The Duel Begins' : `Round ${match.roundNo}`,
        sub: `Stake locked — ${match.pot} 🪙 in the pot`,
      };
    case 'hiding':
      return isHider
        ? { main: 'Hide the Orb', sub: 'Tap a coconut to hide the jade orb beneath it' }
        : { main: 'The Orb is Being Hidden…', sub: 'Watch closely. Or pray.' };
    case 'shuffle':
      return { main: 'The Shells Dance', sub: 'Keep your eyes on the table' };
    case 'guessing':
      return isHider
        ? { main: 'They Are Choosing…', sub: 'Will your bluff hold?' }
        : { main: 'Choose a Coconut', sub: 'One holds fortune. Two hold dust.' };
    case 'reveal': {
      const r = match.reveal;
      if (!r) return null;
      const me = match.players.find((p) => p.seat === match.yourSeat);
      const won = me && r.winnerId === me.id;
      if (r.result === 'timeout')
        return { main: 'Time Ran Out!', sub: won ? `The pot is yours — +${r.pot} 🪙` : 'Hesitation is defeat', cls: won ? 'banner-correct' : 'banner-wrong' };
      if (won)
        return {
          main: r.result === 'correct' ? 'CORRECT!' : 'They Missed!',
          sub: `+${r.pot} 🪙 flows to you`,
          cls: 'banner-correct',
        };
      return {
        main: r.result === 'correct' ? 'They Found It!' : 'Wrong Coconut!',
        sub: 'The pot slips away…',
        cls: 'banner-wrong',
      };
    }
    case 'intermission':
      return { main: 'Roles Switch', sub: 'Fresh stakes. New round. Steady hands.' };
    default:
      return null;
  }
}

const STREAK_BANNERS: Record<number, string> = {
  3: '🔥 HOT STREAK 🔥',
  5: '🔥🔥 ON FIRE 🔥🔥',
  7: '🐉 DRAGON AURA 🐉',
  10: '👑 LEGENDARY 👑',
};

export function Hud() {
  const match = useStore((s) => s.match);
  const matchEnd = useStore((s) => s.matchEnd);
  const [streakBanner, setStreakBanner] = useState<string | null>(null);
  const lastStreakRef = useRef(0);

  const me = match?.players.find((p) => p.seat === match.yourSeat);
  const opponent = match?.players.find((p) => p.seat !== match.yourSeat);

  useEffect(() => {
    const streak = me?.streak ?? 0;
    if (streak !== lastStreakRef.current) {
      lastStreakRef.current = streak;
      const banner = STREAK_BANNERS[streak];
      if (banner && match?.phase === 'reveal') {
        setStreakBanner(banner);
        audio.streakRiser();
        const t = setTimeout(() => setStreakBanner(null), 3200);
        return () => clearTimeout(t);
      }
    }
  }, [me?.streak, match?.phase]);

  const banner = useMemo(() => (match ? phaseBanner(match) : null), [match]);

  if (!match || !me || !opponent) return null;
  const activeSeat =
    match.phase === 'hiding' ? match.hiderSeat : match.phase === 'guessing' ? 1 - match.hiderSeat : -1;

  return (
    <div className="hud">
      <div className="hud-top">
        <PlayerCard p={me} active={activeSeat === me.seat} isYou />
        <div className="hud-center">
          <div className="round-tag">Round {match.roundNo}</div>
          <div className="pot-display">Pot&nbsp; {match.pot} 🪙</div>
          <div className="round-tag" style={{ opacity: 0.7 }}>
            {match.yourRole === 'hider' ? '◈ you hide' : '◈ you guess'}
          </div>
        </div>
        <PlayerCard p={opponent} active={activeSeat === opponent.seat} isYou={false} />
      </div>

      {banner && !matchEnd && (
        <div className={`phase-banner ${banner.cls || ''}`} key={`${match.roundNo}-${match.phase}`}>
          {banner.main}
          {banner.sub && <span className="sub">{banner.sub}</span>}
        </div>
      )}

      {streakBanner && <div className="streak-banner">{streakBanner}</div>}

      <Timer match={match} />

      <div className="hud-bottom">
        <button
          className="btn small danger"
          onClick={() => {
            audio.uiClick();
            send({ t: 'match:leave' });
          }}
        >
          Leave table
        </button>
        {!opponent.connected && (
          <div className="pot-display" style={{ borderColor: 'rgba(255,120,80,0.6)' }}>
            Opponent reconnecting…
          </div>
        )}
      </div>
    </div>
  );
}

export function MatchEndOverlay() {
  const matchEnd = useStore((s) => s.matchEnd);
  const set = useStore((s) => s.set);
  if (!matchEnd) return null;
  const m = matchEnd.match;
  const me = m.players.find((p) => p.seat === m.yourSeat);
  const opp = m.players.find((p) => p.seat !== m.yourSeat);
  const youWon = (me?.score ?? 0) > (opp?.score ?? 0);
  const tied = (me?.score ?? 0) === (opp?.score ?? 0);

  const reasonText: Record<string, string> = {
    opponent_left: opp ? `${opp.name} left the table.` : 'Your opponent left the table.',
    insufficient_tokens: 'A player ran out of tokens to stake.',
  };

  const backToMenu = () => {
    audio.uiClick();
    set({ matchEnd: null, match: null, screen: 'menu' });
  };

  return (
    <div className="result-overlay">
      <div className="panel">
        <div className={`result-title ${youWon ? 'win' : tied ? '' : 'loss'}`}>
          {youWon ? 'VICTORY' : tied ? 'MATCH OVER' : 'DEFEAT'}
        </div>
        <div className="result-sub">
          Final score&nbsp; {me?.score} – {opp?.score} over {m.roundNo} round{m.roundNo === 1 ? '' : 's'}
          <br />
          {reasonText[matchEnd.reason] || ''}
          <br />
          Your balance: <b style={{ color: 'var(--gold)' }}>{matchEnd.yourBalance.toLocaleString()} 🪙</b>
        </div>
        <div className="result-actions">
          {matchEnd.reason === 'insufficient_tokens' && (
            <button
              className="btn primary"
              onClick={() => {
                audio.uiClick();
                set({ matchEnd: null, match: null, screen: 'menu', modal: 'buy' });
              }}
            >
              Buy tokens
            </button>
          )}
          <button className="btn" onClick={backToMenu}>
            Back to menu
          </button>
        </div>
      </div>
    </div>
  );
}
