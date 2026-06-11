/**
 * Procedural audio engine. Every sound — the oriental music bed, gongs,
 * chimes, drums, token clinks — is synthesized with WebAudio, so the game
 * ships with zero audio assets and loads instantly.
 */
type Quality = number;

class AudioEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private musicBus!: GainNode;
  private sfxBus!: GainNode;
  private musicTimer: number | null = null;
  private tensionLevel = 0;
  private vol = { master: 0.8, music: 0.55, sfx: 0.9, muted: false };
  private step = 0;

  /** Pentatonic scale (A minor pentatonic, oriental flavour). */
  private scale = [220, 261.63, 293.66, 329.63, 392, 440, 523.25, 587.33];

  ensure() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const Ctor = window.AudioContext || (window as any).webkitAudioContext;
    if (!Ctor) return;
    this.ctx = new Ctor();
    this.master = this.ctx.createGain();
    this.master.connect(this.ctx.destination);
    this.musicBus = this.ctx.createGain();
    this.musicBus.connect(this.master);
    this.sfxBus = this.ctx.createGain();
    this.sfxBus.connect(this.master);
    this.applyVolumes();
    this.startMusic();
  }

  setVolumes(v: Partial<typeof this.vol>) {
    this.vol = { ...this.vol, ...v };
    this.applyVolumes();
  }

  private applyVolumes() {
    if (!this.ctx) return;
    const m = this.vol.muted ? 0 : this.vol.master;
    this.master.gain.setTargetAtTime(m, this.ctx.currentTime, 0.05);
    this.musicBus.gain.setTargetAtTime(this.vol.music, this.ctx.currentTime, 0.05);
    this.sfxBus.gain.setTargetAtTime(this.vol.sfx, this.ctx.currentTime, 0.05);
  }

  /** 0 = ambient, 1 = selection tension, 2 = reveal drama. */
  setTension(level: number) {
    this.tensionLevel = level;
  }

  // ── music bed ──────────────────────────────────────────────────────────────
  private startMusic() {
    if (!this.ctx || this.musicTimer !== null) return;
    const stepMs = 280;
    this.musicTimer = window.setInterval(() => {
      if (!this.ctx || this.vol.muted) return;
      this.step++;
      const t = this.ctx.currentTime;
      // Sparse plucked melody: play on some steps only.
      const density = this.tensionLevel > 0 ? 0.5 : 0.28;
      if (Math.random() < density) {
        const note = this.scale[Math.floor(Math.random() * this.scale.length)];
        this.pluck(note, t, this.musicBus, 0.16);
      }
      // Low drum heartbeat — faster under tension.
      const drumEvery = this.tensionLevel >= 1 ? 4 : 8;
      if (this.step % drumEvery === 0) this.drum(55, t, this.musicBus, this.tensionLevel >= 1 ? 0.4 : 0.25);
      if (this.step % 32 === 0) this.drone(110, t, this.musicBus, 0.05, 8);
    }, stepMs);
  }

  // ── synth primitives ───────────────────────────────────────────────────────
  private env(node: GainNode, t: number, peak: number, attack: number, decay: number) {
    node.gain.setValueAtTime(0.0001, t);
    node.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0001), t + attack);
    node.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }

  private pluck(freq: number, t: number, bus: AudioNode, vol: Quality) {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = freq;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(freq * 6, t);
    lp.frequency.exponentialRampToValueAtTime(freq * 1.5, t + 0.4);
    const g = ctx.createGain();
    this.env(g, t, vol, 0.005, 0.9);
    osc.connect(lp).connect(g).connect(bus);
    osc.start(t);
    osc.stop(t + 1.1);
  }

  private drum(freq: number, t: number, bus: AudioNode, vol: Quality) {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq * 2.4, t);
    osc.frequency.exponentialRampToValueAtTime(freq, t + 0.12);
    const g = ctx.createGain();
    this.env(g, t, vol, 0.002, 0.35);
    osc.connect(g).connect(bus);
    osc.start(t);
    osc.stop(t + 0.5);
  }

  private drone(freq: number, t: number, bus: AudioNode, vol: Quality, dur: number) {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = freq;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 300;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + dur / 2);
    g.gain.linearRampToValueAtTime(0.0001, t + dur);
    osc.connect(lp).connect(g).connect(bus);
    osc.start(t);
    osc.stop(t + dur);
  }

  private noise(t: number, dur: number): AudioBufferSourceNode {
    const ctx = this.ctx!;
    const len = Math.ceil(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.start(t);
    return src;
  }

  private gongPartial(freq: number, t: number, vol: Quality, dur: number) {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const g = ctx.createGain();
    this.env(g, t, vol, 0.01, dur);
    osc.connect(g).connect(this.sfxBus);
    osc.start(t);
    osc.stop(t + dur + 0.2);
  }

  // ── game SFX ──────────────────────────────────────────────────────────────
  private sfx(fn: (t: number) => void) {
    if (!this.ctx || this.vol.muted) return;
    fn(this.ctx.currentTime);
  }

  uiClick() {
    this.sfx((t) => this.pluck(this.scale[4], t, this.sfxBus, 0.12));
  }

  slide() {
    this.sfx((t) => {
      const src = this.noise(t, 0.35);
      const bp = this.ctx!.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(400, t);
      bp.frequency.exponentialRampToValueAtTime(1400, t + 0.3);
      bp.Q.value = 2;
      const g = this.ctx!.createGain();
      this.env(g, t, 0.18, 0.02, 0.3);
      src.connect(bp).connect(g).connect(this.sfxBus);
    });
  }

  lift() {
    this.sfx((t) => {
      const src = this.noise(t, 0.3);
      const bp = this.ctx!.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(600, t);
      bp.frequency.exponentialRampToValueAtTime(2400, t + 0.25);
      const g = this.ctx!.createGain();
      this.env(g, t, 0.15, 0.01, 0.28);
      src.connect(bp).connect(g).connect(this.sfxBus);
    });
  }

  thud() {
    this.sfx((t) => {
      this.drum(70, t, this.sfxBus, 0.5);
      const src = this.noise(t, 0.08);
      const lp = this.ctx!.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 500;
      const g = this.ctx!.createGain();
      this.env(g, t, 0.2, 0.001, 0.08);
      src.connect(lp).connect(g).connect(this.sfxBus);
    });
  }

  orbGlow() {
    this.sfx((t) => {
      [880, 1320, 1760].forEach((f, i) => this.gongPartial(f, t + i * 0.04, 0.06, 1.6));
    });
  }

  gong() {
    this.sfx((t) => {
      [98, 147, 196, 261, 392].forEach((f, i) =>
        this.gongPartial(f * (1 + Math.random() * 0.01), t, 0.22 / (i + 1) + 0.05, 2.8)
      );
      const src = this.noise(t, 0.1);
      const hp = this.ctx!.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 3000;
      const g = this.ctx!.createGain();
      this.env(g, t, 0.08, 0.001, 0.1);
      src.connect(hp).connect(g).connect(this.sfxBus);
    });
  }

  winChime() {
    this.sfx((t) => {
      this.gong();
      [0, 2, 4, 6, 7].forEach((deg, i) => {
        this.pluck(this.scale[deg % this.scale.length] * 2, t + 0.1 + i * 0.09, this.sfxBus, 0.2);
      });
    });
  }

  loseSting() {
    this.sfx((t) => {
      this.drum(50, t, this.sfxBus, 0.6);
      this.drum(45, t + 0.25, this.sfxBus, 0.5);
      const osc = this.ctx!.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(330, t + 0.1);
      osc.frequency.exponentialRampToValueAtTime(165, t + 0.9);
      const g = this.ctx!.createGain();
      this.env(g, t + 0.1, 0.12, 0.05, 0.9);
      osc.connect(g).connect(this.sfxBus);
      osc.start(t + 0.1);
      osc.stop(t + 1.2);
    });
  }

  coins() {
    this.sfx((t) => {
      for (let i = 0; i < 6; i++) {
        const f = 2200 + Math.random() * 1800;
        this.gongPartial(f, t + i * 0.06 + Math.random() * 0.02, 0.05, 0.25);
      }
    });
  }

  tick() {
    this.sfx((t) => {
      const osc = this.ctx!.createOscillator();
      osc.type = 'square';
      osc.frequency.value = 1100;
      const g = this.ctx!.createGain();
      this.env(g, t, 0.05, 0.001, 0.05);
      osc.connect(g).connect(this.sfxBus);
      osc.start(t);
      osc.stop(t + 0.08);
    });
  }

  streakRiser() {
    this.sfx((t) => {
      const osc = this.ctx!.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(180, t);
      osc.frequency.exponentialRampToValueAtTime(760, t + 0.7);
      const lp = this.ctx!.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(500, t);
      lp.frequency.exponentialRampToValueAtTime(3500, t + 0.7);
      const g = this.ctx!.createGain();
      this.env(g, t, 0.1, 0.05, 0.75);
      osc.connect(lp).connect(g).connect(this.sfxBus);
      osc.start(t);
      osc.stop(t + 0.9);
      this.gong();
    });
  }

  matchFound() {
    this.sfx(() => {
      this.gong();
      setTimeout(() => this.winChime(), 250);
    });
  }
}

export const audio = new AudioEngine();
