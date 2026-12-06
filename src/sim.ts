// Simulation orchestration: owns all simulation buffers and records one frame of compute work.
import common from './shaders/common.wgsl';
import simSrc from './shaders/sim.wgsl';
import elecSrc from './shaders/elec.wgsl';
import partSrc from './shaders/particles.wgsl';
import explodeSrc from './shaders/explode.wgsl';
import boltSrc from './shaders/bolt.wgsl';
import airSrc from './shaders/air.wgsl';
import { buildPropsBuffer, buildReactionTable, wgslConstants } from './elements';
import { bind, buffer, compute, makeLayout, shader, SimParams, STORAGE, UniformRing, wg } from './gpu';

export const enum Tool { Paint = 0, Erase = 1, Heat = 2, Cool = 3, Spark = 4, Launch = 5 }
export interface PaintOp { ax: number; ay: number; bx: number; by: number; radius: number; element: number; tool: Tool; replace: boolean; prob: number; strength: number; vel?: [number, number, number] }
export interface BoltOp { sx: number; sy: number; tx: number; ty: number; intensity: number }
export interface BlastOp { x: number; y: number; power: number }
export interface WindOp { x: number; y: number; radius: number; dx: number; dy: number; strength: number }
export interface FrameOps { paints: PaintOp[]; bolts: BoltOp[]; blasts: BlastOp[]; wind: WindOp | null }

export interface SimSettings { passes: number; flowPasses: number; elecIters: number; airSubsteps: number; gravity: number; ambient: number; rain: number; breeze: number; paused: boolean }

export const SIM_UNIFORM_SIZE = 128;
const MAX_PARTICLES = 1 << 18;
const CTR_BYTES = 80 * 4;
const ST_BASE = 16, EV_BASE = 4;

export function prelude() { return wgslConstants() + common; }

export class Simulation {
  readonly AW: number;
  readonly AH: number;
  readonly cells: GPUBuffer;
  readonly elec: GPUBuffer[];
  readonly flash: GPUBuffer;
  readonly pbuf: GPUBuffer;
  readonly props: GPUBuffer;
  readonly maxParticles = MAX_PARTICLES;
  private parts: GPUBuffer[];
  private ctr: GPUBuffer; // [0..1] particle counts, [4..5] event counts, [16..79] stats
  private events: GPUBuffer;
  private react: GPUBuffer;
  private airVel: GPUBuffer[];
  private airPres: GPUBuffer[];
  private cpuEv: GPUBuffer;
  private staging: { buf: GPUBuffer; busy: boolean }[] = [];

  private pl: Record<string, GPUComputePipeline> = {};
  private bg: Record<string, GPUBindGroup> = {};

  frame = 0;
  private parity = 0;
  private psrc = 0;
  private tick = 0;
  lastStats: Uint32Array = new Uint32Array(64);
  particleCount = 0;
  statsSerial = 0;

  settings: SimSettings = { passes: 8, flowPasses: 8, elecIters: 4, airSubsteps: 2, gravity: 0.16, ambient: 20, rain: 0, breeze: 0, paused: false };

