/**
 * Mounts the 3D arena and acts as the "director": it watches server match
 * snapshots in the store and translates phase transitions into cinematic
 * sequences. The scene also doubles as the animated menu backdrop.
 */
import { useEffect, useRef } from 'react';
import { useStore } from '../state/store';
import { SceneManager } from '../three/scene';
import { send } from '../net/connection';
import { audio } from '../audio/audio';

export function GameCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<SceneManager | null>(null);
  const prevPhaseRef = useRef<string>('');
  const prevMatchIdRef = useRef<string>('');
  const screen = useStore((s) => s.screen);
  const match = useStore((s) => s.match);
  const lastEvent = useStore((s) => s.lastEvent);
  const quality = useStore((s) => s.settings.quality);

  // Create / destroy the scene.
  useEffect(() => {
    if (!canvasRef.current) return;
    const scene = new SceneManager(canvasRef.current, quality);
    sceneRef.current = scene;
    return () => {
      scene.dispose();
      sceneRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    sceneRef.current?.setQuality(quality);
  }, [quality]);

  // Menu backdrop vs play camera.
  useEffect(() => {
    sceneRef.current?.setIdleMode(screen !== 'game');
  }, [screen]);

  // Wire up picking.
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    scene.onPick = (slot) => {
      const m = useStore.getState().match;
      if (!m) return;
      audio.ensure();
      if (m.phase === 'hiding' && m.yourRole === 'hider') {
        scene.setPickEnabled(false);
        send({ t: 'play:hide', index: slot });
      } else if (m.phase === 'guessing' && m.yourRole === 'guesser') {
        scene.setPickEnabled(false);
        send({ t: 'play:guess', index: slot });
      }
    };
  }, []);

  // The director: react to phase transitions.
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || !match) return;
    const phaseKey = `${match.id}:${match.roundNo}:${match.phase}`;
    if (phaseKey === prevPhaseRef.current) return;
    const isResync = lastEvent === 'resync';
    prevPhaseRef.current = phaseKey;

    if (match.id !== prevMatchIdRef.current) {
      prevMatchIdRef.current = match.id;
      scene.resetForMatch();
    }

    const me = match.players.find((p) => p.seat === match.yourSeat);
    const remaining = Math.max(400, match.phaseEndsAt - match.serverNow);

    switch (match.phase) {
      case 'intro': {
        void scene.introCinematic(match.roundNo, remaining);
        break;
      }
      case 'hiding': {
        if (isResync) {
          scene.guesserWaiting();
          if (match.yourRole === 'hider' && match.hiddenIndex === null) {
            void scene.showHiderSetup().then(() => scene.setPickEnabled(true));
          }
          break;
        }
        if (match.yourRole === 'hider') {
          void scene.showHiderSetup().then(() => scene.setPickEnabled(true));
        } else {
          scene.guesserWaiting();
        }
        break;
      }
      case 'shuffle': {
        const sh = match.shuffle;
        const receivedAt = Date.now();
        const run = async () => {
          if (match.yourRole === 'hider' && match.hiddenIndex !== null && !isResync) {
            await scene.placeBallAsHider(match.hiddenIndex);
          } else {
            await scene.cupsLowerSuspense();
            await new Promise((r) => setTimeout(r, 900));
          }
          if (sh) {
            // Use server-relative remaining time so client clock skew can't
            // stretch or truncate the choreography.
            const elapsed = Date.now() - receivedAt;
            const left = Math.max(800, match.phaseEndsAt - match.serverNow - elapsed);
            await scene.playShuffle(sh.pattern, sh.seed, left);
          }
        };
        void run();
        break;
      }
      case 'guessing': {
        scene.guessingMode(match.yourRole === 'guesser');
        break;
      }
      case 'reveal': {
        const r = match.reveal;
        if (r && me) {
          void scene
            .revealSequence(
              r.guessIndex,
              r.hiddenIndex,
              r.result === 'correct',
              r.winnerId === me.id,
              r.winnerSeat,
              match.yourSeat
            )
            .then(() => {
              const myStreak = match.players.find((p) => p.seat === match.yourSeat)?.streak ?? 0;
              scene.setStreakLevel(myStreak);
            });
        }
        break;
      }
      case 'intermission':
      case 'ended':
        break;
    }
  }, [match, lastEvent]);

  return <canvas ref={canvasRef} className="game-canvas" />;
}
