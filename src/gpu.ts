// Small WebGPU helpers: explicit bind group layouts from compact descriptors, a ring of
// dynamically-offset uniform slots, and shader compilation with readable error reporting.

export type Binding =
  | 'ud' // uniform, dynamic offset
  | 'u' // uniform
  | 's' // storage read_write
  | 'r' // storage read-only
  | 't' // sampled float texture
  | 'tu' // sampled unfilterable-float texture
  | 'samp'
  | `st:${GPUTextureFormat}`; // write-only storage texture

export function makeLayout(device: GPUDevice, bindings: (Binding | null)[], visibility: number = GPUShaderStage.COMPUTE): GPUBindGroupLayout {
  const entries: GPUBindGroupLayoutEntry[] = [];
  bindings.forEach((b, i) => {
    if (!b) return;
    const e: GPUBindGroupLayoutEntry = { binding: i, visibility };
    if (b === 'ud') e.buffer = { type: 'uniform', hasDynamicOffset: true };
    else if (b === 'u') e.buffer = { type: 'uniform' };
    else if (b === 's') e.buffer = { type: 'storage' };
    else if (b === 'r') e.buffer = { type: 'read-only-storage' };
    else if (b === 't') e.texture = { sampleType: 'float' };
    else if (b === 'tu') e.texture = { sampleType: 'unfilterable-float' };
    else if (b === 'samp') e.sampler = { type: 'filtering' };
    else if (b.startsWith('st:')) e.storageTexture = { access: 'write-only', format: b.slice(3) as GPUTextureFormat };
    entries.push(e);
  });
  return device.createBindGroupLayout({ entries });
}

const modules = new Map<string, GPUShaderModule>();
export function shader(device: GPUDevice, label: string, code: string): GPUShaderModule {
  const key = label + code.length;
  let m = modules.get(key);
  if (m) return m;
  m = device.createShaderModule({ label, code });
  m.getCompilationInfo().then((info) => {
    for (const msg of info.messages) {
      const lines = code.split('\n');
      const ctx = lines[msg.lineNum - 1] ?? '';
      const text = `[${label}] ${msg.type} ${msg.lineNum}:${msg.linePos} ${msg.message}\n    ${ctx.trim()}`;
      if (msg.type === 'error') console.error(text); else console.warn(text);
    }
  });
  modules.set(key, m);
  return m;
}

export function compute(device: GPUDevice, module: GPUShaderModule, entryPoint: string, layout: GPUBindGroupLayout): GPUComputePipeline {
  return device.createComputePipeline({
    label: entryPoint,
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    compute: { module, entryPoint },
  });
}

export function bind(device: GPUDevice, layout: GPUBindGroupLayout, resources: (GPUBindingResource | null)[], label?: string): GPUBindGroup {
  const entries: GPUBindGroupEntry[] = [];
  resources.forEach((r, i) => { if (r) entries.push({ binding: i, resource: r }); });
  return device.createBindGroup({ layout, entries, label });
}

export function buffer(device: GPUDevice, size: number, usage: number, label?: string): GPUBuffer {
  return device.createBuffer({ size: Math.max(16, Math.ceil(size / 16) * 16), usage, label });
}
export const STORAGE = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;

// Sim uniform struct (128 bytes) written into 256-byte slots of a ring buffer.
export const SLOT = 256;
export class UniformRing {
  readonly buffer: GPUBuffer;
  private data: ArrayBuffer;
  private f: Float32Array;
  private u: Uint32Array;
  private used = 0;
  constructor(private device: GPUDevice, readonly slots = 512) {
    this.buffer = device.createBuffer({ size: slots * SLOT, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'uniform-ring' });
    this.data = new ArrayBuffer(slots * SLOT);
    this.f = new Float32Array(this.data);
    this.u = new Uint32Array(this.data);
  }
  begin() { this.used = 0; }
  /** Allocates a slot initialised from `base` and returns {offset, f, u, o} to patch fields. */
  alloc(base: SimParams): number {
    if (this.used >= this.slots) throw new Error('uniform ring overflow');
    const off = this.used * SLOT;
    const o = off / 4;
    const u = this.u, f = this.f;
    u[o + 0] = base.W; u[o + 1] = base.H; u[o + 2] = base.frame; u[o + 3] = base.pass;
    u[o + 4] = base.ox; u[o + 5] = base.oy; u[o + 6] = base.seed; u[o + 7] = base.flags;
    u[o + 8] = base.AW; u[o + 9] = base.AH; u[o + 10] = base.maxParticles; u[o + 11] = base.parity;
    f[o + 12] = base.gravity; f[o + 13] = base.ambient; f[o + 14] = base.rain; f[o + 15] = base.time;
    f.set(base.p0, o + 16); f.set(base.p1, o + 20); u.set(base.p2, o + 24); f.set(base.p3, o + 28);
    this.used++;
    return off;
  }
  flush() {
    if (this.used) this.device.queue.writeBuffer(this.buffer, 0, this.data, 0, this.used * SLOT);
  }
}

export interface SimParams {
  W: number; H: number; frame: number; pass: number; ox: number; oy: number; seed: number; flags: number;
  AW: number; AH: number; maxParticles: number; parity: number;
  gravity: number; ambient: number; rain: number; time: number;
  p0: number[]; p1: number[]; p2: number[]; p3: number[];
}

export function wg(n: number, size: number) { return Math.ceil(n / size); }
