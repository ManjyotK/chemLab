// Renderer: material shading -> radiance cascades GI -> HDR composite -> bloom -> tonemap.
import shadeSrc from './shaders/shade.wgsl';
import rcSrc from './shaders/rc.wgsl';
import mipSrc from './shaders/mip.wgsl';
import compSrc from './shaders/composite.wgsl';
import postSrc from './shaders/post.wgsl';
import { bind, compute, makeLayout, shader, UniformRing, wg } from './gpu';
import { prelude, Simulation, SIM_UNIFORM_SIZE } from './sim';

export interface Look {
  backdrop: 0 | 1 | 2; // night sky, cave, lab
  sun?: { dir: [number, number]; color: [number, number, number]; sharp: number };
  skyTop: [number, number, number];
  skyHor: [number, number, number];
  skyLight: [number, number, number]; // GI sky radiance
  horizon: number;
  ambient: number;
  stars: number;
  exposure: number;
  bloom: number;
  saturation: number;
  vignette: number;
}

export const LOOKS: Record<string, Look> = {
  night: { sun: { dir: [-0.42, -0.9], color: [1.6, 1.8, 2.4], sharp: 60 }, backdrop: 0, skyTop: [0.002, 0.003, 0.012], skyHor: [0.014, 0.016, 0.04], skyLight: [0.36, 0.45, 0.85], horizon: 0.3, ambient: 0.01, stars: 1, exposure: 1.1, bloom: 0.06, saturation: 1.08, vignette: 0.55 },
  storm: { backdrop: 0, skyTop: [0.004, 0.005, 0.012], skyHor: [0.02, 0.022, 0.035], skyLight: [0.42, 0.5, 0.8], horizon: 0.4, ambient: 0.012, stars: 0.15, exposure: 1.1, bloom: 0.07, saturation: 1.0, vignette: 0.6 },
  dusk: { sun: { dir: [0.93, -0.36], color: [2.6, 1.1, 0.45], sharp: 40 }, backdrop: 0, skyTop: [0.01, 0.012, 0.04], skyHor: [0.12, 0.045, 0.05], skyLight: [0.16, 0.1, 0.12], horizon: 0.3, ambient: 0.01, stars: 0.4, exposure: 1.0, bloom: 0.05, saturation: 1.05, vignette: 0.5 },
  day: { sun: { dir: [-0.5, -0.86], color: [6, 5.4, 4.6], sharp: 50 }, backdrop: 0, skyTop: [0.18, 0.32, 0.6], skyHor: [0.55, 0.62, 0.72], skyLight: [2.2, 2.3, 2.6], horizon: 0.35, ambient: 0.04, stars: 0, exposure: 0.85, bloom: 0.03, saturation: 1.0, vignette: 0.35 },
  cave: { backdrop: 1, skyTop: [0, 0, 0], skyHor: [0, 0, 0], skyLight: [0.0, 0.0, 0.0], horizon: 0, ambient: 0.004, stars: 0, exposure: 1.35, bloom: 0.07, saturation: 1.1, vignette: 0.6 },
  lab: { backdrop: 2, skyTop: [0, 0, 0], skyHor: [0, 0, 0], skyLight: [0.16, 0.16, 0.19], horizon: 0.9, ambient: 0.012, stars: 0, exposure: 1.0, bloom: 0.05, saturation: 1.05, vignette: 0.45 },
};

export interface Camera { x: number; y: number; zoom: number }

const HDR = 'rgba16float';
const IRR_MIPS = 8;

export class Renderer {
  readonly LW: number;
  readonly LH: number;
  readonly lightDiv: number;
  readonly cascades: number;
  private albedo: GPUTexture;
  private emis: GPUTexture;
  private misc: GPUTexture;
  private casc: GPUTexture[];
  private irr: GPUTexture;
  private mipViews: GPUTextureView[] = [];
  private mipBG: GPUBindGroup[] = [];
  private irrMipBG: GPUBindGroup[] = [];
  private shadePL: GPUComputePipeline;
  private shadeBG: GPUBindGroup;
  private mipPL: GPUComputePipeline;
  private rcPL: GPUComputePipeline;
  private resolvePL: GPUComputePipeline;
  private rcBG: GPUBindGroup[] = [];
  private resolveBG: GPUBindGroup;
  private rcU: GPUBuffer;
  private rcDims: { PW: number; PH: number; tiles: number }[] = [];
  private sampler: GPUSampler;
  private compPL: GPURenderPipeline;
  private compL: GPUBindGroupLayout;
  private compU: GPUBuffer;
  private downPL: GPURenderPipeline;
  private upPL: GPURenderPipeline;
  private finalPL: GPURenderPipeline;
  private bloomL: GPUBindGroupLayout;
  private finalL: GPUBindGroupLayout;
  private bloomU: GPUBuffer;
  private finalU: GPUBuffer;
  private screen: { w: number; h: number; hdr: GPUTexture; levels: GPUTexture[]; compBG: GPUBindGroup; downBG: GPUBindGroup[]; upBG: GPUBindGroup[]; finalBG: GPUBindGroup } | null = null;
  mipLevels: number;

