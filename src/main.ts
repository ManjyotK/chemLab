import { UniformRing } from './gpu';
import { Simulation, FrameOps, Tool } from './sim';
import { Renderer, LOOKS, Camera } from './render';
import { ELEMENTS, ID, Kind } from './elements';
import { ATTRACT_ORDER, Cue, Scene, sceneById, SCENES, ScriptApi } from './scenes';
import { UI } from './ui';
import { Audio } from './audio';

const params = new URLSearchParams(location.search);
const w = window as any;
const SHOT = params.has('shot');

export type ToolId = 'brush' | 'erase' | 'heat' | 'cool' | 'spark' | 'lightning' | 'blast' | 'wind';
export const SIZES: Record<string, [number, number]> = { S: [640, 400], M: [1024, 640], L: [1600, 1000], XL: [2560, 1600] };
const DT = 1 / 60;

export class App {
  ring: UniformRing;
  sim!: Simulation;
  renderer!: Renderer;
  cam: Camera = { x: 0, y: 0, zoom: 1 };
  dpr = Math.min(devicePixelRatio || 1, 2);
  scene!: Scene;
  sceneTime = 0;
  private cues: Cue[] = [];
  private cueIdx = 0;
  private stormNext = 3;
  private ops: FrameOps = { paints: [], bolts: [], blasts: [], wind: null };
  ui!: UI;
  audio = new Audio();

  // user state
  tool: ToolId = 'brush';
  element = ID.SAND;
  brush = 6;
  replace = false;
  storm = false;
  speed = 1;
  attract = (!SHOT && !params.has('scene')) || params.has('attract');
  private acc = 0;
  private lastT = 0;
  private fpsT = 0;
  private fpsN = 0;
  fps = 0;
  stepsPerSec = 0;
  private stepN = 0;
  sizeKey = params.get('size')?.toUpperCase() ?? 'M';
  private pointer = { x: 0, y: 0, wx: 0, wy: 0, buttons: 0, lastWx: NaN, lastWy: NaN, inside: false, lastBolt: 0 };
  private keys = new Set<string>();
  stepOnce = false;
  pendingShot = false;

  constructor(readonly device: GPUDevice, readonly ctx: GPUCanvasContext, readonly canvas: HTMLCanvasElement, readonly format: GPUTextureFormat) {
    this.ring = new UniformRing(device, 1024);
    this.createWorld(this.sizeKey);
    this.ui = new UI(this);
    this.bindInput();
    addEventListener('resize', () => this.resize());
    this.resize();
    this.loadScene(params.get('scene') ?? ATTRACT_ORDER[0]);
    if (params.get('look')) this.renderer.look = LOOKS[params.get('look')!];
    this.renderer.viewMode = Number(params.get('view') ?? 0);
    this.ui.setAttract(this.attract);
  }

  createWorld(key: string) {
    this.sizeKey = SIZES[key] ? key : 'M';
    const [W, H] = SIZES[this.sizeKey];
    const look = this.renderer?.look;
    this.sim?.destroy();
    this.sim = new Simulation(this.device, W, H, this.ring);
    this.renderer = new Renderer(this.device, this.sim, this.ring, this.format);
    if (look) this.renderer.look = look;
  }

  setSize(key: string) {
    this.createWorld(key);
    this.resize();
    this.loadScene(this.scene.id);
  }

  resize() {
    this.canvas.width = Math.floor(innerWidth * this.dpr);
    this.canvas.height = Math.floor(innerHeight * this.dpr);
    this.fitCamera();
  }

  fitCamera() {
    const { W, H } = this.sim;
    const cw = this.canvas.width, ch = this.canvas.height;
    const z = Math.min(cw / W, ch / H);
    this.cam.zoom = z;
    this.cam.x = -(cw / z - W) / 2;
    this.cam.y = -(ch / z - H) / 2;
    const c = params.get('cam');
    if (c) {
      const [x, y, zz] = c.split(',').map(Number);
      this.cam.zoom = zz; this.cam.x = x - cw / zz / 2; this.cam.y = y - ch / zz / 2;
    }
  }

  loadScene(id: string) {
    const sc = sceneById(id);
    this.scene = sc;
    const { grid, cues } = sc.build(this.sim.W, this.sim.H);
    this.sim.load(grid.data);
    this.cues = cues.slice().sort((a, b) => a.t - b.t);
    this.cueIdx = 0;
    this.sceneTime = 0;
    Object.assign(this.sim.settings, { rain: 0, ambient: 20, breeze: 0 }, sc.settings ?? {});
    this.renderer.look = LOOKS[sc.look];
    this.storm = !!sc.storm;
    this.stormNext = sc.storm ? sc.storm.min : 3;
    this.ui?.onScene(sc);
  }

