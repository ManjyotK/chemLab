// Sonification. Every frame the GPU counts reaction events by category (with an x-centroid
// for stereo placement); those counts drive continuous procedural layers and one-shots.
// Everything is synthesised: no audio files.
import { Snd } from './elements';
import type { Simulation } from './sim';
import type { App } from './main';

interface Layer { gain: GainNode; pan: StereoPannerNode; level: number; panV: number; filter?: BiquadFilterNode }

function noiseBuffer(ctx: BaseAudioContext, seconds: number, kind: 'white' | 'pink' | 'brown'): AudioBuffer {
  const n = Math.floor(ctx.sampleRate * seconds);
  const b = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c);
    let b0 = 0, b1 = 0, b2 = 0, last = 0;
    for (let i = 0; i < n; i++) {
      const w = Math.random() * 2 - 1;
      if (kind === 'white') d[i] = w;
      else if (kind === 'pink') {
        b0 = 0.99765 * b0 + w * 0.099046; b1 = 0.963 * b1 + w * 0.2965164; b2 = 0.57 * b2 + w * 1.0526913;
        d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.18;
      } else { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; }
    }
  }
  return b;
}

// Sparse clicks/pops: fire crackle, acid fizz, electric crackle
function clickBuffer(ctx: BaseAudioContext, seconds: number, rate: number, len: number, tone: number): AudioBuffer {
  const sr = ctx.sampleRate;
  const n = Math.floor(sr * seconds);
  const b = ctx.createBuffer(2, n, sr);
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c);
    const count = Math.floor(seconds * rate);
    for (let k = 0; k < count; k++) {
      const at = Math.floor(Math.random() * n);
      const amp = Math.pow(Math.random(), 2.2);
      const L = Math.floor(len * sr * (0.4 + Math.random()));
      const f = tone * (0.6 + Math.random() * 0.8);
      for (let i = 0; i < L && at + i < n; i++) {
        const env = Math.exp(-i / (L * 0.25));
        d[at + i] += (Math.random() * 2 - 1) * env * amp * 0.9 + Math.sin((i / sr) * f * 6.283) * env * amp * 0.3;
      }
    }
  }
  return b;
}

function impulse(ctx: BaseAudioContext, seconds: number, decay: number): AudioBuffer {
  const n = Math.floor(ctx.sampleRate * seconds);
  const b = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, decay);
  }
  return b;
}

export class Audio {
  ctx: AudioContext | null = null;
  muted = false;
  private master!: GainNode;
  private bus!: GainNode;
  private verb!: GainNode;
  private layers: Record<string, Layer> = {};
  private buffers: Record<string, AudioBuffer> = {};
  private lastSerial = -1;
  private boomBudget = 0;
  private splashBudget = 0;
  private zapBudget = 0;

  unlock() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || (window as any).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC({ latencyHint: 'interactive' });
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.75;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.knee.value = 12; comp.ratio.value = 5; comp.attack.value = 0.004; comp.release.value = 0.25;
    this.master.connect(comp).connect(ctx.destination);
    this.bus = ctx.createGain();
    this.bus.connect(this.master);
    const conv = ctx.createConvolver();
    conv.buffer = impulse(ctx, 3.2, 3);
    this.verb = ctx.createGain();
    this.verb.gain.value = 0.35;
    this.verb.connect(conv).connect(this.master);

    const B = this.buffers;
    B.white = noiseBuffer(ctx, 3, 'white');
    B.pink = noiseBuffer(ctx, 4, 'pink');
    B.brown = noiseBuffer(ctx, 4, 'brown');
    B.crackle = clickBuffer(ctx, 4, 60, 0.006, 2500);
    B.fizz = clickBuffer(ctx, 3, 900, 0.002, 6000);
    B.zap = clickBuffer(ctx, 3, 40, 0.012, 1200);
    B.drip = clickBuffer(ctx, 3, 25, 0.02, 700);