  look: Look = LOOKS.night;
  viewMode = 0;
  skyFlash = 0;

  constructor(private device: GPUDevice, private sim: Simulation, private ring: UniformRing, format: GPUTextureFormat) {
    const W = sim.W, H = sim.H;
    this.lightDiv = W * H > 3_000_000 ? 3 : W * H > 1_300_000 ? 2 : 1;
    this.LW = Math.ceil(W / this.lightDiv);
    this.LH = Math.ceil(H / this.lightDiv);
    const L0 = 1.5;
    const diag = Math.hypot(this.LW, this.LH);
    this.cascades = Math.max(3, Math.ceil(Math.log(3 * diag / L0 + 1) / Math.log(4)));
    this.mipLevels = Math.min(Math.floor(Math.log2(Math.max(W, H))) + 1, this.cascades + 2);

    const usage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
    this.albedo = device.createTexture({ size: [W, H], format: HDR, usage, label: 'albedo' });
    this.emis = device.createTexture({ size: [W, H], format: HDR, usage, mipLevelCount: this.mipLevels, label: 'emis' });
    this.misc = device.createTexture({ size: [W, H], format: 'rgba8unorm', usage, label: 'misc' });
    let cw = 0, ch = 0;
    for (let c = 0; c < this.cascades; c++) {
      const PW = Math.ceil(this.LW / 2 ** c), PH = Math.ceil(this.LH / 2 ** c), tiles = 2 ** (c + 1);
      this.rcDims.push({ PW, PH, tiles });
      cw = Math.max(cw, PW * tiles);
      ch = Math.max(ch, PH * tiles);
    }
    this.casc = [0, 1].map((i) => device.createTexture({ size: [cw, ch], format: HDR, usage, label: 'cascade' + i }));
    this.irr = device.createTexture({ size: [this.LW, this.LH], format: HDR, usage, mipLevelCount: IRR_MIPS, label: 'irradiance' });
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });

    const pre = prelude();
    // shade
    const shadeL = makeLayout(device, ['ud', 'r', 'r', 'r', 's', 'r', `st:${HDR}`, `st:${HDR}`, 'st:rgba8unorm']);
    this.shadePL = compute(device, shader(device, 'shade', pre + shadeSrc), 'main', shadeL);
    const B = (b: GPUBuffer) => ({ buffer: b });
    this.shadeBG = bind(device, shadeL, [{ buffer: ring.buffer, size: SIM_UNIFORM_SIZE }, B(sim.cells), B(sim.props), B(sim.elec[0]), B(sim.flash), B(sim.pbuf),
      this.albedo.createView(), this.emis.createView({ baseMipLevel: 0, mipLevelCount: 1 }), this.misc.createView()]);
    // mips
    const mipL = makeLayout(device, ['t', `st:${HDR}`]);
    this.mipPL = compute(device, shader(device, 'mip', mipSrc), 'mip', mipL);
    for (let l = 0; l < this.mipLevels; l++) this.mipViews.push(this.emis.createView({ baseMipLevel: l, mipLevelCount: 1 }));
    for (let l = 1; l < this.mipLevels; l++) this.mipBG.push(bind(device, mipL, [this.mipViews[l - 1], this.mipViews[l]]));
    // radiance cascades
    const rcL = makeLayout(device, ['u', 't', 'samp', 't', `st:${HDR}`]);
    const rcM = shader(device, 'rc', rcSrc);
    this.rcPL = compute(device, rcM, 'cascade', rcL);
    this.resolvePL = compute(device, rcM, 'resolve', rcL);
    this.rcU = device.createBuffer({ size: 256 * (this.cascades + 1), usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const emisAll = this.emis.createView();
    const cv = this.casc.map((t) => t.createView());
    for (let c = 0; c < this.cascades; c++) {
      const out = c % 2, up = 1 - out;
      this.rcBG.push(bind(device, rcL, [{ buffer: this.rcU, offset: 256 * c, size: 112 }, emisAll, this.sampler, cv[up], cv[out]]));
    }
    this.resolveBG = bind(device, rcL, [{ buffer: this.rcU, offset: 256 * this.cascades, size: 112 }, emisAll, this.sampler, cv[0], this.irr.createView({ baseMipLevel: 0, mipLevelCount: 1 })]);
    this.irrMipBG = [];
    for (let l = 1; l < IRR_MIPS; l++) {
      this.irrMipBG.push(bind(device, mipL, [this.irr.createView({ baseMipLevel: l - 1, mipLevelCount: 1 }), this.irr.createView({ baseMipLevel: l, mipLevelCount: 1 })]));
    }

    // composite + post
    const F = GPUShaderStage.FRAGMENT;
    this.compL = makeLayout(device, ['u', 't', 't', 't', 't', 'samp'], F);
    const compM = shader(device, 'composite', compSrc);
    this.compPL = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.compL] }),
      vertex: { module: compM, entryPoint: 'vs' },
      fragment: { module: compM, entryPoint: 'fs', targets: [{ format: HDR }] },
      primitive: { topology: 'triangle-list' },
    });
    this.compU = device.createBuffer({ size: 112, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const postM = shader(device, 'post', postSrc);
    this.bloomL = makeLayout(device, ['t', 'samp', 'u'], F);
    this.finalL = makeLayout(device, ['t', 'samp', null, 't', 'u'], F);
    const rp = (layout: GPUBindGroupLayout, entry: string, format: GPUTextureFormat, additive = false) => device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module: postM, entryPoint: 'vs' },
      fragment: {
        module: postM, entryPoint: entry,
        targets: [{ format, blend: additive ? { color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' } } : undefined }],
      },
      primitive: { topology: 'triangle-list' },
    });
    this.downPL = rp(this.bloomL, 'down', HDR);
    this.upPL = rp(this.bloomL, 'up', HDR, true);
    this.finalPL = rp(this.finalL, 'finalFs', format);
    this.bloomU = device.createBuffer({ size: 256 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.finalU = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  private ensureScreen(w: number, h: number) {
    if (this.screen && this.screen.w === w && this.screen.h === h) return this.screen;
    if (this.screen) { this.screen.hdr.destroy(); this.screen.levels.forEach((t) => t.destroy()); }
    const d = this.device;
    const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    const hdr = d.createTexture({ size: [w, h], format: HDR, usage, label: 'hdr' });
    const levels: GPUTexture[] = [];
    let lw = w, lh = h;
    for (let i = 0; i < 6; i++) {
      lw = Math.max(1, Math.floor(lw / 2)); lh = Math.max(1, Math.floor(lh / 2));
      levels.push(d.createTexture({ size: [lw, lh], format: HDR, usage, label: 'bloom' + i }));
    }
    const compBG = bind(d, this.compL, [{ buffer: this.compU }, this.albedo.createView(), this.mipViews[0], this.irr.createView(), this.misc.createView(), this.sampler]);
    const u = new Float32Array(16 * 64);
    const downBG: GPUBindGroup[] = [];
    const upBG: GPUBindGroup[] = [];
    for (let i = 0; i < 6; i++) {
      const src = i === 0 ? hdr : levels[i - 1];
      u.set([1 / src.width, 1 / src.height, 1, i === 0 ? 1 : 0], i * 64);
      downBG.push(bind(d, this.bloomL, [src.createView(), this.sampler, { buffer: this.bloomU, offset: i * 256, size: 16 }]));
    }
    for (let i = 5; i > 0; i--) {
      const src = levels[i];
      const slot = 6 + (5 - i);
      u.set([1 / src.width, 1 / src.height, 1, 0], slot * 64);
      upBG.push(bind(d, this.bloomL, [src.createView(), this.sampler, { buffer: this.bloomU, offset: slot * 256, size: 16 }]));
    }
    d.queue.writeBuffer(this.bloomU, 0, u);
    const finalBG = bind(d, this.finalL, [hdr.createView(), this.sampler, null, levels[0].createView(), { buffer: this.finalU }]);
    this.screen = { w, h, hdr, levels, compBG, downBG, upBG, finalBG };
    return this.screen;
  }

  render(enc: GPUCommandEncoder, target: GPUTextureView, w: number, h: number, cam: Camera, time: number) {
    const sim = this.sim;
    const L = this.look;
    // --- uniforms
    const rc = new Float32Array(64 * (this.cascades + 1));
    const sun = L.sun ?? { dir: [0, -1], color: [0, 0, 0], sharp: 1 };
    for (let c = 0; c < this.cascades; c++) {
      const d = this.rcDims[c];
      const up = this.rcDims[c + 1] ?? d;
      const o = c * 64;
      rc.set([sim.W, sim.H, this.LW, this.LH], o);
      rc.set([d.PW, d.PH, up.PW, up.PH], o + 4);
      rc.set([this.casc[0].width, this.casc[0].height, this.lightDiv, c], o + 8);
      rc.set([this.cascades, 1.5, this.mipLevels - 1, 0], o + 12);
      rc.set([...L.skyLight, L.horizon], o + 16);
      rc.set([this.skyFlash, sun.dir[0], sun.dir[1], sun.sharp], o + 20);
      rc.set([...sun.color, 0], o + 24);
    }
    rc.set([sim.W, sim.H, this.LW, this.LH], this.cascades * 64);
    this.device.queue.writeBuffer(this.rcU, 0, rc);
    const sd = L.sun ? L.sun.dir : [0, -1];
    this.device.queue.writeBuffer(this.compU, 0, new Float32Array([
      cam.x, cam.y, cam.zoom, time,
      sim.W, sim.H, this.viewMode, L.exposure,
      w, h, L.backdrop, this.skyFlash,
      ...L.skyTop, L.ambient,
      ...L.skyHor, L.stars,
      sd[0], sd[1], L.sun ? 1 : 0, 0,
      ...(L.sun ? L.sun.color : [0, 0, 0]), 0,
    ]));
    this.device.queue.writeBuffer(this.finalU, 0, new Float32Array([L.bloom, 1, time % 100, 1.2 / 255, L.vignette, L.saturation, 0, 0]));

    // --- compute: shade, mips, cascades
    const pass = enc.beginComputePass();
    const off = this.ring.alloc({ ...sim.base(), time, p0: [this.viewMode, this.skyFlash, 0, 0] });
    pass.setPipeline(this.shadePL);
    pass.setBindGroup(0, this.shadeBG, [off]);
    pass.dispatchWorkgroups(wg(sim.W, 16), wg(sim.H, 16));
    pass.setPipeline(this.mipPL);
    for (let l = 1; l < this.mipLevels; l++) {
      pass.setBindGroup(0, this.mipBG[l - 1]);
      pass.dispatchWorkgroups(wg(Math.max(1, sim.W >> l), 8), wg(Math.max(1, sim.H >> l), 8));
    }
    if (this.viewMode !== 1) {
      pass.setPipeline(this.rcPL);
      for (let c = this.cascades - 1; c >= 0; c--) {
        const d = this.rcDims[c];
        pass.setBindGroup(0, this.rcBG[c]);
        pass.dispatchWorkgroups(wg(d.PW * d.tiles, 8), wg(d.PH * d.tiles, 8));
      }
      pass.setPipeline(this.resolvePL);
      pass.setBindGroup(0, this.resolveBG);
      pass.dispatchWorkgroups(wg(this.LW, 8), wg(this.LH, 8));
      pass.setPipeline(this.mipPL);
      for (let l = 1; l < IRR_MIPS; l++) {
        pass.setBindGroup(0, this.irrMipBG[l - 1]);
        pass.dispatchWorkgroups(wg(Math.max(1, this.LW >> l), 8), wg(Math.max(1, this.LH >> l), 8));
      }
    }
    pass.end();

    // --- composite + bloom + tonemap
    const s = this.ensureScreen(w, h);
    const rpass = (view: GPUTextureView, load = false) => enc.beginRenderPass({ colorAttachments: [{ view, loadOp: load ? 'load' : 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
    let p = rpass(s.hdr.createView());
    p.setPipeline(this.compPL);
    p.setBindGroup(0, s.compBG);
    p.draw(3);
    p.end();
    for (let i = 0; i < 6; i++) {
      p = rpass(s.levels[i].createView());
      p.setPipeline(this.downPL);
      p.setBindGroup(0, s.downBG[i]);
      p.draw(3);
      p.end();
    }
    for (let k = 0; k < 5; k++) {
      const dst = 4 - k;
      p = rpass(s.levels[dst].createView(), true);
      p.setPipeline(this.upPL);
      p.setBindGroup(0, s.upBG[k]);
      p.draw(3);
      p.end();
    }
    p = rpass(target);
    p.setPipeline(this.finalPL);
    p.setBindGroup(0, s.finalBG);
    p.draw(3);
    p.end();
  }
}