  // ---------------------------------------------------------------- script api
  api: ScriptApi = {
    blast: (x, y, power) => { this.ops.blasts.push({ x, y, power }); },
    bolt: (sx, sy, tx, ty, intensity = 1) => {
      this.ops.bolts.push({ sx, sy, tx, ty, intensity });
      this.renderer.skyFlash = Math.max(this.renderer.skyFlash, 0.8 * intensity);
      this.audio.thunder(this.panFor(tx), intensity, this.distanceFor(ty));
    },
    paint: (x, y, r, key, prob = 1, x2, y2) => {
      this.ops.paints.push({ ax: x, ay: y, bx: x2 ?? x, by: y2 ?? y, radius: r, element: ID[key], tool: key === 'EMPTY' ? Tool.Erase : Tool.Paint, replace: true, prob, strength: 0 });
    },
    heat: (x, y, r, amount) => { this.ops.paints.push({ ax: x, ay: y, bx: x, by: y, radius: r, element: 0, tool: Tool.Heat, replace: false, prob: 1, strength: amount }); },
    spark: (x, y, r) => { this.ops.paints.push({ ax: x, ay: y, bx: x, by: y, radius: r, element: 0, tool: Tool.Spark, replace: false, prob: 1, strength: 0 }); },
    launch: (x, y, r, vx, vy, spread, prob = 1) => { this.ops.paints.push({ ax: x, ay: y, bx: x, by: y, radius: r, element: 0, tool: Tool.Launch, replace: false, prob, strength: 0, vel: [vx, vy, spread] }); },
  };

  panFor(wx: number) {
    const vw = this.canvas.width / this.cam.zoom;
    return Math.max(-1, Math.min(1, ((wx - this.cam.x) / vw) * 2 - 1));
  }
  distanceFor(wy: number) { return Math.max(0, Math.min(1, wy / this.sim.H)); }

  // ---------------------------------------------------------------- input
  screenToWorld(px: number, py: number) {
    return { x: this.cam.x + (px * this.dpr) / this.cam.zoom, y: this.cam.y + (py * this.dpr) / this.cam.zoom };
  }

