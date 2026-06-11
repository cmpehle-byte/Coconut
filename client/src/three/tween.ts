/**
 * Minimal promise-friendly tween engine driven by the render loop.
 */
export type Ease = (t: number) => number;

export const easings = {
  linear: (t: number) => t,
  inOut: (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  out: (t: number) => 1 - Math.pow(1 - t, 3),
  in: (t: number) => t * t * t,
  outBack: (t: number) => {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  },
  outBounce: (t: number) => {
    const n1 = 7.5625;
    const d1 = 2.75;
    if (t < 1 / d1) return n1 * t * t;
    if (t < 2 / d1) return n1 * (t -= 1.5 / d1) * t + 0.75;
    if (t < 2.5 / d1) return n1 * (t -= 2.25 / d1) * t + 0.9375;
    return n1 * (t -= 2.625 / d1) * t + 0.984375;
  },
};

interface ActiveTween {
  start: number;
  duration: number;
  ease: Ease;
  onUpdate: (k: number) => void;
  resolve: () => void;
  cancelled: boolean;
}

export class Tweens {
  private active: ActiveTween[] = [];
  private timeouts = new Set<ReturnType<typeof setTimeout>>();

  run(duration: number, onUpdate: (k: number) => void, ease: Ease = easings.inOut): Promise<void> {
    return new Promise((resolve) => {
      this.active.push({
        start: performance.now(),
        duration,
        ease,
        onUpdate,
        resolve,
        cancelled: false,
      });
    });
  }

  delay(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const handle = setTimeout(() => {
        this.timeouts.delete(handle);
        resolve();
      }, ms);
      this.timeouts.add(handle);
    });
  }

  update(now: number) {
    for (let i = this.active.length - 1; i >= 0; i--) {
      const tw = this.active[i];
      if (tw.cancelled) {
        this.active.splice(i, 1);
        continue;
      }
      const k = Math.min(1, (now - tw.start) / tw.duration);
      tw.onUpdate(tw.ease(k));
      if (k >= 1) {
        this.active.splice(i, 1);
        tw.resolve();
      }
    }
  }

  cancelAll() {
    for (const tw of this.active) {
      tw.cancelled = true;
      tw.resolve();
    }
    this.active = [];
    for (const handle of this.timeouts) clearTimeout(handle);
    this.timeouts.clear();
  }
}

/** Deterministic RNG so both clients render identical shuffles from the seed. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