    const layer = (name: string, buf: string, filters: [BiquadFilterType, number, number][], rate = 1, send = 0.2) => {
      const src = ctx.createBufferSource();
      src.buffer = B[buf];
      src.loop = true;
      src.playbackRate.value = rate;
      let node: AudioNode = src;
      let first: BiquadFilterNode | undefined;
      for (const [type, f, q] of filters) {
        const bq = ctx.createBiquadFilter();
        bq.type = type; bq.frequency.value = f; bq.Q.value = q;
        node.connect(bq);
        node = bq;
        first ??= bq;
      }
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const pan = ctx.createStereoPanner();
      node.connect(gain).connect(pan);
      pan.connect(this.bus);
      const s = ctx.createGain();
      s.gain.value = send;
      pan.connect(s).connect(this.verb);
      src.start(ctx.currentTime + Math.random() * 0.1, Math.random() * 2);
      this.layers[name] = { gain, pan, level: 0, panV: 0, filter: first };
    };
    layer('roar', 'brown', [['lowpass', 520, 0.7]], 1, 0.25);
    layer('crackle', 'crackle', [['highpass', 900, 0.7]], 1, 0.3);
    layer('flow', 'pink', [['bandpass', 900, 0.6], ['lowpass', 2600, 0.5]], 1, 0.2);
    layer('pour', 'white', [['bandpass', 3800, 0.9]], 1, 0.1);
    layer('hiss', 'white', [['highpass', 4500, 0.7]], 1, 0.15);
    layer('fizz', 'fizz', [['highpass', 2500, 0.7]], 1, 0.15);
    layer('buzzc', 'zap', [['bandpass', 1800, 0.8]], 1, 0.2);
    layer('drip', 'drip', [['bandpass', 1100, 1.2]], 1, 0.4);
    layer('wind', 'pink', [['lowpass', 380, 0.5]], 0.5, 0.4);
    // mains hum for electricity
    const hum = ctx.createOscillator();
    hum.type = 'sawtooth';
    hum.frequency.value = 60;
    const hf = ctx.createBiquadFilter();
    hf.type = 'bandpass'; hf.frequency.value = 480; hf.Q.value = 2;
    const hg = ctx.createGain();
    hg.gain.value = 0;
    const hp = ctx.createStereoPanner();
    hum.connect(hf).connect(hg).connect(hp).connect(this.bus);
    hum.start();
    this.layers.hum = { gain: hg, pan: hp, level: 0, panV: 0 };
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : 0.75, this.ctx.currentTime, 0.05);
  }

  private set(name: string, target: number, pan: number, attack = 0.08, release = 0.35, maxGain = 1) {
    const L = this.layers[name];
    if (!L || !this.ctx) return;
    const tau = target > L.level ? attack : release;
    L.level += (target - L.level) * Math.min(1, 1 / 60 / tau);
    L.panV += (pan - L.panV) * 0.1;
    const t = this.ctx.currentTime;
    L.gain.gain.setTargetAtTime(L.level * maxGain, t, 0.05);
    L.pan.pan.setTargetAtTime(Math.max(-0.9, Math.min(0.9, L.panV)), t, 0.1);
  }

  update(sim: Simulation, app: App, dt: number) {
    const ctx = this.ctx;
    if (!ctx || this.muted) return;
    const fresh = sim.statsSerial !== this.lastSerial;
    if (!fresh) return;
    this.lastSerial = sim.statsSerial;
    const st = sim.lastStats;
    const paused = sim.settings.paused;
    const cnt = (k: number) => (paused ? 0 : st[k * 2] / Math.max(1, sim.settings.passes));
    const pan = (k: number) => { const c = st[k * 2]; return c > 0 ? app.panFor((st[k * 2 + 1] / c) * 16) : 0; };
    const sat = (c: number, k: number) => 1 - Math.exp(-c / k);

    const crackle = cnt(Snd.Crackle);
    this.set('roar', sat(crackle, 2500) * 0.6, pan(Snd.Crackle), 0.3, 0.8);
    this.set('crackle', sat(crackle, 700) * 0.8, pan(Snd.Crackle), 0.1, 0.5);
    const lf = this.layers.roar.filter;
    if (lf) lf.frequency.setTargetAtTime(380 + sat(crackle, 6000) * 900, ctx.currentTime, 0.2);
    this.set('flow', sat(cnt(Snd.Flow), 9000) * 0.32, pan(Snd.Flow), 0.15, 0.6);
    this.set('pour', sat(cnt(Snd.Pour), 3000) * 0.22, pan(Snd.Pour), 0.05, 0.25);
    this.set('hiss', sat(cnt(Snd.Sizzle) + cnt(Snd.Hiss), 120) * 0.35, pan(Snd.Sizzle), 0.03, 0.4);
    this.set('fizz', sat(cnt(Snd.Fizz), 150) * 0.5, pan(Snd.Fizz), 0.05, 0.3);
    const zap = cnt(Snd.Zap);
    this.set('buzzc', sat(zap, 400) * 0.45, pan(Snd.Zap), 0.02, 0.15);
    this.set('hum', sat(zap, 1500) * 0.06, pan(Snd.Zap), 0.05, 0.2);
    this.set('drip', sat(cnt(Snd.Splash), 30) * 0.5, pan(Snd.Splash), 0.02, 0.3);
    this.set('wind', 0.06 + Math.min(0.2, Math.abs(sim.settings.breeze) * 0.3), 0, 1, 1);

    // explosions as one-shots
    this.boomBudget = Math.min(3, this.boomBudget + dt * 6);
    const boom = st[Snd.Boom * 2];
    if (boom > 0 && this.boomBudget >= 1 && !paused) {
      this.boomBudget -= 1;
      this.boom(Math.min(1, Math.sqrt(boom) / 18), pan(Snd.Boom));
    }
    this.splashBudget += dt;
    this.zapBudget += dt;
    if (zap > 50 && this.zapBudget > 0.07 && Math.random() < sat(zap, 800)) { this.zapBudget = 0; this.zap(pan(Snd.Zap)); }
    if (cnt(Snd.Freeze) > 0 && this.splashBudget > 0.12) { this.splashBudget = 0; this.tink(pan(Snd.Freeze)); }
  }

  private shot(buf: string, rate: number, filter: [BiquadFilterType, number, number], gain: number, decay: number, pan: number, send: number, sweepTo?: number) {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.buffers[buf];
    src.playbackRate.value = rate;
    const f = ctx.createBiquadFilter();
    f.type = filter[0]; f.frequency.value = filter[1]; f.Q.value = filter[2];
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + decay);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0008, t + decay);
    const p = ctx.createStereoPanner();
    p.pan.value = Math.max(-0.9, Math.min(0.9, pan));
    src.connect(f).connect(g).connect(p).connect(this.bus);
    const s = ctx.createGain();
    s.gain.value = send;
    p.connect(s).connect(this.verb);
    src.start(t, Math.random() * 2);
    src.stop(t + decay + 0.05);
    return { t, p };
  }

  boom(size: number, pan: number) {
    const ctx = this.ctx!;
    const s = Math.max(0.15, size);
    this.shot('white', 1, ['lowpass', 5000, 0.7], 0.9 * s, 0.12 + 0.2 * s, pan, 0.2, 400);
    this.shot('brown', 0.7, ['lowpass', 900, 0.8], 1.4 * s, 0.6 + 1.6 * s, pan, 0.6, 60);
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(90, t);
    o.frequency.exponentialRampToValueAtTime(28, t + 0.6 + s);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.9 * s, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.7 + s);
    o.connect(g).connect(this.bus);
    o.start(t);
    o.stop(t + 1 + s);
  }

  thunder(pan: number, intensity: number, dist: number) {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx;
    // the crack is immediate; the rumble arrives later the further away (higher) the strike is
    this.shot('white', 1, ['highpass', 1200, 0.6], 0.7 * intensity, 0.18, pan, 0.4);
    this.shot('white', 0.6, ['bandpass', 2200, 0.8], 0.5 * intensity, 0.4, pan, 0.6, 500);
    const delay = 0.15 + (1 - dist) * 0.5;
    const t = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.buffers.brown;
    src.playbackRate.value = 0.55;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass'; f.frequency.value = 420; f.Q.value = 0.8;
    const g = ctx.createGain();
    const len = 2.8 + intensity * 1.5;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(1.1 * intensity, t + 0.08);
    for (let k = 1; k < 8; k++) g.gain.linearRampToValueAtTime((0.4 + Math.random() * 0.6) * intensity * (1 - k / 8), t + (k * len) / 8);
    g.gain.linearRampToValueAtTime(0, t + len);
    const p = ctx.createStereoPanner();
    p.pan.value = pan * 0.7;
    src.connect(f).connect(g).connect(p).connect(this.bus);
    const s = ctx.createGain();
    s.gain.value = 0.7;
    p.connect(s).connect(this.verb);
    src.start(t, Math.random());
    src.stop(t + len + 0.1);
  }

  private zap(pan: number) {
    this.shot('white', 1, ['bandpass', 2500 + Math.random() * 3000, 3], 0.25, 0.05 + Math.random() * 0.06, pan, 0.1);
  }

  private tink(pan: number) {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.value = 2400 + Math.random() * 2400;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.05, t);
    g.gain.exponentialRampToValueAtTime(0.0005, t + 0.4);
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    o.connect(g).connect(p).connect(this.bus);
    const s = ctx.createGain();
    s.gain.value = 0.5;
    p.connect(s).connect(this.verb);
    o.start(t);
    o.stop(t + 0.45);
  }
}