  private bindInput() {
    const c = this.canvas;
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('pointerdown', (e) => {
      try { c.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
      this.audio.unlock();
      if (this.attract) { this.exitAttract(); return; }
      const p = this.screenToWorld(e.clientX, e.clientY);
      Object.assign(this.pointer, { buttons: e.buttons, wx: p.x, wy: p.y, lastWx: p.x, lastWy: p.y, x: e.clientX, y: e.clientY });
      if (e.button === 0) this.toolDown(p.x, p.y);
    });
    c.addEventListener('pointermove', (e) => {
      const p = this.screenToWorld(e.clientX, e.clientY);
      if (this.pointer.buttons & 4) {
        this.cam.x -= ((e.clientX - this.pointer.x) * this.dpr) / this.cam.zoom;
        this.cam.y -= ((e.clientY - this.pointer.y) * this.dpr) / this.cam.zoom;
      }
      Object.assign(this.pointer, { x: e.clientX, y: e.clientY, wx: p.x, wy: p.y, buttons: e.buttons, inside: true });
    });
    c.addEventListener('pointerup', (e) => { this.pointer.buttons = e.buttons; this.pointer.lastWx = NaN; });
    c.addEventListener('pointerleave', () => { this.pointer.inside = false; });
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (e.altKey) {
        this.brush = Math.max(1, Math.min(60, this.brush * Math.exp(-e.deltaY * 0.002)));
        this.ui.sync();
        return;
      }
      const before = this.screenToWorld(e.clientX, e.clientY);
      const f = Math.exp(-e.deltaY * 0.0015);
      const minZ = Math.min(this.canvas.width / this.sim.W, this.canvas.height / this.sim.H) * 0.9;
      this.cam.zoom = Math.max(minZ, Math.min(48, this.cam.zoom * f));
      const after = this.screenToWorld(e.clientX, e.clientY);
      this.cam.x += before.x - after.x;
      this.cam.y += before.y - after.y;
    }, { passive: false });
    addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      this.keys.add(e.code);
      this.audio.unlock();
      if (this.attract && !e.metaKey && !e.ctrlKey) { this.exitAttract(); if (e.code !== 'KeyN') return; }
      this.ui.onKey(e);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => { this.keys.clear(); this.pointer.buttons = 0; });
  }

  get pointerWorld() { return this.pointer.inside ? { x: this.pointer.wx, y: this.pointer.wy } : null; }

  private toolDown(x: number, y: number) {
    if (this.tool === 'lightning') this.fireBolt(x, y);
    if (this.tool === 'blast') this.api.blast(x, y, Math.max(3, this.brush * 0.9));
  }

  private fireBolt(x: number, y: number) {
    this.api.bolt(x + (Math.random() - 0.5) * 120, Math.max(0, this.cam.y), x, y, 1);
    this.pointer.lastBolt = performance.now();
  }

  private applyInput(dt: number) {
    const p = this.pointer;
    const pan = (900 / this.cam.zoom) * dt;
    if (!this.keys.has('MetaLeft') && !this.keys.has('ControlLeft')) {
      if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) this.cam.x -= pan;
      if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) this.cam.x += pan;
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) this.cam.y -= pan;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) this.cam.y += pan;
    }
    if (!(p.buttons & 3)) return;
    const ax = isNaN(p.lastWx) ? p.wx : p.lastWx;
    const ay = isNaN(p.lastWy) ? p.wy : p.lastWy;
    const erase = (p.buttons & 2) !== 0 || this.tool === 'erase';
    const replace = this.replace || this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    const r = this.brush;
    if (erase) {
      this.ops.paints.push({ ax, ay, bx: p.wx, by: p.wy, radius: r, element: 0, tool: Tool.Erase, replace: true, prob: 1, strength: 0 });
    } else if (this.tool === 'brush') {
      const k = ELEMENTS[this.element].kind;
      const prob = k === Kind.Static ? 1 : k === Kind.Powder ? 0.45 : k === Kind.Liquid ? 0.55 : 0.3;
      this.ops.paints.push({ ax, ay, bx: p.wx, by: p.wy, radius: r, element: this.element, tool: Tool.Paint, replace, prob, strength: 0 });
    } else if (this.tool === 'heat' || this.tool === 'cool') {
      this.ops.paints.push({ ax, ay, bx: p.wx, by: p.wy, radius: r, element: 0, tool: this.tool === 'heat' ? Tool.Heat : Tool.Cool, replace: false, prob: 1, strength: 30 });
    } else if (this.tool === 'spark') {
      this.ops.paints.push({ ax, ay, bx: p.wx, by: p.wy, radius: r, element: 0, tool: Tool.Spark, replace: false, prob: 1, strength: 0 });
    } else if (this.tool === 'lightning') {
      if (performance.now() - p.lastBolt > 260) this.fireBolt(p.wx, p.wy);
    } else if (this.tool === 'wind') {
      const dx = p.wx - ax, dy = p.wy - ay;
      const l = Math.hypot(dx, dy);
      if (l > 0.01) this.ops.wind = { x: p.wx, y: p.wy, radius: r * 4 + 16, dx: dx / l, dy: dy / l, strength: Math.min(10, l * 1.2) };
    }
    p.lastWx = p.wx;
    p.lastWy = p.wy;
  }

  exitAttract() {
    if (!this.attract) return;
    this.attract = false;
    this.ui.setAttract(false);
  }

  nextScene(dir = 1) {
    const ids = this.attract ? ATTRACT_ORDER : SCENES.map((s) => s.id);
    const i = ids.indexOf(this.scene.id);
    this.loadScene(ids[(i + dir + ids.length) % ids.length]);
  }

  // ---------------------------------------------------------------- frame
  private runCues() {
    while (this.cueIdx < this.cues.length && this.cues[this.cueIdx].t <= this.sceneTime) {
      this.cues[this.cueIdx].run(this.api);
      this.cueIdx++;
    }
    if (this.storm) {
      this.stormNext -= DT;
      if (this.stormNext <= 0) {
        const st = this.scene.storm ?? { min: 3, max: 8 };
        this.stormNext = st.min + Math.random() * (st.max - st.min);
        const W = this.sim.W, H = this.sim.H;
        const x = Math.random() * W;
        this.api.bolt(x, 0, x + (Math.random() - 0.5) * W * 0.15, H * (0.6 + Math.random() * 0.3), 0.8 + Math.random() * 0.5);
      }
    }
    if (this.attract && this.sceneTime > this.scene.duration) {
      this.loadScene(ATTRACT_ORDER[(ATTRACT_ORDER.indexOf(this.scene.id) + 1) % ATTRACT_ORDER.length]);
    }
  }

  frame(now: number) {
    const t = now / 1000;
    const dt = this.lastT ? Math.min(0.1, t - this.lastT) : DT;
    this.lastT = t;
    this.fpsN++;
    if (t - this.fpsT > 0.5) {
      this.fps = this.fpsN / (t - this.fpsT);
      this.stepsPerSec = this.stepN / (t - this.fpsT);
      this.fpsN = 0; this.stepN = 0; this.fpsT = t;
    }

    const settings = this.sim.settings;
    let steps: number;
    if (SHOT) {
      steps = Number(params.get('warp') ?? 1);
    } else {
      this.acc += dt * this.speed;
      steps = Math.min(4, Math.floor(this.acc / DT));
      this.acc -= steps * DT;
      if (this.acc > DT * 4) this.acc = 0;
    }
    this.ring.begin();
    const enc = this.device.createCommandEncoder();
    this.applyInput(dt);
    if (settings.paused) {
      steps = 1; // still records paint ops; sim work is skipped unless stepping
      if (this.stepOnce) { settings.paused = false; }
    } else if (steps === 0 && this.ops.paints.length) {
      steps = 1;
    }
    for (let i = 0; i < steps; i++) {
      if (!settings.paused) { this.sceneTime += DT; this.runCues(); this.stepN++; }
      if (!params.has('nosim')) this.sim.step(enc, this.ops);
      this.ops = { paints: [], bolts: [], blasts: [], wind: null };
    }
    if (this.stepOnce) { settings.paused = true; this.stepOnce = false; }
    this.renderer.skyFlash *= Math.pow(0.02, dt);
    if (!params.has('norender')) this.renderer.render(enc, this.ctx.getCurrentTexture().createView(), this.canvas.width, this.canvas.height, this.cam, t);
    this.ring.flush();
    this.device.queue.submit([enc.finish()]);
    this.sim.afterSubmit();
    this.audio.update(this.sim, this, dt);
    this.ui.frame(dt);
    if (this.pendingShot) { this.pendingShot = false; this.ui.saveScreenshot(); }
    if (SHOT && !params.has('bench') && this.sim.frame >= Number(params.get('frames') ?? 0) && !w.__shotReady) {
      this.device.queue.onSubmittedWorkDone().then(() => (w.__shotReady = true));
    }
  }
}