  constructor(private device: GPUDevice, readonly W: number, readonly H: number, private ring: UniformRing) {
    const n = W * H;
    this.AW = Math.ceil(W / 4);
    this.AH = Math.ceil(H / 4);
    const cellsN = W * H;
    this.settings.passes = cellsN > 3_000_000 ? 4 : cellsN > 1_200_000 ? 6 : 8;
    if (cellsN > 3_000_000) { this.settings.elecIters = 2; this.settings.flowPasses = 2; }
    const an = this.AW * this.AH;
    this.cells = buffer(device, n * 8, STORAGE, 'cells');
    this.elec = [buffer(device, n * 4, STORAGE, 'elecA'), buffer(device, n * 4, STORAGE, 'elecB')];
    this.flash = buffer(device, n * 4, STORAGE, 'flash');
    this.pbuf = buffer(device, n * 4, STORAGE, 'pbuf');
    this.parts = [buffer(device, MAX_PARTICLES * 32, STORAGE, 'partsA'), buffer(device, MAX_PARTICLES * 32, STORAGE, 'partsB')];
    this.ctr = buffer(device, CTR_BYTES, STORAGE, 'counters');
    this.events = buffer(device, 512 * 16, STORAGE, 'events');
    this.airVel = [buffer(device, an * 8, STORAGE, 'velA'), buffer(device, an * 8, STORAGE, 'velB')];
    this.airPres = [buffer(device, an * 4, STORAGE, 'presA'), buffer(device, an * 4, STORAGE, 'presB')];
    this.cpuEv = buffer(device, 16 * 16, STORAGE, 'cpuEv');
    const props = buildPropsBuffer();
    this.props = buffer(device, props.byteLength, STORAGE, 'props');
    device.queue.writeBuffer(this.props, 0, props);
    const react = buildReactionTable();
    this.react = buffer(device, react.byteLength, STORAGE, 'react');
    device.queue.writeBuffer(this.react, 0, react);
    for (let i = 0; i < 3; i++) {
      this.staging.push({ buf: device.createBuffer({ size: CTR_BYTES, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }), busy: false });
    }

    const pre = prelude();
    const U = { buffer: ring.buffer, size: SIM_UNIFORM_SIZE };
    const B = (b: GPUBuffer) => ({ buffer: b });

    // CA + paint
    const simL = makeLayout(device, ['ud', 's', 'r', 'r', 's', 'r', 's', 's', 's', 's']);
    const simM = shader(device, 'sim', pre + simSrc);
    this.pl.step = compute(device, simM, 'step', simL);
    this.pl.paint = compute(device, simM, 'paint', simL);
    this.pl.flow = compute(device, simM, 'flow', simL);
    for (const d of [0, 1]) {
      this.bg['sim' + d] = bind(device, simL, [U, B(this.cells), B(this.props), B(this.react), B(this.elec[0]), B(this.airVel[0]), B(this.parts[d]), B(this.ctr), B(this.events), B(this.flash)]);
    }
    // electricity
    const elecL = makeLayout(device, ['ud', 'r', 'r', 'r', 's']);
    this.pl.elec = compute(device, shader(device, 'elec', pre + elecSrc), 'main', elecL);
    for (const k of [0, 1]) this.bg['elec' + k] = bind(device, elecL, [U, B(this.cells), B(this.props), B(this.elec[k]), B(this.elec[1 - k])]);
    // particles
    const partL = makeLayout(device, ['ud', 's', 'r', 'r', 's', 's', 'r', 's']);
    const partM = shader(device, 'particles', pre + partSrc);
    this.pl.pupdate = compute(device, partM, 'update', partL);
    this.pl.psplat = compute(device, partM, 'splat', partL);
    for (const s of [0, 1]) {
      this.bg['part' + s] = bind(device, partL, [U, B(this.cells), B(this.props), B(this.parts[s]), B(this.parts[1 - s]), B(this.ctr), B(this.airVel[0]), B(this.pbuf)]);
    }
    // explosions
    const exL = makeLayout(device, ['ud', 's', 'r', 'r', 's', 's', 's', 'r']);
    this.pl.explode = compute(device, shader(device, 'explode', pre + explodeSrc), 'main', exL);
    for (const d of [0, 1]) {
      this.bg['ex' + d] = bind(device, exL, [U, B(this.cells), B(this.props), B(this.events), B(this.ctr), B(this.parts[d]), B(this.flash), B(this.cpuEv)]);
    }
    // lightning
    const boltL = makeLayout(device, ['ud', 's', 'r', 's', 's', 's', 's']);
    this.pl.bolt = compute(device, shader(device, 'bolt', pre + boltSrc), 'main', boltL);
    this.bg.bolt = bind(device, boltL, [U, B(this.cells), B(this.props), B(this.elec[0]), B(this.flash), B(this.events), B(this.ctr)]);
    // air
    const airL = makeLayout(device, ['ud', 'r', 'r', 'r', 'r', 's', 's', 'r', 'r', 'r']);
    const airM = shader(device, 'air', pre + airSrc);
    this.pl.airVel = compute(device, airM, 'vel', airL);
    this.pl.airPres = compute(device, airM, 'pres', airL);
    for (const k of [0, 1]) {
      this.bg['air' + k] = bind(device, airL, [U, B(this.cells), B(this.props), B(this.airVel[k]), B(this.airPres[k]), B(this.airVel[1 - k]), B(this.airPres[1 - k]), B(this.events), B(this.ctr), B(this.cpuEv)]);
    }
  }

  /** Replace the whole grid (scene load). */
  load(data: Uint32Array<ArrayBuffer>) {
    const q = this.device.queue;
    q.writeBuffer(this.cells, 0, data);
    const enc = this.device.createCommandEncoder();
    for (const b of [...this.elec, this.flash, this.pbuf, this.ctr, ...this.airVel, ...this.airPres]) enc.clearBuffer(b);
    q.submit([enc.finish()]);
  }