async function boot() {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('WebGPU is not available here. Try a recent Chrome, Edge or Safari.');
  const device = await adapter.requestDevice({
    requiredLimits: {
      maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
      maxBufferSize: adapter.limits.maxBufferSize,
      maxStorageBuffersPerShaderStage: Math.min(10, adapter.limits.maxStorageBuffersPerShaderStage),
    },
  });
  device.onuncapturederror = (e) => console.error('GPU error:', e.error.message);
  device.lost.then((i) => console.error('device lost', i.message));
  const canvas = document.getElementById('view') as HTMLCanvasElement;
  const ctx = canvas.getContext('webgpu')!;
  const format = navigator.gpu.getPreferredCanvasFormat();
  ctx.configure({ device, format, alphaMode: 'opaque' });
  const app = new App(device, ctx, canvas, format);
  w.__chemlab = { app, debugStats: () => ({ frame: app.sim.frame, particles: app.sim.particleCount, stats: Array.from(app.sim.lastStats), fps: app.fps }) };
  if (params.has('bench')) {
    // Back-to-back frames, waiting for the GPU each time: measures real sim+render cost.
    const n = Number(params.get('bench') || 240);
    const times: number[] = [];
    for (let i = 0; i < n; i++) {
      const t0 = performance.now();
      app.frame(t0);
      await device.queue.onSubmittedWorkDone();
      times.push(performance.now() - t0);
    }
    const warm = times.slice(Math.floor(n / 4)).sort((a, b) => a - b);
    const med = warm[Math.floor(warm.length / 2)], p95 = warm[Math.floor(warm.length * 0.95)];
    console.log(`BENCH ${app.sizeKey} ${app.sim.W}x${app.sim.H} scene=${app.scene.id} canvas=${canvas.width}x${canvas.height} median=${med.toFixed(2)}ms p95=${p95.toFixed(2)}ms particles=${app.sim.particleCount}`);
    w.__shotReady = true;
    return;
  }
  const loop = (now: number) => { app.frame(now); requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
}

boot().catch((e) => {
  console.error(e);
  w.__shotFail = String(e);
  const el = document.getElementById('fatal');
  if (el) { el.textContent = String(e.message ?? e); el.style.display = 'flex'; }
});