  base(): SimParams {
    const s = this.settings;
    return {
      W: this.W, H: this.H, frame: this.frame, pass: 0, ox: 0, oy: 0, seed: (Math.random() * 0xffffffff) >>> 0, flags: 0,
      AW: this.AW, AH: this.AH, maxParticles: this.maxParticles, parity: this.parity,
      gravity: s.gravity, ambient: s.ambient, rain: s.rain, time: performance.now() / 1000,
      p0: [0, 0, 0, 0], p1: [0, 0, 0, 0], p2: [0, 0, 0, 0], p3: [0, 0, 0, 0],
    };
  }

  step(enc: GPUCommandEncoder, ops: FrameOps) {
    const s = this.settings;
    const ring = this.ring;
    const pdst = 1 - this.psrc;
    const p = this.parity;
    const base = this.base();
    const rnd = () => (Math.random() * 0xffffffff) >>> 0;

    enc.clearBuffer(this.ctr, pdst * 4, 4);
    enc.clearBuffer(this.ctr, (EV_BASE + p) * 4, 4);
    enc.clearBuffer(this.ctr, ST_BASE * 4, 64 * 4);
    enc.clearBuffer(this.pbuf);

    const blasts = ops.blasts.slice(0, 16);
    if (blasts.length) {
      const d = new Float32Array(blasts.length * 4);
      blasts.forEach((b, i) => d.set([b.x, b.y, b.power, 0], i * 4));
      this.device.queue.writeBuffer(this.cpuEv, 0, d);
    }
    const ncpu = blasts.length;

    const pass = enc.beginComputePass();
    for (const b of ops.bolts) {
      const off = ring.alloc({ ...base, seed: rnd(), p0: [b.sx, b.sy, b.tx, b.ty], p1: [b.intensity, 0, 0, 0] });
      pass.setPipeline(this.pl.bolt);
      pass.setBindGroup(0, this.bg.bolt, [off]);
      pass.dispatchWorkgroups(1);
    }
    for (const op of ops.paints) {
      const off = ring.alloc({ ...base, seed: rnd(), p0: [op.ax, op.ay, op.bx, op.by], p1: [op.radius, op.prob, op.strength, 0], p2: [pdst, op.element, op.tool, op.replace ? 1 : 0], p3: op.vel ? [op.vel[0], op.vel[1], op.vel[2], 0] : [0, 0, 0, 0] });
      pass.setPipeline(this.pl.paint);
      pass.setBindGroup(0, this.bg['sim' + pdst], [off]);
      const w = Math.abs(op.bx - op.ax) + op.radius * 2 + 3;
      const h = Math.abs(op.by - op.ay) + op.radius * 2 + 3;
      pass.dispatchWorkgroups(wg(w, 8), wg(h, 8));
    }
    if (!s.paused) {
      // air
      const sub = Math.max(2, s.airSubsteps & ~1);
      const wind = ops.wind;
      for (let i = 0; i < sub; i++) {
        const off = ring.alloc({
          ...base, seed: rnd(),
          p0: [s.breeze, 0, 0, 0],
          p1: wind ? [wind.x, wind.y, wind.radius, wind.strength] : [0, 0, 0, 0],
          p2: [0, 0, ncpu, i === 0 ? 1 : 0],
          p3: wind ? [wind.dx, wind.dy, 1 / sub, 0] : [0, 0, 1 / sub, 0],
        });
        const k = i % 2;
        pass.setBindGroup(0, this.bg['air' + k], [off]);
        pass.setPipeline(this.pl.airVel);
        pass.dispatchWorkgroups(wg(this.AW, 16), wg(this.AH, 16));
        pass.setPipeline(this.pl.airPres);
        pass.dispatchWorkgroups(wg(this.AW, 16), wg(this.AH, 16));
      }
      // explosions from last frame + tools
      {
        const off = ring.alloc({ ...base, seed: rnd(), p2: [pdst, 0, ncpu, 0] });
        pass.setPipeline(this.pl.explode);
        pass.setBindGroup(0, this.bg['ex' + pdst], [off]);
        pass.dispatchWorkgroups(256 + ncpu);
      }
      // electricity (even number of iterations so elec[0] stays current)
      const iters = Math.max(2, s.elecIters & ~1);
      pass.setPipeline(this.pl.elec);
      for (let i = 0; i < iters; i++) {
        const off = ring.alloc({ ...base, seed: rnd(), p2: [0, this.tick++, 0, 0] });
        pass.setBindGroup(0, this.bg['elec' + (i % 2)], [off]);
        pass.dispatchWorkgroups(wg(this.W, 16), wg(this.H, 16));
      }
      // cellular automaton
      pass.setPipeline(this.pl.step);
      const bx = wg(Math.floor(this.W / 2) + 1, 8), by = wg(Math.floor(this.H / 2) + 1, 8);
      for (let i = 0; i < s.passes; i++) {
        const o = (i + this.frame) % 2;
        const off = ring.alloc({ ...base, pass: i, ox: o, oy: o, seed: rnd(), p2: [pdst, 0, 0, 0] });
        pass.setBindGroup(0, this.bg['sim' + pdst], [off]);
        pass.dispatchWorkgroups(bx, by);
        // interleave liquid flow passes
        if (i % 2 === 1 && s.flowPasses > 0) {
          pass.setPipeline(this.pl.flow);
          const fthreads = (Math.floor(this.W / 32) + 2) * this.H;
          for (let f = 0; f < Math.ceil(s.flowPasses / Math.max(1, s.passes / 2)); f++) {
            const offF = ring.alloc({ ...base, ox: (f + i) % 2, seed: rnd(), p2: [pdst, 0, 0, 0] });
            pass.setBindGroup(0, this.bg['sim' + pdst], [offF]);
            pass.dispatchWorkgroups(wg(fthreads, 64));
          }
          pass.setPipeline(this.pl.step);
        }
      }
    }
    // particles: update src -> dst, then splat dst for rendering
    {
      if (!s.paused) {
        const off = ring.alloc({ ...base, seed: rnd(), p2: [pdst, this.psrc, 0, 0] });
        pass.setBindGroup(0, this.bg['part' + this.psrc], [off]);
        pass.setPipeline(this.pl.pupdate);
        pass.dispatchWorkgroups(this.maxParticles / 256);
      } else {
        // paused: draw the frozen source list (bound in the dst slot)
        const off = ring.alloc({ ...base, seed: rnd(), p2: [this.psrc, pdst, 0, 0] });
        pass.setBindGroup(0, this.bg['part' + pdst], [off]);
      }
      pass.setPipeline(this.pl.psplat);
      pass.dispatchWorkgroups(this.maxParticles / 256);
    }
    pass.end();

    const st = this.staging.find((x) => !x.busy);
    if (st) {
      enc.copyBufferToBuffer(this.ctr, 0, st.buf, 0, CTR_BYTES);
      st.busy = true;
      this.pendingStaging = st;
    }
    if (!s.paused) {
      this.psrc = pdst;
      this.parity ^= 1;
    }
    this.frame++;
  }

  private pendingStaging: { buf: GPUBuffer; busy: boolean } | null = null;
  private pdstForRead = 0;

  /** Call after queue.submit(). */
  afterSubmit() {
    const st = this.pendingStaging;
    this.pendingStaging = null;
    if (!st) return;
    const idx = this.psrc; // the dst written this frame (already swapped)
    this.pdstForRead = idx;
    st.buf.mapAsync(GPUMapMode.READ).then(() => {
      const a = new Uint32Array(st.buf.getMappedRange().slice(0));
      st.buf.unmap();
      st.busy = false;
      this.lastStats = a.subarray(ST_BASE, ST_BASE + 64);
      this.particleCount = Math.min(a[this.pdstForRead], this.maxParticles);
      this.statsSerial++;
    }).catch(() => { st.busy = false; });
  }

  /** Read back the whole cell grid (for save files / tests). */
  async readCells(): Promise<Uint32Array<ArrayBuffer>> {
    const size = this.W * this.H * 8;
    const rb = this.device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(this.cells, 0, rb, 0, size);
    this.device.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ);
    const out = new Uint32Array(rb.getMappedRange().slice(0));
    rb.unmap();
    rb.destroy();
    return out;
  }

  destroy() {
    for (const b of [this.cells, ...this.elec, this.flash, this.pbuf, ...this.parts, this.ctr, this.events, this.react, ...this.airVel, ...this.airPres, this.cpuEv, this.props, ...this.staging.map((s) => s.buf)]) b.destroy();
  }
}
