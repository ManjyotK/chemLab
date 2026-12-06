"use strict";
(() => {
  // src/gpu.ts
  function makeLayout(device, bindings, visibility = GPUShaderStage.COMPUTE) {
    const entries = [];
    bindings.forEach((b, i) => {
      if (!b) return;
      const e = { binding: i, visibility };
      if (b === "ud") e.buffer = { type: "uniform", hasDynamicOffset: true };
      else if (b === "u") e.buffer = { type: "uniform" };
      else if (b === "s") e.buffer = { type: "storage" };
      else if (b === "r") e.buffer = { type: "read-only-storage" };
      else if (b === "t") e.texture = { sampleType: "float" };
      else if (b === "tu") e.texture = { sampleType: "unfilterable-float" };
      else if (b === "samp") e.sampler = { type: "filtering" };
      else if (b.startsWith("st:")) e.storageTexture = { access: "write-only", format: b.slice(3) };
      entries.push(e);
    });
    return device.createBindGroupLayout({ entries });
  }
  var modules = /* @__PURE__ */ new Map();
  function shader(device, label, code) {
    const key = label + code.length;
    let m = modules.get(key);
    if (m) return m;
    m = device.createShaderModule({ label, code });
    m.getCompilationInfo().then((info) => {
      for (const msg of info.messages) {
        const lines = code.split("\n");
        const ctx = lines[msg.lineNum - 1] ?? "";
        const text = `[${label}] ${msg.type} ${msg.lineNum}:${msg.linePos} ${msg.message}
    ${ctx.trim()}`;
        if (msg.type === "error") console.error(text);
        else console.warn(text);
      }
    });
    modules.set(key, m);
    return m;
  }
  function compute(device, module, entryPoint, layout) {
    return device.createComputePipeline({
      label: entryPoint,
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      compute: { module, entryPoint }
    });
  }
  function bind(device, layout, resources, label) {
    const entries = [];
    resources.forEach((r, i) => {
      if (r) entries.push({ binding: i, resource: r });
    });
    return device.createBindGroup({ layout, entries, label });
  }
  function buffer(device, size, usage, label) {
    return device.createBuffer({ size: Math.max(16, Math.ceil(size / 16) * 16), usage, label });
  }
  var STORAGE = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
  var SLOT = 256;
  var UniformRing = class {
    constructor(device, slots = 512) {
      this.device = device;
      this.slots = slots;
      this.buffer = device.createBuffer({ size: slots * SLOT, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: "uniform-ring" });
      this.data = new ArrayBuffer(slots * SLOT);
      this.f = new Float32Array(this.data);
      this.u = new Uint32Array(this.data);
    }
    device;
    slots;
    buffer;
    data;
    f;
    u;
    used = 0;
    begin() {
      this.used = 0;
    }
    /** Allocates a slot initialised from `base` and returns {offset, f, u, o} to patch fields. */
    alloc(base) {
      if (this.used >= this.slots) throw new Error("uniform ring overflow");
      const off = this.used * SLOT;
      const o = off / 4;
      const u = this.u, f = this.f;
      u[o + 0] = base.W;
      u[o + 1] = base.H;
      u[o + 2] = base.frame;
      u[o + 3] = base.pass;
      u[o + 4] = base.ox;
      u[o + 5] = base.oy;
      u[o + 6] = base.seed;
      u[o + 7] = base.flags;
      u[o + 8] = base.AW;
      u[o + 9] = base.AH;
      u[o + 10] = base.maxParticles;
      u[o + 11] = base.parity;
      f[o + 12] = base.gravity;
      f[o + 13] = base.ambient;
      f[o + 14] = base.rain;
      f[o + 15] = base.time;
      f.set(base.p0, o + 16);
      f.set(base.p1, o + 20);
      u.set(base.p2, o + 24);
      f.set(base.p3, o + 28);
      this.used++;
      return off;
    }
    flush() {
      if (this.used) this.device.queue.writeBuffer(this.buffer, 0, this.data, 0, this.used * SLOT);
    }
  };
  function wg(n, size) {
    return Math.ceil(n / size);
  }

  // src/shaders/common.wgsl
  var common_default = "// Shared definitions. Generated element constants are prepended by the host.\n\nstruct Props {\n  colA: vec4f,   // albedo A (linear), w = visual coverage\n  colB: vec4f,   // albedo B (linear), w = light opacity\n  emit: vec4f,   // xyz emission (HDR linear); w = render mode (bitcast u32)\n  kind: u32, density: f32, conduct: f32, heatcap: f32,\n  highT: f32, highInto: u32, highP: f32, lowT: f32,\n  lowInto: u32, lowP: f32, igniteT: f32, burnInto: u32,\n  fuel: u32, burnRate: f32, burnTemp: f32, explode: f32,\n  hardness: f32, elec: f32, lifeMin: u32, lifeMax: u32,\n  lifeRate: f32, decayInto: u32, spread: f32, fall: f32,\n  temp0: f32, flags: u32, pad0: u32, pad1: u32,\n}\n\nstruct Sim {\n  W: u32, H: u32, frame: u32, pass_: u32,\n  ox: u32, oy: u32, seed: u32, flags: u32,\n  AW: u32, AH: u32, maxParticles: u32, parity: u32,\n  gravity: f32, ambient: f32, rain: f32, time: f32,\n  p0: vec4f,   // multi-purpose (paint / bolt / tool params)\n  p1: vec4f,\n  p2: vec4u,\n  p3: vec4f,\n}\n\nstruct Event { pos: vec2f, power: f32, kind: u32 }\n\nstruct Particle { pos: vec2f, vel: vec2f, word: u32, temp: f32, age: f32, pad: f32 }\n\nconst MAX_EVENTS: u32 = 256u;\n// merged counter buffer layout (u32 indices)\nconst PC_BASE: u32 = 0u;   // particle counts [2]\nconst EV_BASE: u32 = 4u;   // event counts [2]\nconst ST_BASE: u32 = 16u;  // stats [64]\nconst AIR_SCALE: u32 = 4u;\n\n// cell word layout: bits 0-7 element, 8-15 seed, 16-23 life, 24-31 flags\nconst FL_BURNING: u32 = 1u;\nconst FL_SPARKED: u32 = 2u;\nconst FL_DIR: u32 = 4u;      // liquids: persistent horizontal flow direction (1 = +x)\n\nfn c_elem(w: u32) -> u32 { return w & 0xffu; }\nfn c_seed(w: u32) -> u32 { return (w >> 8u) & 0xffu; }\nfn c_life(w: u32) -> u32 { return (w >> 16u) & 0xffu; }\nfn c_flags(w: u32) -> u32 { return w >> 24u; }\nfn mk_word(e: u32, seed: u32, life: u32, flags: u32) -> u32 {\n  if (e == 0u) { return 0u; }\n  return (e & 0xffu) | ((seed & 0xffu) << 8u) | ((life & 0xffu) << 16u) | ((flags & 0xffu) << 24u);\n}\nfn set_life(w: u32, l: u32) -> u32 { return (w & 0xff00ffffu) | ((l & 0xffu) << 16u); }\nfn set_flags(w: u32, f: u32) -> u32 { return (w & 0x00ffffffu) | ((f & 0xffu) << 24u); }\n\nfn pcg(v: u32) -> u32 {\n  let state = v * 747796405u + 2891336453u;\n  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;\n  return (word >> 22u) ^ word;\n}\nfn hash2(a: u32, b: u32) -> u32 { return pcg(a ^ pcg(b + 0x9e3779b9u)); }\nfn rnd(s: ptr<function, u32>) -> f32 {\n  *s = pcg(*s);\n  return f32(*s >> 8u) * (1.0 / 16777216.0);\n}\nfn rndu(s: ptr<function, u32>) -> u32 { *s = pcg(*s); return *s; }\n";

  // src/shaders/sim.wgsl
  var sim_default = "// Core cellular automaton: Margolus 2x2 blocks. Each thread exclusively owns one block for\n// the whole pass, so reactions, heat exchange and movement are race-free and done in place.\n// The block grid shifts by (1,1) every other pass so information crosses block borders.\n\n@group(0) @binding(0) var<uniform> U: Sim;\n@group(0) @binding(1) var<storage, read_write> cells: array<vec2u>;\n@group(0) @binding(2) var<storage, read> P: array<Props, 64>;\n@group(0) @binding(3) var<storage, read> RX: array<vec4u>;\n@group(0) @binding(4) var<storage, read_write> elec: array<u32>;\n@group(0) @binding(5) var<storage, read> airv: array<vec2f>;\n@group(0) @binding(6) var<storage, read_write> parts: array<Particle>;\n@group(0) @binding(7) var<storage, read_write> ctr: array<atomic<u32>, 80>;\n@group(0) @binding(8) var<storage, read_write> events: array<Event, 512>;\n@group(0) @binding(9) var<storage, read_write> flash: array<f32>;\n\nvar<workgroup> wstat: array<atomic<u32>, 32>;\n\nvar<private> cw: array<u32, 4>;\nvar<private> ct: array<f32, 4>;\nvar<private> ce: array<u32, 4>;\nvar<private> valid: array<bool, 4>;\nvar<private> moved: array<bool, 4>;\nvar<private> wx: array<i32, 4>;\nvar<private> wy: array<i32, 4>;\nvar<private> rng: u32;\nvar<private> lstat: array<u32, 16>;\nvar<private> mir: bool;\n\nfn rp() -> f32 { rng = pcg(rng); return f32(rng >> 8u) * (1.0 / 16777216.0); }\nfn rpu() -> u32 { rng = pcg(rng); return rng; }\n\nfn el(i: u32) -> u32 { if (!valid[i]) { return E_BOUND; } return c_elem(cw[i]); }\nfn kindOf(e: u32) -> u32 { return P[e].kind; }\nfn dens(e: u32) -> f32 { return P[e].density; }\nfn stat(k: u32) { lstat[k] += 1u; }\n\nfn spawnTemp(e: u32, T: f32) -> f32 {\n  let t0 = P[e].temp0;\n  if (t0 > 25.0) { return max(T, t0); }\n  if (t0 < 15.0) { return min(T, t0); }\n  return T;\n}\n\n// Replace local cell i with a fresh cell of element e (keeps temperature, adjusted by temp0).\nfn spawn(i: u32, e: u32) {\n  if (e == 0u) { cw[i] = 0u; return; }\n  let p = P[e];\n  var life = 0u;\n  var fl = 0u;\n  if (p.lifeMax > 0u) { life = p.lifeMin + rpu() % (p.lifeMax - p.lifeMin + 1u); }\n  if (e == E_EMBER) { fl = FL_BURNING; life = p.fuel; }\n  if (p.kind == K_LIQUID && rp() < 0.5) { fl |= FL_DIR; }\n  cw[i] = mk_word(e, rpu(), life, fl);\n  ct[i] = spawnTemp(e, ct[i]);\n}\n\nfn worldPos(i: u32) -> vec2f { return vec2f(f32(wx[i]) + 0.5, f32(wy[i]) + 0.5); }\n\nfn emitParticleAged(pos: vec2f, vel: vec2f, word: u32, temp: f32, age: f32) -> bool {\n  let idx = atomicAdd(&ctr[PC_BASE + U.p2.x], 1u);\n  if (idx >= U.maxParticles) { return false; }\n  parts[idx] = Particle(pos, vel, word, temp, age, 0.0);\n  return true;\n}\nfn emitParticle(pos: vec2f, vel: vec2f, word: u32, temp: f32) -> bool { return emitParticleAged(pos, vel, word, temp, 0.0); }\n\nfn detonate(i: u32) {\n  let e = el(i);\n  let pw = P[e].explode;\n  // big charges always make a blast; grains of powder mostly just flash into fire and heat\n  // their neighbours, so a pile goes off as a rolling chain rather than thousands of blasts\n  if (pw >= 8.0 || rp() < 0.12) {\n    let slot = atomicAdd(&ctr[EV_BASE + U.parity], 1u);\n    if (slot < MAX_EVENTS) {\n      events[U.parity * MAX_EVENTS + slot] = Event(worldPos(i), pw, e);\n    }\n  }\n  cw[i] = 0u;\n  spawn(i, E_FIRE);\n  ct[i] = 1600.0 + pw * 60.0;\n  stat(S_BOOM);\n}\n\n// ---------------------------------------------------------------- per-cell update\nfn unary(i: u32) {\n  if (!valid[i]) { return; }\n  var w = cw[i];\n  let e = c_elem(w);\n  var T = ct[i];\n  if (e == E_EMPTY) {\n    T += (U.ambient - T) * 0.01;\n    if (wy[i] == 0 && U.rain > 0.0 && rp() < U.rain) {\n      if (U.ambient < 0.0) { spawn(i, E_SNOW); } else { spawn(i, E_WATER); }\n      ct[i] = U.ambient;\n      return;\n    }\n    ct[i] = T;\n    return;\n  }\n  let p = P[e];\n  let es = ce[i];\n  if (p.kind == K_GAS && e != E_FIRE) { T += (U.ambient - T) * 0.004; }\n\n  // electricity flowing through this cell\n  if (es == 1u) {\n    stat(S_ZAP);\n    if (e == E_WATER || e == E_SALTWATER) {\n      T += 3.0;\n      if (rp() < 0.0012) { spawn(i, E_HYDROGEN); ct[i] = T; return; }\n    } else if (e == E_METAL || e == E_MOLTEN_METAL || e == E_ACID) {\n      T += 0.5;\n    }\n  }\n\n  // limited-lifetime elements\n  if (p.lifeMax > 0u && rp() < p.lifeRate) {\n    let l = c_life(w);\n    if (l <= 1u) {\n      if (e == E_FIRE) {\n        if (rp() < 0.1) { spawn(i, E_SMOKE); ct[i] = T * 0.4; } else { cw[i] = 0u; ct[i] = T * 0.5; }\n      } else {\n        spawn(i, p.decayInto);\n      }\n      return;\n    }\n    w = set_life(w, l - 1u);\n  }\n  if (e == E_FIRE) { T = max(T, 350.0 + f32(c_life(w)) * 10.0); }\n  if (e == E_TORCH) { T = max(T, 800.0); }\n\n  // phase transitions\n  if (T > p.highT && rp() < p.highP) {\n    cw[i] = w; ct[i] = T;\n    let into = p.highInto;\n    spawn(i, into);\n    if (P[into].kind == K_GAS) { stat(S_HISS); }\n    return;\n  }\n  if (T < p.lowT && rp() < p.lowP) {\n    cw[i] = w; ct[i] = T;\n    spawn(i, p.lowInto);\n    if (p.lowInto == E_ICE) { stat(S_FREEZE); }\n    return;\n  }\n\n  // combustion\n  var f = c_flags(w);\n  if (p.igniteT > 0.0 && (f & FL_BURNING) == 0u && T > p.igniteT) {\n    if (p.explode > 0.0) { cw[i] = w; ct[i] = T; detonate(i); return; }\n    if (rp() < 0.3) { f |= FL_BURNING; w = set_flags(w, f); w = set_life(w, p.fuel); }\n  }\n  if ((f & FL_BURNING) != 0u) {\n    T = mix(T, p.burnTemp, 0.2);\n    stat(S_CRACKLE);\n    if (rp() < p.burnRate) {\n      let l = c_life(w);\n      if (l == 0u) {\n        cw[i] = w; ct[i] = T;\n        spawn(i, p.burnInto);\n        return;\n      }\n      w = set_life(w, l - 1u);\n    }\n  }\n  cw[i] = w;\n  ct[i] = T;\n}\n\nfn isBurning(i: u32) -> bool { return (c_flags(cw[i]) & FL_BURNING) != 0u; }\n\n// ---------------------------------------------------------------- special behaviours\nfn special(i: u32) {\n  if (!valid[i]) { return; }\n  let e = c_elem(cw[i]);\n  let up = i ^ 2u;          // vertical neighbour within the block\n  let side = i ^ 1u;        // horizontal neighbour\n  let isBottom = i >= 2u;\n  if (e == E_TORCH) {\n    if (isBottom && el(up) == E_EMPTY && rp() < 0.5) { spawn(up, E_FIRE); }\n    if (el(side) == E_EMPTY && rp() < 0.05) { spawn(side, E_FIRE); }\n    return;\n  }\n  if (e == E_CLONE) {\n    let tgt = c_life(cw[i]);\n    if (tgt == 0u) {\n      for (var k = 0u; k < 4u; k++) {\n        let o = el(k);\n        if (k != i && o != E_EMPTY && o != E_CLONE && o != E_WALL && o != E_VOID && o != E_BOUND) {\n          cw[i] = set_life(cw[i], o);\n          break;\n        }\n      }\n    } else {\n      for (var k = 0u; k < 4u; k++) {\n        if (k != i && el(k) == E_EMPTY && rp() < 0.06) { spawn(k, tgt); }\n      }\n    }\n    return;\n  }\n  if (e == E_SEED) {\n    if (!isBottom) {\n      let below = el(up);\n      if ((below == E_DIRT || below == E_SAND || below == E_PLANT) && rp() < 0.03) {\n        cw[i] = mk_word(E_STEM, rpu(), 30u + rpu() % 70u, 0u);\n      }\n    }\n    return;\n  }\n  if (e == E_STEM) {\n    let life = c_life(cw[i]);\n    if (isBottom) {\n      let a = el(up);\n      if (a == E_EMPTY) {\n        if (rp() < 0.12) {\n          if (life <= 1u) {\n            cw[up] = mk_word(E_PLANT, rpu(), 7u, 0u); ct[up] = ct[i];\n            cw[i] = mk_word(E_WOOD, rpu(), 0u, 0u);\n          } else {\n            cw[up] = mk_word(E_STEM, rpu(), life - 1u, 0u); ct[up] = ct[i];\n            cw[i] = mk_word(E_WOOD, rpu(), 0u, 0u);\n            // branch sideways-up\n            let diag = up ^ 1u;\n            if (life > 12u && life < 60u && el(diag) == E_EMPTY && rp() < 0.06) {\n              cw[diag] = mk_word(E_STEM, rpu(), life / 3u, 0u); ct[diag] = ct[i];\n            }\n          }\n          stat(S_GROW);\n        }\n      } else if (a != E_STEM && rp() < 0.02) {\n        cw[i] = mk_word(E_PLANT, rpu(), 6u, 0u);\n      }\n    }\n    return;\n  }\n  if (e == E_PLANT) {\n    let gen = c_life(cw[i]);\n    if (gen > 0u && !isBurning(i)) {\n      for (var k = 0u; k < 4u; k++) {\n        if (k != i && el(k) == E_EMPTY && rp() < 0.05) {\n          cw[k] = mk_word(E_PLANT, rpu(), gen - 1u, 0u); ct[k] = ct[i];\n        }\n      }\n      if (rp() < 0.1) { cw[i] = set_life(cw[i], 0u); }\n    }\n    return;\n  }\n  if (e == E_CLOUD) {\n    if (!isBottom && el(up) == E_EMPTY && rp() < 0.0012) {\n      if (ct[i] < 0.0 || U.ambient < 0.0) { spawn(up, E_SNOW); } else { spawn(up, E_WATER); ct[up] = U.ambient; }\n    }\n    return;\n  }\n  if (e == E_WOOD && isBurning(i)) {\n    if (!isBottom && el(up) == E_EMPTY && rp() < 0.003) { spawn(up, E_EMBER); }\n    return;\n  }\n}\n\n// ---------------------------------------------------------------- pair interactions\nfn heatx(a: u32, b: u32, wgt: f32) {\n  let ea = el(a);\n  let eb = el(b);\n  let k = min(P[ea].conduct, P[eb].conduct) * wgt;\n  if (k <= 0.0) { return; }\n  let ca = P[ea].heatcap;\n  let cb = P[eb].heatcap;\n  let q = k * (ct[a] - ct[b]);\n  ct[a] -= q * cb / (ca + cb);\n  ct[b] += q * ca / (ca + cb);\n}\n\nfn burnPair(a: u32, b: u32) {\n  // a is burning\n  let eb = el(b);\n  if (eb == E_EMPTY) {\n    let above = (b ^ 2u) == a && b < 2u;\n    var pf = 0.06;\n    if (above) { pf = 0.3; }\n    if (rp() < pf) { spawn(b, E_FIRE); ct[b] = max(ct[b], P[el(a)].burnTemp); }\n  } else if (eb == E_WATER || eb == E_SALTWATER || eb == E_SNOW || eb == E_FROST || eb == E_CRYO) {\n    if (rp() < 0.3) {\n      cw[a] = set_flags(cw[a], c_flags(cw[a]) & ~FL_BURNING);\n      ct[a] = min(ct[a], 120.0);\n      if (rp() < 0.5) { spawn(b, E_STEAM); }\n      stat(S_SIZZLE);\n    }\n  }\n}\n\nfn sparkPair(a: u32, b: u32) {\n  // a carries a spark (head)\n  let eb = el(b);\n  let pb = P[eb];\n  if (pb.explode > 0.0 && pb.igniteT > 0.0) { ct[b] = max(ct[b], pb.igniteT + 50.0); }\n  else if (pb.igniteT > 0.0) { ct[b] += 40.0; }\n}\n\nfn pair(a: u32, b: u32, wgt: f32) {\n  if (!valid[a] || !valid[b]) { return; }\n  let ea = el(a);\n  let eb = el(b);\n  heatx(a, b, wgt);\n  if (ea == E_EMPTY && eb == E_EMPTY) {\n    // convection: hot air rises (b below a when vertical pair)\n    if (b == a + 2u && ct[b] > ct[a] + 1.0 && rp() < 0.6) {\n      let t = ct[a]; ct[a] = ct[b]; ct[b] = t;\n    }\n    return;\n  }\n  let r = RX[ea * 64u + eb];\n  let pr = bitcast<f32>(r.y);\n  if (pr > 0.0 && rp() < pr) {\n    var ra = r.x & 0xffu;\n    var rb = (r.x >> 8u) & 0xffu;\n    let ap = bitcast<f32>(r.z);\n    if (ap > 0.0 && rp() < ap) { ra = (r.x >> 16u) & 0xffu; rb = r.x >> 24u; }\n    if (ra != 255u && ra != ea) { spawn(a, ra); }\n    if (rb != 255u && rb != eb) { spawn(b, rb); }\n    let snd = r.w & 0xffu;\n    if (snd != 0u) { stat(snd); }\n    let heat = f32(i32(r.w >> 16u) - 32768);\n    ct[a] += heat; ct[b] += heat;\n    return;\n  }\n  if (isBurning(a)) { burnPair(a, b); } else if (isBurning(b)) { burnPair(b, a); }\n  if (ce[a] == 1u) { sparkPair(a, b); }\n  if (ce[b] == 1u) { sparkPair(b, a); }\n}\n\n// ---------------------------------------------------------------- movement\nfn swapc(a: u32, b: u32) {\n  let w = cw[a]; cw[a] = cw[b]; cw[b] = w;\n  let t = ct[a]; ct[a] = ct[b]; ct[b] = t;\n  moved[a] = true; moved[b] = true;\n}\n\nfn fluidish(k: u32) -> bool { return k == K_EMPTY || k == K_GAS || k == K_LIQUID; }\n\nfn movement(av: vec2f) {\n  // wind pushes gases\n  let spd = length(av);\n  if (spd > 0.05) {\n    for (var i = 0u; i < 4u; i++) {\n      if (moved[i] || !valid[i]) { continue; }\n      let e = el(i);\n      if (kindOf(e) != K_GAS) { continue; }\n      let hj = i ^ 1u;\n      let dirx = select(-1.0, 1.0, (hj & 1u) == 1u);\n      let kj = kindOf(el(hj));\n      if (!moved[hj] && av.x * dirx > 0.0 && (kj == K_EMPTY || kj == K_GAS) && rp() < min(abs(av.x) * 0.6, 0.95)) { swapc(i, hj); continue; }\n      let vj = i ^ 2u;\n      let diry = select(-1.0, 1.0, vj >= 2u);\n      let kv = kindOf(el(vj));\n      if (!moved[vj] && av.y * diry > 0.0 && (kv == K_EMPTY || kv == K_GAS) && rp() < min(abs(av.y) * 0.6, 0.95)) { swapc(i, vj); }\n    }\n  }\n  // strong air blasts loose powders and liquids into flying particles\n  if (spd > 2.5) {\n    for (var i = 0u; i < 4u; i++) {\n      if (moved[i] || !valid[i]) { continue; }\n      let k = kindOf(el(i));\n      if (k != K_POWDER && k != K_LIQUID) { continue; }\n      var j = i ^ 1u;\n      if (abs(av.y) > abs(av.x)) { j = i ^ 2u; }\n      if (kindOf(el(j)) != K_EMPTY) { continue; }\n      if (rp() < (spd - 2.5) * 0.12) {\n        var v = av;\n        if (mir) { v.x = -v.x; }\n        let jit = vec2f(rp() - 0.5, rp() - 0.5) * spd * 0.3;\n        if (emitParticle(worldPos(i), v * 0.9 + jit, cw[i], ct[i])) { cw[i] = 0u; moved[i] = true; }\n      }\n    }\n  }\n\n  // vertical: gravity / buoyancy\n  for (var col = 0u; col < 2u; col++) {\n    let t = col;\n    let b = col + 2u;\n    if (moved[t] || moved[b]) { continue; }\n    let et = el(t);\n    let eb = el(b);\n    let kt = kindOf(et);\n    let kb = kindOf(eb);\n    if (kt == K_STATIC || kb == K_STATIC) { continue; }\n    if (dens(et) <= dens(eb)) { continue; }\n    var p = 1.0;\n    if (kt == K_POWDER || kt == K_LIQUID) {\n      p = P[et].fall;\n      if (kb == K_LIQUID) { p *= 0.35; if (kt == K_LIQUID) { p *= 0.5; } }\n      if (kb == K_POWDER) { p *= 0.5; }\n    } else {\n      p = P[eb].fall;\n      if (kt == K_GAS) { p *= 0.4; }\n    }\n    if (rp() < p) {\n      swapc(t, b);\n      if (kt == K_POWDER) { stat(S_POUR); } else if (kt == K_LIQUID) { stat(S_FLOW); }\n    }\n  }\n\n  // diagonal sliding (powders, liquids) and diagonal rising (gases)\n  for (var side = 0u; side < 2u; side++) {\n    let t = side;\n    let d = 3u - side;\n    let s = 1u - side;\n    let under = t + 2u;\n    if (!moved[t] && !moved[d]) {\n      let et = el(t);\n      let kt = kindOf(et);\n      if (kt == K_POWDER || kt == K_LIQUID) {\n        let ed = el(d);\n        let kd = kindOf(ed);\n        let eu = el(under);\n        let es = el(s);\n        if (kd != K_STATIC && kd != K_POWDER && dens(et) > dens(ed) && (dens(eu) >= dens(et) || kindOf(eu) == K_STATIC) && kindOf(es) != K_STATIC && dens(es) < dens(et)) {\n          var p = 1.0;\n          if (kt == K_POWDER) { p = P[et].spread; if (kd == K_LIQUID) { p *= 0.3; } }\n          if (rp() < p) { swapc(t, d); if (kt == K_POWDER) { stat(S_POUR); } }\n        }\n      }\n    }\n    let g = side + 2u;\n    let u = 1u - side;\n    if (!moved[g] && !moved[u]) {\n      let eg = el(g);\n      if (kindOf(eg) == K_GAS) {\n        let eu = el(u);\n        let ku = kindOf(eu);\n        let ea = el(side);\n        if ((ku == K_EMPTY || ku == K_GAS) && dens(eu) > dens(eg) && (dens(ea) <= dens(eg) || kindOf(ea) == K_STATIC || kindOf(ea) == K_POWDER || kindOf(ea) == K_LIQUID)) {\n          if (rp() < P[eg].spread) { swapc(g, u); }\n        }\n      }\n    }\n  }\n\n  // horizontal spreading: liquids flow, gases diffuse\n  for (var row = 0u; row < 2u; row++) {\n    let a = row * 2u;\n    let b = a + 1u;\n    if (moved[a] || moved[b]) { continue; }\n    let ea = el(a);\n    let eb = el(b);\n    let ka = kindOf(ea);\n    let kb = kindOf(eb);\n    let la = ka == K_LIQUID;\n    let lb = kb == K_LIQUID;\n    if (la || lb) {\n      // Liquids keep a flow direction so pools level out instead of random-walking; a liquid\n      // whose way is blocked (by a solid or more liquid) turns around.\n      var done = false;\n      for (var k = 0u; k < 2u; k++) {\n        let l = a + k;\n        if (kindOf(el(l)) != K_LIQUID || done) { continue; }\n        let o = l ^ 1u;\n        let towardRightWorld = ((l & 1u) == 0u) != mir;\n        let wantRight = (c_flags(cw[l]) & FL_DIR) != 0u;\n        if (towardRightWorld != wantRight) { continue; }\n        let ko = kindOf(el(o));\n        if (ko == K_EMPTY || ko == K_GAS) {\n          if (rp() < P[el(l)].spread) { swapc(a, b); stat(S_FLOW); done = true; }\n        } else if (ko == K_LIQUID && dens(el(o)) < dens(el(l))) {\n          if (rp() < 0.08) { swapc(a, b); done = true; }\n        } else if (rp() < 0.5) {\n          cw[l] = cw[l] ^ (FL_DIR << 24u);\n        }\n      }\n      continue;\n    }\n    if (ka == K_STATIC || kb == K_STATIC || ka == K_POWDER || kb == K_POWDER) { continue; }\n    if (ka == K_GAS || kb == K_GAS) {\n      let g = select(b, a, ka == K_GAS);\n      var p = P[el(g)].spread;\n      if (ka == K_GAS && kb == K_GAS) { p *= 0.3; }\n      if (rp() < p) { swapc(a, b); }\n    }\n  }\n}\n\n@compute @workgroup_size(8, 8)\nfn step(@builtin(global_invocation_id) gid: vec3u, @builtin(local_invocation_index) lid: u32) {\n  if (lid < 32u) { atomicStore(&wstat[lid], 0u); }\n  workgroupBarrier();\n\n  let x0 = i32(gid.x) * 2 - i32(U.ox);\n  let y0 = i32(gid.y) * 2 - i32(U.oy);\n  let W = i32(U.W);\n  let H = i32(U.H);\n  let inb = x0 + 1 >= 0 && x0 < W && y0 + 1 >= 0 && y0 < H;\n  var bcx = 0.0;\n  if (inb) {\n    rng = hash2(gid.x * 7919u + gid.y * 104729u, U.seed);\n    mir = rp() < 0.5;\n    for (var i = 0u; i < 4u; i++) {\n      var lc = i & 1u;\n      if (mir) { lc = 1u - lc; }\n      wx[i] = x0 + i32(lc);\n      wy[i] = y0 + i32(i >> 1u);\n      valid[i] = wx[i] >= 0 && wx[i] < W && wy[i] >= 0 && wy[i] < H;\n      moved[i] = false;\n      if (valid[i]) {\n        let idx = u32(wy[i] * W + wx[i]);\n        let c = cells[idx];\n        cw[i] = c.x;\n        ct[i] = bitcast<f32>(c.y);\n        ce[i] = elec[idx];\n      } else {\n        cw[i] = E_BOUND; ct[i] = U.ambient; ce[i] = 0u;\n      }\n    }\n    for (var k = 0u; k < 16u; k++) { lstat[k] = 0u; }\n\n    for (var i = 0u; i < 4u; i++) { unary(i); }\n    for (var i = 0u; i < 4u; i++) { special(i); }\n    pair(0u, 1u, 1.0);\n    pair(2u, 3u, 1.0);\n    pair(0u, 2u, 1.0);\n    pair(1u, 3u, 1.0);\n    pair(0u, 3u, 0.5);\n    pair(1u, 2u, 0.5);\n\n    let axi = clamp(x0 / i32(AIR_SCALE), 0, i32(U.AW) - 1);\n    let ayi = clamp(y0 / i32(AIR_SCALE), 0, i32(U.AH) - 1);\n    var av = airv[u32(ayi) * U.AW + u32(axi)];\n    if (mir) { av.x = -av.x; }\n    movement(av);\n\n    for (var i = 0u; i < 4u; i++) {\n      if (valid[i]) {\n        let idx = u32(wy[i] * W + wx[i]);\n        var T = ct[i];\n        if (T != T) { T = U.ambient; }\n        cells[idx] = vec2u(cw[i], bitcast<u32>(clamp(T, -273.0, 6000.0)));\n      }\n    }\n    bcx = f32(x0) / 16.0;\n    for (var k = 1u; k < 16u; k++) {\n      if (lstat[k] > 0u) {\n        atomicAdd(&wstat[k * 2u], lstat[k]);\n        atomicAdd(&wstat[k * 2u + 1u], lstat[k] * u32(max(bcx, 0.0)));\n      }\n    }\n  }\n  workgroupBarrier();\n  if (lid < 32u) {\n    let v = atomicLoad(&wstat[lid]);\n    if (v > 0u) { atomicAdd(&ctr[ST_BASE + lid], v); }\n  }\n}\n\n// ---------------------------------------------------------------- liquid flow\n// Extra horizontal-only passes. Each thread owns a 32-cell row segment (segments shift by half\n// every other pass) and lets supported liquid run up to FLOW_D cells along its persistent flow\n// direction in one go, like the dispersion step of a CPU falling-sand sim. This is what makes\n// big pools level out quickly; the CA alone only moves liquid one cell per pass.\nconst SEG: i32 = 32;\nconst FLOW_D: i32 = 8;\nvar<private> fw: array<u32, 32>;\nvar<private> ft: array<u32, 32>;\nvar<private> fsup: array<bool, 32>;\n\nfn fkind(w: u32) -> u32 { return P[c_elem(w)].kind; }\nfn fopen(w: u32) -> bool { let k = fkind(w); return k == K_EMPTY || k == K_GAS; }\n\n@compute @workgroup_size(64)\nfn flow(@builtin(global_invocation_id) gid: vec3u) {\n  let segs = i32(U.W) / SEG + 2;\n  let si = i32(gid.x) % segs;\n  let y = i32(gid.x) / segs;\n  if (y >= i32(U.H)) { return; }\n  let x0 = si * SEG - i32(U.ox) * (SEG / 2);\n  rng = hash2(gid.x, U.seed);\n  let rowBase = u32(y) * U.W;\n  var anyLiquid = false;\n  for (var k = 0; k < SEG; k++) {\n    let x = x0 + k;\n    if (x < 0 || x >= i32(U.W)) { fw[k] = 0xffffffffu; continue; }\n    let c = cells[rowBase + u32(x)];\n    fw[k] = c.x; ft[k] = c.y;\n    if (fkind(c.x) == K_LIQUID) { anyLiquid = true; }\n  }\n  if (!anyLiquid) { return; }\n  for (var k = 0; k < SEG; k++) {\n    let x = x0 + k;\n    var sup = true;\n    if (fw[k] != 0xffffffffu && y + 1 < i32(U.H)) {\n      let kk = fkind(fw[k]);\n      if (kk == K_LIQUID || kk == K_EMPTY || kk == K_GAS) { sup = !fopen(cells[rowBase + U.W + u32(x)].x); }\n    }\n    fsup[k] = sup;\n  }\n  var changed = false;\n  // right-movers, scanning from the right so moved cells never collide\n  for (var i = SEG - 2; i >= 0; i--) {\n    let w = fw[i];\n    if (w == 0xffffffffu || fkind(w) != K_LIQUID || (c_flags(w) & FL_DIR) == 0u || !fsup[i]) { continue; }\n    if (rp() > P[c_elem(w)].spread) { continue; }\n    var j = i;\n    for (var d = 1; d <= FLOW_D; d++) {\n      let n = i + d;\n      if (n >= SEG || fw[n] == 0xffffffffu || !fopen(fw[n])) { break; }\n      j = n;\n      if (!fsup[n]) { break; }\n    }\n    if (j == i) {\n      let n = i + 1;\n      if (fw[n] != 0xffffffffu && !fopen(fw[n]) && rp() < 0.5) { fw[i] = w ^ (FL_DIR << 24u); changed = true; }\n      continue;\n    }\n    let tw = fw[j]; let tt = ft[j];\n    fw[j] = w; ft[j] = ft[i]; fw[i] = tw; ft[i] = tt;\n    changed = true;\n  }\n  // left-movers, scanning from the left\n  for (var i = 1; i < SEG; i++) {\n    let w = fw[i];\n    if (w == 0xffffffffu || fkind(w) != K_LIQUID || (c_flags(w) & FL_DIR) != 0u || !fsup[i]) { continue; }\n    if (rp() > P[c_elem(w)].spread) { continue; }\n    var j = i;\n    for (var d = 1; d <= FLOW_D; d++) {\n      let n = i - d;\n      if (n < 0 || fw[n] == 0xffffffffu || !fopen(fw[n])) { break; }\n      j = n;\n      if (!fsup[n]) { break; }\n    }\n    if (j == i) {\n      let n = i - 1;\n      if (fw[n] != 0xffffffffu && !fopen(fw[n]) && rp() < 0.5) { fw[i] = w ^ (FL_DIR << 24u); changed = true; }\n      continue;\n    }\n    let tw = fw[j]; let tt = ft[j];\n    fw[j] = w; ft[j] = ft[i]; fw[i] = tw; ft[i] = tt;\n    changed = true;\n  }\n  if (!changed) { return; }\n  for (var k = 0; k < SEG; k++) {\n    let x = x0 + k;\n    if (x < 0 || x >= i32(U.W)) { continue; }\n    cells[rowBase + u32(x)] = vec2u(fw[k], ft[k]);\n  }\n}\n\n// ---------------------------------------------------------------- painting / tools\n// p0 = segment (x0,y0,x1,y1); p1 = (radius, fill probability, strength, temp)\n// p2 = (particle dst, element, tool, replace)\n@compute @workgroup_size(8, 8)\nfn paint(@builtin(global_invocation_id) gid: vec3u) {\n  let a = U.p0.xy;\n  let b = U.p0.zw;\n  let r = U.p1.x;\n  let lo = floor(min(a, b) - vec2f(r + 1.0));\n  let x = i32(lo.x) + i32(gid.x);\n  let y = i32(lo.y) + i32(gid.y);\n  if (x < 0 || y < 0 || x >= i32(U.W) || y >= i32(U.H)) { return; }\n  let pt = vec2f(f32(x) + 0.5, f32(y) + 0.5);\n  let ab = b - a;\n  let h = clamp(dot(pt - a, ab) / max(dot(ab, ab), 1e-4), 0.0, 1.0);\n  let d = length(pt - a - ab * h);\n  if (d > r) { return; }\n  let idx = u32(y) * U.W + u32(x);\n  rng = hash2(idx, U.seed);\n  let c = cells[idx];\n  let cur = c_elem(c.x);\n  var T = bitcast<f32>(c.y);\n  let tool = U.p2.z;\n  let e = U.p2.y;\n  if (tool == 0u) {\n    if (rp() > U.p1.y) { return; }\n    let kn = P[e].kind;\n    let kc = P[cur].kind;\n    let replace = U.p2.w == 1u;\n    if (cur == e) { return; }\n    if (!replace) {\n      if (kn == K_STATIC) { if (cur == E_WALL || (kc == K_STATIC && cur != E_EMPTY)) { return; } }\n      else if (kc != K_EMPTY && kc != K_GAS) { return; }\n    }\n    var life = 0u;\n    var fl = 0u;\n    let p = P[e];\n    if (p.lifeMax > 0u) { life = p.lifeMin + rpu() % (p.lifeMax - p.lifeMin + 1u); }\n    if (e == E_EMBER) { fl = FL_BURNING; life = p.fuel; }\n    if (e == E_STEM) { life = 40u + rpu() % 40u; }\n    if (P[e].kind == K_LIQUID && rp() < 0.5) { fl |= FL_DIR; }\n    cells[idx] = vec2u(mk_word(e, rpu(), life, fl), bitcast<u32>(p.temp0));\n    elec[idx] = 0u;\n  } else if (tool == 1u) {\n    cells[idx] = vec2u(0u, bitcast<u32>(U.ambient));\n    elec[idx] = 0u;\n  } else if (tool == 2u || tool == 3u) {\n    let s = U.p1.z * (1.0 - d / (r + 1.0));\n    if (tool == 2u) { T += s; } else { T -= s; }\n    cells[idx].y = bitcast<u32>(clamp(T, -273.0, 6000.0));\n  } else if (tool == 5u) {\n    // launch: fling loose material as particles (p3 = vx, vy, spread)\n    let k = P[cur].kind;\n    if (cur != E_EMPTY && k != K_GAS && (P[cur].flags & F_INDESTRUCT) == 0u && rp() < U.p1.y) {\n      let v = U.p3.xy + vec2f(rp() - 0.5, rp() - 0.5) * U.p3.z;\n      if (emitParticleAged(pt, v, c.x, T, -8.0)) { cells[idx] = vec2u(0u, bitcast<u32>(U.ambient)); }\n    }\n  } else if (tool == 4u) {\n    let p = P[cur];\n    if (p.elec > 0.0 && rp() < 0.6) { elec[idx] = 1u; }\n    if (p.igniteT > 0.0 && rp() < 0.3) { cells[idx].y = bitcast<u32>(max(T, p.igniteT + 60.0)); }\n    if (rp() < 0.05) { flash[idx] = max(flash[idx], 1.5); }\n  }\n}\n";

  // src/shaders/elec.wgsl
  var elec_default = "// Electricity: a Wireworld-style excitable medium living on conductive cells.\n// 0 = ready, 1 = spark head, 2..5 = refractory tail. Runs several times per frame.\n\n@group(0) @binding(0) var<uniform> U: Sim;\n@group(0) @binding(1) var<storage, read> cells: array<vec2u>;\n@group(0) @binding(2) var<storage, read> P: array<Props, 64>;\n@group(0) @binding(3) var<storage, read> src: array<u32>;\n@group(0) @binding(4) var<storage, read_write> dst: array<u32>;\n\n@compute @workgroup_size(16, 16)\nfn main(@builtin(global_invocation_id) gid: vec3u) {\n  if (gid.x >= U.W || gid.y >= U.H) { return; }\n  let idx = gid.y * U.W + gid.x;\n  let e = c_elem(cells[idx].x);\n  let p = P[e];\n  if (p.elec <= 0.0) { dst[idx] = 0u; return; }\n  let s = src[idx];\n  var o = 0u;\n  if (s == 1u) {\n    o = 2u;\n  } else if (s >= 2u) {\n    o = s + 1u;\n    if (o > 5u) { o = 0u; }\n  } else {\n    if (e == E_BATTERY) {\n      if (U.p2.y % 6u == 0u) { o = 1u; }\n    } else {\n      var n = 0u;\n      for (var dy = -1; dy <= 1; dy++) {\n        for (var dx = -1; dx <= 1; dx++) {\n          if (dx == 0 && dy == 0) { continue; }\n          let x = i32(gid.x) + dx;\n          let y = i32(gid.y) + dy;\n          if (x < 0 || y < 0 || x >= i32(U.W) || y >= i32(U.H)) { continue; }\n          if (src[u32(y) * U.W + u32(x)] == 1u) { n++; }\n        }\n      }\n      if (n > 0u) {\n        var r = hash2(idx, U.seed);\n        let pr = 1.0 - pow(1.0 - p.elec, f32(n));\n        if (rnd(&r) < pr) { o = 1u; }\n      }\n    }\n  }\n  dst[idx] = o;\n}\n";

  // src/shaders/particles.wgsl
  var particles_default = "// Free-flying particles: cells knocked out of the grid by blasts and wind fly ballistically,\n// then claim an empty cell with an atomic compare-exchange when they land.\n\n@group(0) @binding(0) var<uniform> U: Sim;\n@group(0) @binding(1) var<storage, read_write> cells: array<atomic<u32>>;\n@group(0) @binding(2) var<storage, read> P: array<Props, 64>;\n@group(0) @binding(3) var<storage, read> src: array<Particle>;\n@group(0) @binding(4) var<storage, read_write> dst: array<Particle>;\n@group(0) @binding(5) var<storage, read_write> ctr: array<atomic<u32>, 80>;\n@group(0) @binding(6) var<storage, read> airv: array<vec2f>;\n@group(0) @binding(7) var<storage, read_write> pbuf: array<atomic<u32>>;\n\nvar<private> ghost: bool;\nfn occupied(x: i32, y: i32) -> bool {\n  if (x < 0 || x >= i32(U.W) || y >= i32(U.H)) { return true; }\n  if (y < 0) { return false; }\n  let w = atomicLoad(&cells[(u32(y) * U.W + u32(x)) * 2u]);\n  if (w == 0u) { return false; }\n  let k = P[c_elem(w)].kind;\n  if (ghost && k == K_LIQUID) { return false; }\n  return k != K_GAS;\n}\n\nfn tryClaim(x: i32, y: i32, word: u32, temp: f32) -> bool {\n  if (x < 0 || x >= i32(U.W) || y < 0 || y >= i32(U.H)) { return false; }\n  let i = (u32(y) * U.W + u32(x)) * 2u;\n  let cur = atomicLoad(&cells[i]);\n  if (cur != 0u && P[c_elem(cur)].kind != K_GAS) { return false; }\n  let r = atomicCompareExchangeWeak(&cells[i], cur, word);\n  if (r.exchanged) { atomicStore(&cells[i + 1u], bitcast<u32>(temp)); return true; }\n  return false;\n}\n\nfn airAt(p: vec2f) -> vec2f {\n  let a = clamp(p / f32(AIR_SCALE), vec2f(0.0), vec2f(f32(U.AW) - 1.0, f32(U.AH) - 1.0));\n  return airv[u32(a.y) * U.AW + u32(a.x)];\n}\n\nfn append(p: Particle) {\n  let idx = atomicAdd(&ctr[PC_BASE + U.p2.x], 1u);\n  if (idx < U.maxParticles) { dst[idx] = p; }\n}\n\n@compute @workgroup_size(256)\nfn update(@builtin(global_invocation_id) gid: vec3u) {\n  let n = min(atomicLoad(&ctr[PC_BASE + U.p2.y]), U.maxParticles);\n  if (gid.x >= n) { return; }\n  var p = src[gid.x];\n  let e = c_elem(p.word);\n  let pr = P[e];\n  var rng = hash2(gid.x, U.seed);\n  p.age += 1.0;\n  ghost = p.age < 0.0;\n  let isGas = pr.kind == K_GAS;\n  // fire sparks burn out in flight\n  if (isGas) {\n    let l = c_life(p.word);\n    if (l <= 2u) { return; }\n    p.word = set_life(p.word, l - 2u);\n  }\n  var drag = 0.02;\n  var grav = U.gravity;\n  if (isGas) { drag = 0.06; grav *= -0.15; }\n  if (e == E_EMBER || e == E_ASH || e == E_SNOW) { drag = 0.08; grav *= 0.4; }\n  p.vel += (airAt(p.pos) - p.vel) * drag;\n  p.vel.y += grav;\n  let sp = length(p.vel);\n  if (sp > 24.0) { p.vel *= 24.0 / sp; }\n\n  let steps = clamp(u32(ceil(max(abs(p.vel.x), abs(p.vel.y)))), 1u, 24u);\n  let dv = p.vel / f32(steps);\n  var pos = p.pos;\n  var hit = false;\n  var hitPos = pos;\n  for (var s = 0u; s < steps; s++) {\n    let np = pos + dv;\n    let c = vec2i(floor(np));\n    if (occupied(c.x, c.y)) { hit = true; hitPos = np; break; }\n    pos = np;\n  }\n  p.pos = pos;\n  if (hit) {\n    // liquids splash: bounce once off what they hit\n    if (pr.kind == K_LIQUID && sp > 5.0 && p.pad < 1.0 && !ghost) {\n      let c = vec2i(floor(hitPos));\n      let fromSide = vec2i(floor(pos)).x != c.x;\n      if (fromSide) { p.vel.x = -p.vel.x * 0.35; } else { p.vel.y = -abs(p.vel.y) * 0.3; }\n      p.vel.x += (rnd(&rng) - 0.5) * sp * 0.4;\n      p.pad = 1.0;\n      atomicAdd(&ctr[ST_BASE + S_SPLASH * 2u], 1u);\n      atomicAdd(&ctr[ST_BASE + S_SPLASH * 2u + 1u], u32(max(p.pos.x / 16.0, 0.0)));\n      append(p);\n      return;\n    }\n    if (isGas) { return; }\n  }\n  let settle = (hit && !ghost) || p.age > 900.0;\n  if (settle) {\n    let c = vec2i(floor(p.pos));\n    if (tryClaim(c.x, c.y, p.word, p.temp)) { return; }\n    if (tryClaim(c.x, c.y - 1, p.word, p.temp)) { return; }\n    if (tryClaim(c.x + select(-1, 1, rnd(&rng) < 0.5), c.y - 1, p.word, p.temp)) { return; }\n    if (p.age > 1400.0) { return; }\n    p.vel = vec2f((rnd(&rng) - 0.5) * 1.5, -1.0);\n  }\n  if (p.pos.y > f32(U.H) + 4.0) { return; }\n  append(p);\n}\n\n@compute @workgroup_size(256)\nfn splat(@builtin(global_invocation_id) gid: vec3u) {\n  let n = min(atomicLoad(&ctr[PC_BASE + U.p2.x]), U.maxParticles);\n  if (gid.x >= n) { return; }\n  let p = dst[gid.x];\n  let sp = length(p.vel);\n  let len = u32(clamp(sp * 0.7, 1.0, 7.0));\n  let dir = p.vel / max(sp, 1e-3);\n  let e = c_elem(p.word);\n  let tq = u32(clamp(p.temp + 300.0, 0.0, 65535.0));\n  for (var k = 0u; k < len; k++) {\n    let q = p.pos - dir * f32(k);\n    let c = vec2i(floor(q));\n    if (c.x < 0 || c.y < 0 || c.x >= i32(U.W) || c.y >= i32(U.H)) { continue; }\n    let bright = 255u - min(k * 255u / len, 230u);\n    atomicMax(&pbuf[u32(c.y) * U.W + u32(c.x)], (tq << 16u) | (bright << 8u) | e);\n  }\n}\n";

  // src/shaders/explode.wgsl
  var explode_default = "// Explosions: one workgroup per event. Heats, vaporises and flings everything in the blast\n// radius into the particle system. Events were produced on the previous frame (or by tools).\n\n@group(0) @binding(0) var<uniform> U: Sim;\n@group(0) @binding(1) var<storage, read_write> cells: array<vec2u>;\n@group(0) @binding(2) var<storage, read> P: array<Props, 64>;\n@group(0) @binding(3) var<storage, read> events: array<Event, 512>;\n@group(0) @binding(4) var<storage, read_write> ctr: array<atomic<u32>, 80>;\n@group(0) @binding(5) var<storage, read_write> parts: array<Particle>;\n@group(0) @binding(6) var<storage, read_write> flash: array<f32>;\n@group(0) @binding(7) var<storage, read> cpuev: array<vec4f, 16>;\n\nfn emitParticle(pos: vec2f, vel: vec2f, word: u32, temp: f32) -> bool {\n  let idx = atomicAdd(&ctr[PC_BASE + U.p2.x], 1u);\n  if (idx >= U.maxParticles) { return false; }\n  parts[idx] = Particle(pos, vel, word, temp, 0.0, 0.0);\n  return true;\n}\n\n@compute @workgroup_size(256)\nfn main(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) lid: u32) {\n  let slot = wg.x;\n  let prev = 1u - U.parity;\n  var ev: Event;\n  if (slot < MAX_EVENTS) {\n    if (slot >= min(atomicLoad(&ctr[EV_BASE + prev]), MAX_EVENTS)) { return; }\n    ev = events[prev * MAX_EVENTS + slot];\n  } else {\n    let c = slot - MAX_EVENTS;\n    if (c >= U.p2.z) { return; }\n    let v = cpuev[c];\n    ev = Event(v.xy, v.z, u32(v.w));\n  }\n  if (lid == 0u) {\n    atomicAdd(&ctr[ST_BASE + S_BOOM * 2u], u32(ev.power * 4.0) + 1u);\n    atomicAdd(&ctr[ST_BASE + S_BOOM * 2u + 1u], (u32(ev.power * 4.0) + 1u) * u32(max(ev.pos.x / 16.0, 0.0)));\n  }\n  let R = clamp(ev.power * 2.0 + 2.0, 3.0, 64.0);\n  let Ri = i32(ceil(R));\n  let side = u32(2 * Ri + 1);\n  let total = side * side;\n  let cx = i32(floor(ev.pos.x));\n  let cy = i32(floor(ev.pos.y));\n  for (var k = lid; k < total; k += 256u) {\n    let dx = i32(k % side) - Ri;\n    let dy = i32(k / side) - Ri;\n    let d = length(vec2f(f32(dx), f32(dy)));\n    if (d > R) { continue; }\n    let x = cx + dx;\n    let y = cy + dy;\n    if (x < 0 || y < 0 || x >= i32(U.W) || y >= i32(U.H)) { continue; }\n    let idx = u32(y) * U.W + u32(x);\n    var rng = hash2(idx, U.seed ^ (slot * 7919u));\n    let s = 1.0 - d / R;\n    var c = cells[idx];\n    let e = c_elem(c.x);\n    let p = P[e];\n    var T = bitcast<f32>(c.y) + ev.power * select(90.0, 22.0, e == E_EMPTY) * s * s;\n    if (s > 0.3) { flash[idx] = max(flash[idx], s * s * min(ev.power, 20.0) * 0.25); }\n    if (e == E_EMPTY) {\n      if (s > 0.6 && rnd(&rng) < 0.22) {\n        cells[idx] = vec2u(mk_word(E_FIRE, rndu(&rng), 20u + rndu(&rng) % 50u, 0u), bitcast<u32>(max(T, 1200.0)));\n      } else {\n        cells[idx].y = bitcast<u32>(T);\n      }\n      continue;\n    }\n    if ((p.flags & F_INDESTRUCT) != 0u) { cells[idx].y = bitcast<u32>(T); continue; }\n    if (p.explode > 0.0) { T = max(T, p.igniteT + 150.0); }\n    let blast = s * ev.power / 8.0;\n    if (blast > p.hardness * 1.1 && rnd(&rng) < 0.92) {\n      if (s > 0.75 && p.explode <= 0.0 && rnd(&rng) < 0.45) {\n        cells[idx] = vec2u(mk_word(E_FIRE, rndu(&rng), 25u + rndu(&rng) % 45u, 0u), bitcast<u32>(max(T, 1300.0)));\n        continue;\n      }\n      var dir = vec2f(f32(dx), f32(dy));\n      if (d < 0.5) { dir = vec2f(rnd(&rng) - 0.5, -1.0); }\n      dir = normalize(dir);\n      let speed = (ev.power * 0.9 + 3.0) * (0.35 + s) * (0.6 + rnd(&rng) * 0.6);\n      var vel = dir * speed + vec2f((rnd(&rng) - 0.5) * 2.0, -1.5 * s);\n      var w = c.x;\n      if (p.igniteT > 0.0 && p.explode <= 0.0 && T > p.igniteT) { w = set_flags(w, FL_BURNING); w = set_life(w, p.fuel); }\n      if (emitParticle(vec2f(f32(x) + 0.5, f32(y) + 0.5), vel, w, T)) {\n        cells[idx] = vec2u(0u, bitcast<u32>(T * 0.5));\n        // a few hot sparks ride along with the debris\n        if (rnd(&rng) < 0.025) {\n          emitParticle(vec2f(f32(x) + 0.5, f32(y) + 0.5), vel * 1.4, mk_word(E_FIRE, rndu(&rng), 60u + rndu(&rng) % 120u, 0u), 1200.0);\n        }\n        continue;\n      }\n    }\n    cells[idx].y = bitcast<u32>(T);\n  }\n}\n";

  // src/shaders/bolt.wgsl
  var bolt_default = "// Lightning: thread 0 walks a jagged path from the start point toward the target and on down\n// until it strikes something; other threads grow side branches from that path.\n// p0 = (start.xy, target.xy), p1.x = intensity\n\n@group(0) @binding(0) var<uniform> U: Sim;\n@group(0) @binding(1) var<storage, read_write> cells: array<vec2u>;\n@group(0) @binding(2) var<storage, read> P: array<Props, 64>;\n@group(0) @binding(3) var<storage, read_write> elec: array<u32>;\n@group(0) @binding(4) var<storage, read_write> flash: array<f32>;\n@group(0) @binding(5) var<storage, read_write> events: array<Event, 512>;\n@group(0) @binding(6) var<storage, read_write> ctr: array<atomic<u32>, 80>;\n\nconst MAXP: u32 = 1536u;\nvar<workgroup> path: array<vec2f, 1536>;\nvar<workgroup> plen: u32;\n\nfn passable(x: i32, y: i32) -> i32 {\n  // 1 = free, 0 = hit, -1 = out of bounds\n  if (x < 0 || x >= i32(U.W) || y >= i32(U.H)) { return -1; }\n  if (y < 0) { return 1; }\n  let k = P[c_elem(cells[u32(y) * U.W + u32(x)].x)].kind;\n  if (k == K_EMPTY || k == K_GAS) { return 1; }\n  return 0;\n}\n\nfn mark(p: vec2f, v: f32) {\n  let x = i32(floor(p.x));\n  let y = i32(floor(p.y));\n  if (x < 0 || y < 0 || x >= i32(U.W) || y >= i32(U.H)) { return; }\n  let i = u32(y) * U.W + u32(x);\n  flash[i] = max(flash[i], v);\n  let e = c_elem(cells[i].x);\n  if (P[e].elec > 0.0) { elec[i] = 1u; }\n}\n\nfn rot(v: vec2f, a: f32) -> vec2f { let c = cos(a); let s = sin(a); return vec2f(v.x * c - v.y * s, v.x * s + v.y * c); }\n\n@compute @workgroup_size(32)\nfn main(@builtin(local_invocation_index) lid: u32) {\n  let inten = U.p1.x;\n  if (lid == 0u) {\n    var rng = U.seed;\n    var pos = U.p0.xy;\n    let tgt = U.p0.zw;\n    var n = 0u;\n    var passed = false;\n    var hit = false;\n    var dir = vec2f(0.0, 1.0);\n    loop {\n      if (n >= MAXP - 8u) { break; }\n      let toT = tgt - pos;\n      var want = vec2f(0.0, 1.0);\n      if (!passed && length(toT) > 6.0) { want = normalize(toT); } else { passed = true; }\n      dir = normalize(mix(dir, rot(want, (rnd(&rng) - 0.5) * 1.9), 0.75));\n      let seg = 2u + rndu(&rng) % 6u;\n      for (var j = 0u; j < seg; j++) {\n        pos += dir;\n        let r = passable(i32(floor(pos.x)), i32(floor(pos.y)));\n        if (r == -1) { hit = true; break; }\n        path[n] = pos; n++;\n        mark(pos, 3.2 * inten);\n        if (r == 0) { hit = true; break; }\n      }\n      if (hit) { break; }\n    }\n    plen = n;\n    if (hit && n > 0u) {\n      let c = vec2i(floor(pos));\n      for (var dy = -4; dy <= 4; dy++) {\n        for (var dx = -4; dx <= 4; dx++) {\n          let d = length(vec2f(f32(dx), f32(dy)));\n          if (d > 4.5) { continue; }\n          let x = c.x + dx;\n          let y = c.y + dy;\n          if (x < 0 || y < 0 || x >= i32(U.W) || y >= i32(U.H)) { continue; }\n          let i = u32(y) * U.W + u32(x);\n          let T = bitcast<f32>(cells[i].y) + 1700.0 * inten * (1.0 - d / 5.5);\n          cells[i].y = bitcast<u32>(min(T, 5000.0));\n          flash[i] = max(flash[i], 4.0 * inten);\n          if (P[c_elem(cells[i].x)].elec > 0.0) { elec[i] = 1u; }\n        }\n      }\n      let slot = atomicAdd(&ctr[EV_BASE + U.parity], 1u);\n      if (slot < MAX_EVENTS) { events[U.parity * MAX_EVENTS + slot] = Event(pos, 3.5 * inten, 0u); }\n    }\n  }\n  workgroupBarrier();\n  let n = plen;\n  if (lid == 0u || n < 20u) { return; }\n  var rng = hash2(U.seed, lid * 977u);\n  if (rnd(&rng) > 0.75) { return; }\n  var pos = path[u32(rnd(&rng) * f32(n) * 0.85)];\n  var dir = normalize(vec2f(select(-1.0, 1.0, rnd(&rng) < 0.5), 0.6 + rnd(&rng)));\n  let len = 15u + rndu(&rng) % 70u;\n  for (var j = 0u; j < len; j++) {\n    if (j % 4u == 0u) { dir = normalize(rot(dir, (rnd(&rng) - 0.5) * 1.4) + vec2f(0.0, 0.15)); }\n    pos += dir;\n    let r = passable(i32(floor(pos.x)), i32(floor(pos.y)));\n    if (r != 1) { break; }\n    mark(pos, 1.6 * inten * (1.0 - f32(j) / f32(len)));\n  }\n}\n";

  // src/shaders/air.wgsl
  var air_default = "// Coarse compressible air (1 air cell = 4x4 world cells). A damped acoustic model:\n// pressure pushes velocity, velocity divergence changes pressure, so explosions launch real\n// shockwaves that reflect off walls. Velocity is in world cells / frame.\n// p1 = wind brush (x, y, radius, strength), p3 = (dirx, diry, substep dt, 0), p2.z = cpu events, p2.w = first substep\n\n@group(0) @binding(0) var<uniform> U: Sim;\n@group(0) @binding(1) var<storage, read> cells: array<vec2u>;\n@group(0) @binding(2) var<storage, read> P: array<Props, 64>;\n@group(0) @binding(3) var<storage, read> velSrc: array<vec2f>;\n@group(0) @binding(4) var<storage, read> presSrc: array<f32>;\n@group(0) @binding(5) var<storage, read_write> velDst: array<vec2f>;\n@group(0) @binding(6) var<storage, read_write> presDst: array<f32>;\n@group(0) @binding(7) var<storage, read> events: array<Event, 512>;\n@group(0) @binding(8) var<storage, read> ctr: array<u32, 80>;\n@group(0) @binding(9) var<storage, read> cpuev: array<vec4f, 16>;\n\nconst KP: f32 = 0.55;\nconst KD: f32 = 0.5;\n\nfn ai(x: i32, y: i32) -> u32 {\n  return u32(clamp(y, 0, i32(U.AH) - 1)) * U.AW + u32(clamp(x, 0, i32(U.AW) - 1));\n}\n\nfn solidity(ax: i32, ay: i32) -> vec2f {\n  // x = solid samples (0..4), y = mean temperature of open samples\n  var solid = 0.0;\n  var ts = 0.0;\n  var tn = 0.0;\n  for (var sy = 0; sy < 2; sy++) {\n    for (var sx = 0; sx < 2; sx++) {\n      let x = ax * 4 + 1 + sx * 2;\n      let y = ay * 4 + 1 + sy * 2;\n      if (x >= i32(U.W) || y >= i32(U.H)) { solid += 1.0; continue; }\n      let c = cells[u32(y) * U.W + u32(x)];\n      let k = P[c_elem(c.x)].kind;\n      if (k == K_STATIC || k == K_POWDER || k == K_LIQUID) { solid += 1.0; } else { ts += bitcast<f32>(c.y); tn += 1.0; }\n    }\n  }\n  return vec2f(solid, select(U.ambient, ts / max(tn, 1.0), tn > 0.0));\n}\n\nfn sampleVel(p: vec2f) -> vec2f {\n  let q = p - 0.5;\n  let i = vec2i(floor(q));\n  let f = q - floor(q);\n  let a = velSrc[ai(i.x, i.y)];\n  let b = velSrc[ai(i.x + 1, i.y)];\n  let c = velSrc[ai(i.x, i.y + 1)];\n  let d = velSrc[ai(i.x + 1, i.y + 1)];\n  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);\n}\n\n@compute @workgroup_size(16, 16)\nfn vel(@builtin(global_invocation_id) gid: vec3u) {\n  if (gid.x >= U.AW || gid.y >= U.AH) { return; }\n  let x = i32(gid.x);\n  let y = i32(gid.y);\n  let i = gid.y * U.AW + gid.x;\n  let sol = solidity(x, y);\n  if (sol.x >= 3.0) { velDst[i] = vec2f(0.0); return; }\n  let dt = U.p3.z;\n  let v0 = velSrc[i];\n  var v = sampleVel(vec2f(f32(x) + 0.5, f32(y) + 0.5) - v0 * (dt / f32(AIR_SCALE)));\n  let pl = presSrc[ai(x - 1, y)];\n  let pr = presSrc[ai(x + 1, y)];\n  let pu = presSrc[ai(x, y - 1)];\n  let pd = presSrc[ai(x, y + 1)];\n  v -= vec2f(pr - pl, pd - pu) * 0.5 * KP;\n  // buoyancy: hot air rises\n  v.y -= clamp((sol.y - U.ambient) * 0.00045, -0.03, 0.35) * dt;\n  // wind tool\n  let wb = U.p1;\n  if (wb.w > 0.0) {\n    let d = length(vec2f(f32(x) + 0.5, f32(y) + 0.5) * f32(AIR_SCALE) - wb.xy);\n    if (d < wb.z) { v += U.p3.xy * wb.w * (1.0 - d / wb.z) * dt; }\n  }\n  // ambient breeze\n  v.x += (U.p0.x - v.x) * 0.002;\n  v *= 0.992;\n  let l = length(v);\n  if (l > 14.0) { v *= 14.0 / l; }\n  velDst[i] = v;\n}\n\n@compute @workgroup_size(16, 16)\nfn pres(@builtin(global_invocation_id) gid: vec3u) {\n  if (gid.x >= U.AW || gid.y >= U.AH) { return; }\n  let x = i32(gid.x);\n  let y = i32(gid.y);\n  let i = gid.y * U.AW + gid.x;\n  let vl = velDst[ai(x - 1, y)].x;\n  let vr = velDst[ai(x + 1, y)].x;\n  let vu = velDst[ai(x, y - 1)].y;\n  let vd = velDst[ai(x, y + 1)].y;\n  let div = (vr - vl + vd - vu) * 0.5;\n  var p = presSrc[i] * 0.975 - div * KD;\n  if (U.p2.w == 1u) {\n    let here = (vec2f(f32(x), f32(y)) + 0.5) * f32(AIR_SCALE);\n    let prev = 1u - U.parity;\n    let n = min(ctr[EV_BASE + prev], MAX_EVENTS);\n    for (var k = 0u; k < n; k++) {\n      let ev = events[prev * MAX_EVENTS + k];\n      let r = ev.power * 3.0 + 6.0;\n      let d = length(here - ev.pos);\n      if (d < r) { p += ev.power * 0.9 * (1.0 - d / r); }\n    }\n    for (var k = 0u; k < U.p2.z; k++) {\n      let ev = cpuev[k];\n      let r = ev.z * 3.0 + 6.0;\n      let d = length(here - ev.xy);\n      if (d < r) { p += ev.z * 0.9 * (1.0 - d / r); }\n    }\n  }\n  presDst[i] = clamp(p, -60.0, 60.0);\n}\n";

  // src/elements.ts
  var F_ACIDPROOF = 1;
  var F_INDESTRUCT = 2;
  var F_NEON = 4;
  var F_ALWAYSBURN = 8;
  var F_FLOATY = 16;
  var SND_COUNT = 16;
  var D = (e) => e;
  var ELEMENTS = [
    D({ key: "EMPTY", name: "Eraser", kind: 0 /* Empty */, density: 1, color: ["#000000", "#000000"], vis: 0, opacity: 0, conduct: 0.04, heatcap: 0.2, ui: null }),
    D({ key: "WALL", name: "Wall", kind: 1 /* Static */, color: ["#3b3f47", "#454a53"], hardness: 1, flags: F_ACIDPROOF | F_INDESTRUCT, conduct: 0.02, ui: { cat: "Solids", desc: "Indestructible. Acid and blasts cannot touch it." } }),
    D({ key: "STONE", name: "Stone", kind: 1 /* Static */, color: ["#6b6460", "#7d766f"], hardness: 0.6, conduct: 0.08, heatcap: 1.2, high: [1150, "LAVA", 0.02], ui: { cat: "Solids", desc: "Melts into lava around 1150\xB0." } }),
    D({ key: "SAND", name: "Sand", kind: 2 /* Powder */, density: 40, color: ["#d8b26e", "#c99d55"], hardness: 0.1, conduct: 0.06, spread: 0.9, fall: 0.97, high: [1500, "MOLTEN_GLASS", 0.02], ui: { cat: "Powders", desc: "Piles up. Melts into glass." } }),
    D({ key: "WATER", name: "Water", kind: 3 /* Liquid */, density: 10, color: ["#1f63c8", "#2a74d8"], vis: 0.72, opacity: 0.06, rm: 3 /* Water */, conduct: 0.2, heatcap: 3, high: [100, "STEAM", 0.2], low: [-1, "ICE", 0.03], elec: 0.55, spread: 0.95, fall: 1, ui: { cat: "Liquids", desc: "Puts out fire, boils, freezes and conducts electricity." } }),
    D({ key: "FIRE", name: "Fire", kind: 4 /* Gas */, density: 0.3, color: ["#ff8a1c", "#ffb43c"], vis: 0.85, opacity: 0.08, emit: ["#ff7a1a", 5], rm: 1 /* Fire */, conduct: 0.35, heatcap: 0.4, temp0: 950, life: [18, 70], lifeRate: 1, decayInto: "EMPTY", spread: 0.35, fall: 0.75, ui: { cat: "Energy", desc: "Short-lived and very hot. Rises and ignites what it touches." } }),
    D({ key: "SMOKE", name: "Smoke", kind: 4 /* Gas */, density: 0.6, color: ["#3c3a3a", "#4a4645"], vis: 0.55, opacity: 0.12, rm: 10 /* Smoke */, conduct: 0.05, heatcap: 0.3, temp0: 150, life: [120, 255], lifeRate: 0.35, decayInto: "EMPTY", spread: 0.4, fall: 0.5, ui: { cat: "Gases", desc: "Drifts, billows and fades." } }),
    D({ key: "STEAM", name: "Steam", kind: 4 /* Gas */, density: 0.4, color: ["#c7d3e0", "#e4ebf2"], vis: 0.35, opacity: 0.05, rm: 11 /* Steam */, conduct: 0.06, heatcap: 0.6, temp0: 130, low: [95, "WATER", 4e-3], life: [200, 255], lifeRate: 0.02, decayInto: "EMPTY", spread: 0.5, fall: 0.7, ui: { cat: "Gases", desc: "Condenses back into water as it cools." } }),
    D({ key: "WOOD", name: "Wood", kind: 1 /* Static */, color: ["#6b4423", "#7d5230"], hardness: 0.35, conduct: 0.03, heatcap: 1.5, ignite: 300, burnInto: "ASH", fuel: 255, burnRate: 0.06, burnTemp: 820, ui: { cat: "Solids", desc: "Burns slowly into ash and drops embers." } }),
    D({ key: "PLANT", name: "Plant", kind: 1 /* Static */, color: ["#2f8f3a", "#3fae45"], rm: 8 /* Plant */, hardness: 0.15, conduct: 0.05, heatcap: 1.2, ignite: 190, burnInto: "EMPTY", fuel: 40, burnRate: 0.25, burnTemp: 650, ui: { cat: "Life", desc: "Grows into water. Very flammable." } }),
    D({ key: "OIL", name: "Oil", kind: 3 /* Liquid */, density: 8, color: ["#3a2a12", "#4d3816"], vis: 0.9, opacity: 0.4, conduct: 0.06, heatcap: 1.2, ignite: 230, burnInto: "SMOKE", fuel: 80, burnRate: 0.2, burnTemp: 950, spread: 0.7, fall: 1, ui: { cat: "Liquids", desc: "Floats on water and burns ferociously." } }),
    D({ key: "ACID", name: "Acid", kind: 3 /* Liquid */, density: 12, color: ["#7ef03a", "#a6ff4f"], vis: 0.8, opacity: 0.05, emit: ["#5cff2a", 0.35], rm: 12 /* Acid */, conduct: 0.1, heatcap: 1.5, high: [180, "TOXIC", 0.05], elec: 0.5, spread: 0.85, fall: 1, flags: F_ACIDPROOF, ui: { cat: "Liquids", desc: "Eats through almost anything. Glass and walls resist it." } }),
    D({ key: "LAVA", name: "Lava", kind: 3 /* Liquid */, density: 25, color: ["#ff5a10", "#ff8a20"], vis: 1, opacity: 1, emit: ["#ff4a08", 3.2], rm: 2 /* Lava */, conduct: 0.18, heatcap: 2.5, temp0: 1400, low: [850, "STONE", 0.01], elec: 0.2, spread: 0.12, fall: 0.8, ui: { cat: "Liquids", desc: "Molten rock. Glows, sets things on fire, hardens in water." } }),
    D({ key: "METAL", name: "Steel", kind: 1 /* Static */, color: ["#8a9099", "#a1a7ae"], rm: 7 /* Metal */, hardness: 0.85, conduct: 0.45, heatcap: 1, high: [1450, "MOLTEN_METAL", 0.02], elec: 1, ui: { cat: "Solids", desc: "Conducts heat and electricity. Melts at 1450\xB0." } }),
    D({ key: "COPPER", name: "Copper", kind: 1 /* Static */, color: ["#c2703d", "#d98a52"], rm: 7 /* Metal */, hardness: 0.7, conduct: 0.5, heatcap: 0.9, high: [1085, "MOLTEN_METAL", 0.02], elec: 1, ui: { cat: "Electric", desc: "The best conductor. Draw wires with it." } }),
    D({ key: "GLASS", name: "Glass", kind: 1 /* Static */, color: ["#a8d8e8", "#c4ecf6"], vis: 0.28, opacity: 0.03, rm: 6 /* Glass */, hardness: 0.4, conduct: 0.05, high: [1500, "MOLTEN_GLASS", 0.02], flags: F_ACIDPROOF, ui: { cat: "Solids", desc: "Transparent and acid-proof. Light passes through." } }),
    D({ key: "ICE", name: "Ice", kind: 1 /* Static */, color: ["#a9dcf5", "#c9ecff"], vis: 0.75, opacity: 0.2, rm: 16 /* Ice */, hardness: 0.3, conduct: 0.2, heatcap: 2, temp0: -20, high: [1, "WATER", 0.03], ui: { cat: "Solids", desc: "Melts into water and freezes water next to it." } }),
    D({ key: "SNOW", name: "Snow", kind: 2 /* Powder */, density: 9, color: ["#e8f0f8", "#ffffff"], hardness: 0.05, conduct: 0.1, heatcap: 1.5, temp0: -8, high: [1, "WATER", 0.05], spread: 0.25, fall: 0.6, ui: { cat: "Powders", desc: "Drifts down softly and melts." } }),
    D({ key: "SALT", name: "Salt", kind: 2 /* Powder */, density: 35, color: ["#eeeeee", "#d8d8de"], hardness: 0.1, conduct: 0.06, spread: 0.6, fall: 0.95, ui: { cat: "Powders", desc: "Dissolves in water to make conductive salt water." } }),
    D({ key: "SALTWATER", name: "Salt water", kind: 3 /* Liquid */, density: 11, color: ["#2a6fb8", "#3a80c4"], vis: 0.72, opacity: 0.06, rm: 3 /* Water */, conduct: 0.2, heatcap: 3, high: [104, "STEAM", 0.2], low: [-12, "ICE", 0.02], elec: 0.97, spread: 0.95, fall: 1, ui: { cat: "Liquids", desc: "Conducts electricity much better than fresh water." } }),
    D({ key: "GUNPOWDER", name: "Gunpowder", kind: 2 /* Powder */, density: 30, color: ["#2b2b2e", "#3c3a3a"], hardness: 0.1, conduct: 0.08, ignite: 180, explode: 5, spread: 0.55, fall: 0.95, ui: { cat: "Explosive", desc: "Explodes when heated. Lay a trail as a fuse." } }),
    D({ key: "NITRO", name: "Nitro", kind: 3 /* Liquid */, density: 13, color: ["#d4e05a", "#e8f070"], vis: 0.85, opacity: 0.1, conduct: 0.1, ignite: 120, explode: 14, spread: 0.8, fall: 1, ui: { cat: "Explosive", desc: "A very violent liquid explosive. Heat or a spark sets it off." } }),
    D({ key: "C4", name: "C-4", kind: 1 /* Static */, color: ["#d8cfb0", "#e6dec2"], hardness: 0.3, conduct: 0.04, ignite: 420, explode: 22, ui: { cat: "Explosive", desc: "A stable charge. Needs electricity or extreme heat." } }),
    D({ key: "THERMITE", name: "Thermite", kind: 2 /* Powder */, density: 45, color: ["#8a3a2a", "#a04a35"], hardness: 0.1, conduct: 0.08, ignite: 600, burnInto: "MOLTEN_METAL", fuel: 200, burnRate: 0.08, burnTemp: 2900, spread: 0.5, fall: 0.95, ui: { cat: "Explosive", desc: "Burns white-hot at 2900\xB0 into molten iron and melts through steel." } }),
    D({ key: "HYDROGEN", name: "Hydrogen", kind: 4 /* Gas */, density: 0.1, color: ["#c8d8ff", "#d8e4ff"], vis: 0.12, opacity: 0, conduct: 0.08, ignite: 480, explode: 2.2, spread: 0.6, fall: 0.9, ui: { cat: "Gases", desc: "Very light. Pops when it meets a flame." } }),
    D({ key: "BATTERY", name: "Battery", kind: 1 /* Static */, color: ["#2c2c34", "#36363f"], emit: ["#3a8cff", 0.25], rm: 14 /* Battery */, hardness: 0.8, elec: 1, flags: F_ACIDPROOF, ui: { cat: "Electric", desc: "Sends electrical pulses into anything it touches." } }),
    D({ key: "NEON", name: "Neon tube", kind: 1 /* Static */, color: ["#5a2a48", "#6a3456"], vis: 0.6, opacity: 0.05, emit: ["#ff2a8a", 0], rm: 4 /* Neon */, hardness: 0.3, elec: 1, flags: F_NEON | F_ACIDPROOF, ui: { cat: "Electric", desc: "Glows when powered. Make signs with it." } }),
    D({ key: "TORCH", name: "Torch", kind: 1 /* Static */, color: ["#5a3a1a", "#6a4422"], emit: ["#ff8a2a", 5], rm: 15 /* Torch */, hardness: 0.5, conduct: 0.3, temp0: 700, flags: F_ALWAYSBURN, ui: { cat: "Energy", desc: "An endless flame." } }),
    D({ key: "CLONE", name: "Cloner", kind: 1 /* Static */, color: ["#2a5a5a", "#2f6a6a"], emit: ["#2affd0", 0.25], rm: 17 /* Clone */, hardness: 1, flags: F_ACIDPROOF | F_INDESTRUCT, ui: { cat: "Special", desc: "Copies the first thing that touches it, forever." } }),
    D({ key: "VOID", name: "Void", kind: 1 /* Static */, color: ["#0a0612", "#120a1e"], emit: ["#6a2aff", 0.3], rm: 18 /* Void */, hardness: 1, flags: F_ACIDPROOF | F_INDESTRUCT, ui: { cat: "Special", desc: "Deletes anything that touches it." } }),
    D({ key: "SEED", name: "Seed", kind: 2 /* Powder */, density: 20, color: ["#9a7a3a", "#b08a40"], hardness: 0.05, ignite: 200, burnInto: "EMPTY", fuel: 10, burnRate: 0.3, burnTemp: 500, spread: 0.3, fall: 0.9, ui: { cat: "Life", desc: "Lands on dirt or sand and grows into a tree." } }),
    D({ key: "STEM", name: "Stem", kind: 1 /* Static */, color: ["#4a8a2a", "#5a9a32"], hardness: 0.3, ignite: 220, burnInto: "ASH", fuel: 60, burnRate: 0.15, burnTemp: 700, ui: null }),
    D({ key: "DIRT", name: "Dirt", kind: 2 /* Powder */, density: 38, color: ["#5a3c24", "#6a4a2e"], hardness: 0.15, conduct: 0.05, spread: 0.3, fall: 0.9, ui: { cat: "Powders", desc: "Soil. Seeds grow in it." } }),
    D({ key: "ASH", name: "Ash", kind: 2 /* Powder */, density: 6, color: ["#5a5654", "#6e6a66"], hardness: 0.05, conduct: 0.03, spread: 0.25, fall: 0.5, ui: { cat: "Powders", desc: "What is left after a fire." } }),
    D({ key: "OBSIDIAN", name: "Obsidian", kind: 1 /* Static */, color: ["#1a1424", "#2a2038"], rm: 6 /* Glass */, hardness: 0.8, conduct: 0.06, high: [1300, "LAVA", 0.02], ui: { cat: "Solids", desc: "Forms where lava meets water." } }),
    D({ key: "MOLTEN_GLASS", name: "Molten glass", kind: 3 /* Liquid */, density: 22, color: ["#ffb060", "#ffd080"], emit: ["#ff8a30", 1.6], rm: 13 /* Molten */, conduct: 0.15, heatcap: 2, temp0: 1600, low: [1100, "GLASS", 0.02], spread: 0.06, fall: 0.7, ui: null }),
    D({ key: "MOLTEN_METAL", name: "Molten iron", kind: 3 /* Liquid */, density: 30, color: ["#ffd070", "#fff0b0"], emit: ["#ffa040", 3], rm: 13 /* Molten */, conduct: 0.4, heatcap: 1.5, temp0: 1700, low: [1250, "METAL", 0.015], elec: 0.9, spread: 0.3, fall: 1, ui: { cat: "Liquids", desc: "Liquid steel. Burns through almost everything." } }),
    D({ key: "CRYO", name: "Liquid N\u2082", kind: 3 /* Liquid */, density: 9, color: ["#bfe8ff", "#dff4ff"], vis: 0.45, opacity: 0.03, rm: 3 /* Water */, conduct: 0.4, heatcap: 0.8, temp0: -196, high: [-180, "FROST", 0.04], spread: 0.95, fall: 1, ui: { cat: "Liquids", desc: "At \u2212196\xB0 it freezes everything and boils into heavy fog." } }),
    D({ key: "FROST", name: "Cold fog", kind: 4 /* Gas */, density: 1.6, color: ["#d8f0ff", "#f0fbff"], vis: 0.3, opacity: 0.04, rm: 11 /* Steam */, conduct: 0.3, heatcap: 0.5, temp0: -150, life: [100, 255], lifeRate: 0.3, decayInto: "EMPTY", spread: 0.7, fall: 0.3, ui: null }),
    D({ key: "TOXIC", name: "Acid fumes", kind: 4 /* Gas */, density: 0.8, color: ["#8ac43a", "#9ad44a"], vis: 0.3, opacity: 0.04, emit: ["#5cff2a", 0.06], conduct: 0.05, life: [100, 255], lifeRate: 0.3, decayInto: "EMPTY", spread: 0.5, fall: 0.4, ui: { cat: "Gases", desc: "Corrosive vapour. Turns back into acid in water." } }),
    D({ key: "CLOUD", name: "Storm cloud", kind: 4 /* Gas */, density: 0.98, color: ["#8a92a8", "#a4abc0"], vis: 0.5, opacity: 0.012, rm: 9 /* Cloud */, conduct: 0.02, temp0: 5, spread: 0.08, fall: 0.02, flags: F_FLOATY, ui: { cat: "Gases", desc: "Drifts and rains. Snows if it is cold." } }),
    D({ key: "EMBER", name: "Ember", kind: 2 /* Powder */, density: 5, color: ["#ff7a20", "#ffaa40"], emit: ["#ff6a10", 2.5], rm: 5 /* Ember */, hardness: 0.05, conduct: 0.2, temp0: 700, ignite: 1, burnInto: "ASH", fuel: 60, burnRate: 0.5, burnTemp: 800, spread: 0.2, fall: 0.4, flags: F_ALWAYSBURN, ui: null }),
    D({ key: "RUST", name: "Rust", kind: 1 /* Static */, color: ["#7a3a1a", "#8a4a22"], hardness: 0.3, conduct: 0.1, ui: null })
  ];
  var NUM_ELEMENTS = ELEMENTS.length;
  var ID = Object.fromEntries(ELEMENTS.map((e, i) => [e.key, i]));
  if (NUM_ELEMENTS > 63) throw new Error("too many elements");
  var KEEP = "_";
  var rules = [
    { a: "WATER", b: "FIRE", ra: "STEAM", rb: "EMPTY", p: 0.5, alt: [KEEP, "EMPTY", 0.6], snd: 1 /* Sizzle */ },
    { a: "SALTWATER", b: "FIRE", ra: "STEAM", rb: "EMPTY", p: 0.5, alt: [KEEP, "EMPTY", 0.6], snd: 1 /* Sizzle */ },
    { a: "ICE", b: "FIRE", ra: "WATER", rb: "EMPTY", p: 0.2, snd: 1 /* Sizzle */ },
    { a: "SNOW", b: "FIRE", ra: "WATER", rb: "EMPTY", p: 0.4, snd: 1 /* Sizzle */ },
    { a: "LAVA", b: "WATER", ra: "OBSIDIAN", rb: "STEAM", p: 0.12, alt: ["STONE", "STEAM", 0.5], snd: 1 /* Sizzle */ },
    { a: "LAVA", b: "SALTWATER", ra: "OBSIDIAN", rb: "STEAM", p: 0.12, snd: 1 /* Sizzle */ },
    { a: "LAVA", b: "ICE", ra: "STONE", rb: "WATER", p: 0.15, snd: 1 /* Sizzle */ },
    { a: "LAVA", b: "SNOW", ra: KEEP, rb: "STEAM", p: 0.4, snd: 1 /* Sizzle */ },
    { a: "MOLTEN_METAL", b: "WATER", ra: "METAL", rb: "STEAM", p: 0.15, alt: [KEEP, "STEAM", 0.6], snd: 1 /* Sizzle */ },
    { a: "MOLTEN_GLASS", b: "WATER", ra: "GLASS", rb: "STEAM", p: 0.15, snd: 1 /* Sizzle */ },
    { a: "SALT", b: "WATER", ra: "EMPTY", rb: "SALTWATER", p: 0.04 },
    { a: "PLANT", b: "WATER", ra: KEEP, rb: "PLANT", p: 0.012, snd: 8 /* Grow */ },
    { a: "CRYO", b: "WATER", ra: "FROST", rb: "ICE", p: 0.25, snd: 7 /* Freeze */ },
    { a: "CRYO", b: "SALTWATER", ra: "FROST", rb: "ICE", p: 0.25, snd: 7 /* Freeze */ },
    { a: "CRYO", b: "FIRE", ra: "FROST", rb: "EMPTY", p: 0.6, snd: 1 /* Sizzle */ },
    { a: "CRYO", b: "LAVA", ra: "FROST", rb: "OBSIDIAN", p: 0.3, snd: 1 /* Sizzle */ },
    { a: "TOXIC", b: "WATER", ra: "EMPTY", rb: "ACID", p: 0.01, snd: 2 /* Fizz */ },
    { a: "ACID", b: "WATER", ra: "WATER", rb: KEEP, p: 15e-4 },
    { a: "METAL", b: "WATER", ra: "RUST", rb: KEEP, p: 15e-5 },
    { a: "METAL", b: "SALTWATER", ra: "RUST", rb: KEEP, p: 15e-4 },
    { a: "FIRE", b: "ICE", ra: "EMPTY", rb: "WATER", p: 0.15, snd: 1 /* Sizzle */ }
  ];
  for (const e of ELEMENTS) {
    if (e.kind === 0 /* Empty */ || e.kind === 4 /* Gas */) continue;
    if ((e.flags ?? 0) & F_ACIDPROOF) continue;
    if (["WATER", "SALTWATER", "CRYO", "LAVA", "MOLTEN_METAL", "MOLTEN_GLASS"].includes(e.key)) continue;
    const h = e.hardness ?? 0.2;
    const into = e.key === "METAL" || e.key === "COPPER" ? "HYDROGEN" : "EMPTY";
    rules.push({ a: "ACID", b: e.key, ra: KEEP, rb: into, p: 0.22 * (1 - h) + 0.015, alt: ["TOXIC", into, 0.25], snd: 2 /* Fizz */ });
  }
  for (const e of ELEMENTS) {
    if (e.kind === 0 /* Empty */ || ["WALL", "VOID", "CLONE"].includes(e.key)) continue;
    rules.push({ a: "VOID", b: e.key, ra: KEEP, rb: "EMPTY", p: 0.9 });
  }
  function buildReactionTable() {
    const N = 64;
    const t = new Uint32Array(N * N * 4);
    const f = new Float32Array(t.buffer);
    const id = (k) => k === KEEP ? 255 : ID[k];
    const put = (a, b, ra, rb, altA, altB, p, altP, snd, heat) => {
      const i = (a * N + b) * 4;
      t[i] = ra | rb << 8 | altA << 16 | altB << 24;
      f[i + 1] = p;
      f[i + 2] = altP;
      t[i + 3] = snd & 255 | Math.max(-32767, Math.min(32767, Math.round(heat))) + 32768 << 16;
    };
    for (const r of rules) {
      const a = ID[r.a], b = ID[r.b];
      if (a === void 0 || b === void 0) throw new Error("bad rule " + r.a + "+" + r.b);
      const ra = id(r.ra), rb = id(r.rb);
      const [aa, ab, ap] = r.alt ? [id(r.alt[0]), id(r.alt[1]), r.alt[2]] : [ra, rb, 0];
      put(a, b, ra, rb, aa, ab, r.p, ap, r.snd ?? 0, r.heat ?? 0);
      put(b, a, rb, ra, ab, aa, r.p, ap, r.snd ?? 0, r.heat ?? 0);
    }
    return t;
  }
  var PROPS_STRIDE = 40;
  function srgbToLinear(c) {
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  function hexToLinear(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [srgbToLinear((n >> 16 & 255) / 255), srgbToLinear((n >> 8 & 255) / 255), srgbToLinear((n & 255) / 255)];
  }
  function buildPropsBuffer() {
    const buf = new ArrayBuffer(64 * PROPS_STRIDE * 4);
    const f = new Float32Array(buf), u = new Uint32Array(buf);
    ELEMENTS.forEach((e, i) => {
      const o2 = i * PROPS_STRIDE;
      const kind = e.kind;
      const ca = hexToLinear(e.color[0]), cb = hexToLinear(e.color[1]);
      const defOpacity = kind === 0 /* Empty */ ? 0 : kind === 4 /* Gas */ ? 0.05 : kind === 3 /* Liquid */ ? 0.15 : 1;
      f.set([...ca, e.vis ?? (kind === 4 /* Gas */ ? 0.5 : 1)], o2);
      f.set([...cb, e.opacity ?? defOpacity], o2 + 4);
      const em = e.emit ? hexToLinear(e.emit[0]).map((c) => c * e.emit[1]) : [0, 0, 0];
      f.set(em, o2 + 8);
      u[o2 + 11] = e.rm ?? 0 /* Default */;
      u[o2 + 12] = kind;
      f[o2 + 13] = kind === 1 /* Static */ ? 1e9 : e.density ?? 1;
      f[o2 + 14] = e.conduct ?? 0.08;
      f[o2 + 15] = e.heatcap ?? 1;
      f[o2 + 16] = e.high ? e.high[0] : 1e9;
      u[o2 + 17] = e.high ? ID[e.high[1]] : i;
      f[o2 + 18] = e.high ? e.high[2] ?? 0.05 : 0;
      f[o2 + 19] = e.low ? e.low[0] : -1e9;
      u[o2 + 20] = e.low ? ID[e.low[1]] : i;
      f[o2 + 21] = e.low ? e.low[2] ?? 0.05 : 0;
      f[o2 + 22] = e.ignite ?? 0;
      u[o2 + 23] = e.burnInto ? ID[e.burnInto] : 0;
      u[o2 + 24] = e.fuel ?? 0;
      f[o2 + 25] = e.burnRate ?? 0.1;
      f[o2 + 26] = e.burnTemp ?? 800;
      f[o2 + 27] = e.explode ?? 0;
      f[o2 + 28] = e.hardness ?? (kind === 1 /* Static */ ? 0.5 : 0.1);
      f[o2 + 29] = e.elec ?? 0;
      u[o2 + 30] = e.life ? e.life[0] : 0;
      u[o2 + 31] = e.life ? e.life[1] : 0;
      f[o2 + 32] = e.lifeRate ?? 1;
      u[o2 + 33] = e.decayInto ? ID[e.decayInto] : 0;
      f[o2 + 34] = e.spread ?? 0.5;
      f[o2 + 35] = e.fall ?? 1;
      f[o2 + 36] = e.temp0 ?? 20;
      u[o2 + 37] = e.flags ?? 0;
    });
    const o = 63 * PROPS_STRIDE;
    u[o + 12] = 1 /* Static */;
    f[o + 13] = 1e9;
    f[o + 14] = 0;
    f[o + 15] = 1;
    f[o + 16] = 1e9;
    u[o + 17] = 63;
    f[o + 19] = -1e9;
    u[o + 20] = 63;
    f[o + 28] = 1;
    u[o + 37] = F_ACIDPROOF | F_INDESTRUCT;
    f[o + 7] = 1;
    return buf;
  }
  function wgslConstants() {
    const lines = ELEMENTS.map((e, i) => `const E_${e.key}: u32 = ${i}u;`);
    lines.push(`const E_BOUND: u32 = 63u;`, `const NUM_ELEMENTS: u32 = ${NUM_ELEMENTS}u;`);
    lines.push(`const K_EMPTY: u32 = 0u; const K_STATIC: u32 = 1u; const K_POWDER: u32 = 2u; const K_LIQUID: u32 = 3u; const K_GAS: u32 = 4u;`);
    lines.push(`const F_ACIDPROOF: u32 = ${F_ACIDPROOF}u; const F_INDESTRUCT: u32 = ${F_INDESTRUCT}u; const F_NEON: u32 = ${F_NEON}u; const F_ALWAYSBURN: u32 = ${F_ALWAYSBURN}u; const F_FLOATY: u32 = ${F_FLOATY}u;`);
    const snd = ["NONE", "SIZZLE", "FIZZ", "CRACKLE", "BOOM", "ZAP", "SPLASH", "FREEZE", "GROW", "POUR", "FLOW", "THUNDER", "GLASS", "HISS"];
    snd.forEach((s, i) => lines.push(`const S_${s}: u32 = ${i}u;`));
    lines.push(`const SND_COUNT: u32 = ${SND_COUNT}u;`);
    const rms = ["DEFAULT", "FIRE", "LAVA", "WATER", "NEON", "EMBER", "GLASS", "METAL", "PLANT", "CLOUD", "SMOKE", "STEAM", "ACID", "MOLTEN", "BATTERY", "TORCH", "ICE", "CLONE", "VOID"];
    rms.forEach((s, i) => lines.push(`const RM_${s}: u32 = ${i}u;`));
    return lines.join("\n") + "\n";
  }
  function uiElements() {
    return ELEMENTS.map((e, i) => ({ id: i, ...e })).filter((e) => e.ui);
  }

  // src/sim.ts
  var SIM_UNIFORM_SIZE = 128;
  var MAX_PARTICLES = 1 << 18;
  var CTR_BYTES = 80 * 4;
  var ST_BASE = 16;
  var EV_BASE = 4;
  function prelude() {
    return wgslConstants() + common_default;
  }
  var Simulation = class {
    constructor(device, W, H, ring) {
      this.device = device;
      this.W = W;
      this.H = H;
      this.ring = ring;
      const n = W * H;
      this.AW = Math.ceil(W / 4);
      this.AH = Math.ceil(H / 4);
      const cellsN = W * H;
      this.settings.passes = cellsN > 3e6 ? 4 : cellsN > 12e5 ? 6 : 8;
      if (cellsN > 3e6) {
        this.settings.elecIters = 2;
        this.settings.flowPasses = 2;
      }
      const an = this.AW * this.AH;
      this.cells = buffer(device, n * 8, STORAGE, "cells");
      this.elec = [buffer(device, n * 4, STORAGE, "elecA"), buffer(device, n * 4, STORAGE, "elecB")];
      this.flash = buffer(device, n * 4, STORAGE, "flash");
      this.pbuf = buffer(device, n * 4, STORAGE, "pbuf");
      this.parts = [buffer(device, MAX_PARTICLES * 32, STORAGE, "partsA"), buffer(device, MAX_PARTICLES * 32, STORAGE, "partsB")];
      this.ctr = buffer(device, CTR_BYTES, STORAGE, "counters");
      this.events = buffer(device, 512 * 16, STORAGE, "events");
      this.airVel = [buffer(device, an * 8, STORAGE, "velA"), buffer(device, an * 8, STORAGE, "velB")];
      this.airPres = [buffer(device, an * 4, STORAGE, "presA"), buffer(device, an * 4, STORAGE, "presB")];
      this.cpuEv = buffer(device, 16 * 16, STORAGE, "cpuEv");
      const props = buildPropsBuffer();
      this.props = buffer(device, props.byteLength, STORAGE, "props");
      device.queue.writeBuffer(this.props, 0, props);
      const react = buildReactionTable();
      this.react = buffer(device, react.byteLength, STORAGE, "react");
      device.queue.writeBuffer(this.react, 0, react);
      for (let i = 0; i < 3; i++) {
        this.staging.push({ buf: device.createBuffer({ size: CTR_BYTES, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }), busy: false });
      }
      const pre = prelude();
      const U = { buffer: ring.buffer, size: SIM_UNIFORM_SIZE };
      const B = (b) => ({ buffer: b });
      const simL = makeLayout(device, ["ud", "s", "r", "r", "s", "r", "s", "s", "s", "s"]);
      const simM = shader(device, "sim", pre + sim_default);
      this.pl.step = compute(device, simM, "step", simL);
      this.pl.paint = compute(device, simM, "paint", simL);
      this.pl.flow = compute(device, simM, "flow", simL);
      for (const d of [0, 1]) {
        this.bg["sim" + d] = bind(device, simL, [U, B(this.cells), B(this.props), B(this.react), B(this.elec[0]), B(this.airVel[0]), B(this.parts[d]), B(this.ctr), B(this.events), B(this.flash)]);
      }
      const elecL = makeLayout(device, ["ud", "r", "r", "r", "s"]);
      this.pl.elec = compute(device, shader(device, "elec", pre + elec_default), "main", elecL);
      for (const k of [0, 1]) this.bg["elec" + k] = bind(device, elecL, [U, B(this.cells), B(this.props), B(this.elec[k]), B(this.elec[1 - k])]);
      const partL = makeLayout(device, ["ud", "s", "r", "r", "s", "s", "r", "s"]);
      const partM = shader(device, "particles", pre + particles_default);
      this.pl.pupdate = compute(device, partM, "update", partL);
      this.pl.psplat = compute(device, partM, "splat", partL);
      for (const s of [0, 1]) {
        this.bg["part" + s] = bind(device, partL, [U, B(this.cells), B(this.props), B(this.parts[s]), B(this.parts[1 - s]), B(this.ctr), B(this.airVel[0]), B(this.pbuf)]);
      }
      const exL = makeLayout(device, ["ud", "s", "r", "r", "s", "s", "s", "r"]);
      this.pl.explode = compute(device, shader(device, "explode", pre + explode_default), "main", exL);
      for (const d of [0, 1]) {
        this.bg["ex" + d] = bind(device, exL, [U, B(this.cells), B(this.props), B(this.events), B(this.ctr), B(this.parts[d]), B(this.flash), B(this.cpuEv)]);
      }
      const boltL = makeLayout(device, ["ud", "s", "r", "s", "s", "s", "s"]);
      this.pl.bolt = compute(device, shader(device, "bolt", pre + bolt_default), "main", boltL);
      this.bg.bolt = bind(device, boltL, [U, B(this.cells), B(this.props), B(this.elec[0]), B(this.flash), B(this.events), B(this.ctr)]);
      const airL = makeLayout(device, ["ud", "r", "r", "r", "r", "s", "s", "r", "r", "r"]);
      const airM = shader(device, "air", pre + air_default);
      this.pl.airVel = compute(device, airM, "vel", airL);
      this.pl.airPres = compute(device, airM, "pres", airL);
      for (const k of [0, 1]) {
        this.bg["air" + k] = bind(device, airL, [U, B(this.cells), B(this.props), B(this.airVel[k]), B(this.airPres[k]), B(this.airVel[1 - k]), B(this.airPres[1 - k]), B(this.events), B(this.ctr), B(this.cpuEv)]);
      }
    }
    device;
    W;
    H;
    ring;
    AW;
    AH;
    cells;
    elec;
    flash;
    pbuf;
    props;
    maxParticles = MAX_PARTICLES;
    parts;
    ctr;
    // [0..1] particle counts, [4..5] event counts, [16..79] stats
    events;
    react;
    airVel;
    airPres;
    cpuEv;
    staging = [];
    pl = {};
    bg = {};
    frame = 0;
    parity = 0;
    psrc = 0;
    tick = 0;
    lastStats = new Uint32Array(64);
    particleCount = 0;
    statsSerial = 0;
    settings = { passes: 8, flowPasses: 8, elecIters: 4, airSubsteps: 2, gravity: 0.16, ambient: 20, rain: 0, breeze: 0, paused: false };
    /** Replace the whole grid (scene load). */
    load(data) {
      const q = this.device.queue;
      q.writeBuffer(this.cells, 0, data);
      const enc = this.device.createCommandEncoder();
      for (const b of [...this.elec, this.flash, this.pbuf, this.ctr, ...this.airVel, ...this.airPres]) enc.clearBuffer(b);
      q.submit([enc.finish()]);
    }
    base() {
      const s = this.settings;
      return {
        W: this.W,
        H: this.H,
        frame: this.frame,
        pass: 0,
        ox: 0,
        oy: 0,
        seed: Math.random() * 4294967295 >>> 0,
        flags: 0,
        AW: this.AW,
        AH: this.AH,
        maxParticles: this.maxParticles,
        parity: this.parity,
        gravity: s.gravity,
        ambient: s.ambient,
        rain: s.rain,
        time: performance.now() / 1e3,
        p0: [0, 0, 0, 0],
        p1: [0, 0, 0, 0],
        p2: [0, 0, 0, 0],
        p3: [0, 0, 0, 0]
      };
    }
    step(enc, ops) {
      const s = this.settings;
      const ring = this.ring;
      const pdst = 1 - this.psrc;
      const p = this.parity;
      const base = this.base();
      const rnd = () => Math.random() * 4294967295 >>> 0;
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
        pass.setBindGroup(0, this.bg["sim" + pdst], [off]);
        const w2 = Math.abs(op.bx - op.ax) + op.radius * 2 + 3;
        const h = Math.abs(op.by - op.ay) + op.radius * 2 + 3;
        pass.dispatchWorkgroups(wg(w2, 8), wg(h, 8));
      }
      if (!s.paused) {
        const sub = Math.max(2, s.airSubsteps & ~1);
        const wind = ops.wind;
        for (let i = 0; i < sub; i++) {
          const off = ring.alloc({
            ...base,
            seed: rnd(),
            p0: [s.breeze, 0, 0, 0],
            p1: wind ? [wind.x, wind.y, wind.radius, wind.strength] : [0, 0, 0, 0],
            p2: [0, 0, ncpu, i === 0 ? 1 : 0],
            p3: wind ? [wind.dx, wind.dy, 1 / sub, 0] : [0, 0, 1 / sub, 0]
          });
          const k = i % 2;
          pass.setBindGroup(0, this.bg["air" + k], [off]);
          pass.setPipeline(this.pl.airVel);
          pass.dispatchWorkgroups(wg(this.AW, 16), wg(this.AH, 16));
          pass.setPipeline(this.pl.airPres);
          pass.dispatchWorkgroups(wg(this.AW, 16), wg(this.AH, 16));
        }
        {
          const off = ring.alloc({ ...base, seed: rnd(), p2: [pdst, 0, ncpu, 0] });
          pass.setPipeline(this.pl.explode);
          pass.setBindGroup(0, this.bg["ex" + pdst], [off]);
          pass.dispatchWorkgroups(256 + ncpu);
        }
        const iters = Math.max(2, s.elecIters & ~1);
        pass.setPipeline(this.pl.elec);
        for (let i = 0; i < iters; i++) {
          const off = ring.alloc({ ...base, seed: rnd(), p2: [0, this.tick++, 0, 0] });
          pass.setBindGroup(0, this.bg["elec" + i % 2], [off]);
          pass.dispatchWorkgroups(wg(this.W, 16), wg(this.H, 16));
        }
        pass.setPipeline(this.pl.step);
        const bx = wg(Math.floor(this.W / 2) + 1, 8), by = wg(Math.floor(this.H / 2) + 1, 8);
        for (let i = 0; i < s.passes; i++) {
          const o = (i + this.frame) % 2;
          const off = ring.alloc({ ...base, pass: i, ox: o, oy: o, seed: rnd(), p2: [pdst, 0, 0, 0] });
          pass.setBindGroup(0, this.bg["sim" + pdst], [off]);
          pass.dispatchWorkgroups(bx, by);
          if (i % 2 === 1 && s.flowPasses > 0) {
            pass.setPipeline(this.pl.flow);
            const fthreads = (Math.floor(this.W / 32) + 2) * this.H;
            for (let f = 0; f < Math.ceil(s.flowPasses / Math.max(1, s.passes / 2)); f++) {
              const offF = ring.alloc({ ...base, ox: (f + i) % 2, seed: rnd(), p2: [pdst, 0, 0, 0] });
              pass.setBindGroup(0, this.bg["sim" + pdst], [offF]);
              pass.dispatchWorkgroups(wg(fthreads, 64));
            }
            pass.setPipeline(this.pl.step);
          }
        }
      }
      {
        if (!s.paused) {
          const off = ring.alloc({ ...base, seed: rnd(), p2: [pdst, this.psrc, 0, 0] });
          pass.setBindGroup(0, this.bg["part" + this.psrc], [off]);
          pass.setPipeline(this.pl.pupdate);
          pass.dispatchWorkgroups(this.maxParticles / 256);
        } else {
          const off = ring.alloc({ ...base, seed: rnd(), p2: [this.psrc, pdst, 0, 0] });
          pass.setBindGroup(0, this.bg["part" + pdst], [off]);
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
    pendingStaging = null;
    pdstForRead = 0;
    /** Call after queue.submit(). */
    afterSubmit() {
      const st = this.pendingStaging;
      this.pendingStaging = null;
      if (!st) return;
      const idx = this.psrc;
      this.pdstForRead = idx;
      st.buf.mapAsync(GPUMapMode.READ).then(() => {
        const a = new Uint32Array(st.buf.getMappedRange().slice(0));
        st.buf.unmap();
        st.busy = false;
        this.lastStats = a.subarray(ST_BASE, ST_BASE + 64);
        this.particleCount = Math.min(a[this.pdstForRead], this.maxParticles);
        this.statsSerial++;
      }).catch(() => {
        st.busy = false;
      });
    }
    /** Read back the whole cell grid (for save files / tests). */
    async readCells() {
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
  };

  // src/shaders/shade.wgsl
  var shade_default = "// Converts the cell grid into material textures: albedo (+coverage), emission (+light opacity)\n// and misc (heat haze, kind). Emission feeds the radiance-cascade GI.\n// U.p0 = (viewMode, skyFlash, 0, 0)\n\n@group(0) @binding(0) var<uniform> U: Sim;\n@group(0) @binding(1) var<storage, read> cells: array<vec2u>;\n@group(0) @binding(2) var<storage, read> P: array<Props, 64>;\n@group(0) @binding(3) var<storage, read> elec: array<u32>;\n@group(0) @binding(4) var<storage, read_write> flash: array<f32>;\n@group(0) @binding(5) var<storage, read> pbuf: array<u32>;\n@group(0) @binding(6) var albedoOut: texture_storage_2d<rgba16float, write>;\n@group(0) @binding(7) var emisOut: texture_storage_2d<rgba16float, write>;\n@group(0) @binding(8) var miscOut: texture_storage_2d<rgba8unorm, write>;\n\nfn vhash(p: vec2f) -> f32 {\n  let h = pcg(u32(i32(floor(p.x)) + 32768) * 1973u + u32(i32(floor(p.y)) + 32768) * 9277u);\n  return f32(h & 0xffffu) / 65535.0;\n}\nfn vnoise(p: vec2f) -> f32 {\n  let i = floor(p);\n  let f = fract(p);\n  let u = f * f * (3.0 - 2.0 * f);\n  return mix(mix(vhash(i), vhash(i + vec2f(1.0, 0.0)), u.x), mix(vhash(i + vec2f(0.0, 1.0)), vhash(i + vec2f(1.0, 1.0)), u.x), u.y);\n}\n\nfn blackbody(T: f32) -> vec3f {\n  let t = T - 480.0;\n  if (t <= 0.0) { return vec3f(0.0); }\n  let r = min(t / 350.0, 1.0);\n  let g = pow(clamp((t - 250.0) / 900.0, 0.0, 1.0), 1.4);\n  let b = pow(clamp((t - 900.0) / 1500.0, 0.0, 1.0), 1.6);\n  let inten = min(pow(t / 600.0, 1.6) * 0.7, 14.0);\n  return vec3f(r, g * 0.85, b * 0.8) * inten;\n}\n\nfn fireCol(t: f32) -> vec3f {\n  let c = mix(vec3f(0.85, 0.08, 0.01), vec3f(1.0, 0.42, 0.06), smoothstep(0.08, 0.45, t));\n  let c2 = mix(c, vec3f(1.0, 0.85, 0.45), smoothstep(0.55, 1.0, t));\n  return c2 * (0.35 + 3.2 * t * t);\n}\n\nfn thermal(T: f32) -> vec3f {\n  let t = clamp((T + 50.0) / 1650.0, 0.0, 1.0);\n  let c0 = vec3f(0.02, 0.02, 0.12);\n  let c1 = vec3f(0.2, 0.05, 0.6);\n  let c2 = vec3f(0.85, 0.1, 0.45);\n  let c3 = vec3f(1.0, 0.55, 0.05);\n  let c4 = vec3f(1.0, 1.0, 0.8);\n  if (T < 0.0) { return mix(vec3f(0.3, 0.9, 1.0), c0, clamp((T + 200.0) / 200.0, 0.0, 1.0)); }\n  if (t < 0.25) { return mix(c0, c1, t * 4.0); }\n  if (t < 0.5) { return mix(c1, c2, (t - 0.25) * 4.0); }\n  if (t < 0.75) { return mix(c2, c3, (t - 0.5) * 4.0); }\n  return mix(c3, c4, (t - 0.75) * 4.0);\n}\n\n@compute @workgroup_size(16, 16)\nfn main(@builtin(global_invocation_id) gid: vec3u) {\n  if (gid.x >= U.W || gid.y >= U.H) { return; }\n  let idx = gid.y * U.W + gid.x;\n  let c = cells[idx];\n  var e = c_elem(c.x);\n  var seed = c_seed(c.x);\n  var life = c_life(c.x);\n  var fl = c_flags(c.x);\n  var T = bitcast<f32>(c.y);\n  let es = elec[idx];\n  let fx = f32(gid.x);\n  let fy = f32(gid.y);\n  let t = U.time;\n  var flv = flash[idx];\n  if (flv > 0.001) { flash[idx] = flv * 0.8; } else if (flv != 0.0) { flash[idx] = 0.0; }\n\n  var bright = 1.0;\n  var isParticle = false;\n  if (e == E_EMPTY) {\n    let pb = pbuf[idx];\n    if (pb != 0u) {\n      e = pb & 0xffu;\n      bright = f32((pb >> 8u) & 0xffu) / 255.0;\n      T = f32(pb >> 16u) - 300.0;\n      seed = (gid.x * 31u + gid.y * 17u) & 0xffu;\n      life = 60u;\n      fl = 0u;\n      isParticle = true;\n    }\n  }\n\n  var alb = vec3f(0.0);\n  var vis = 0.0;\n  var em = vec3f(0.0);\n  var op = 0.0;\n  var haze = 0.0;\n  var kindc = 0.0;\n  if (e != E_EMPTY) {\n    let p = P[e];\n    let n = f32(seed) / 255.0;\n    alb = mix(p.colA.rgb, p.colB.rgb, n);\n    vis = p.colA.w;\n    op = p.colB.w;\n    em = p.emit.rgb;\n    kindc = f32(p.kind) / 4.0;\n    let rm = bitcast<u32>(p.emit.w);\n    if (rm == RM_FIRE) {\n      let lt = clamp(f32(life) / 70.0, 0.0, 1.0);\n      let flick = 0.75 + 0.5 * vnoise(vec2f(fx * 0.3, fy * 0.3 + t * 6.0));\n      em = fireCol(lt) * 3.6 * flick;\n      alb = em * 0.05;\n      vis = 0.5 + 0.5 * lt;\n    } else if (rm == RM_LAVA) {\n      let nn = vnoise(vec2f(fx * 0.11 + t * 0.35, fy * 0.11 - t * 0.2)) * 0.6 + vnoise(vec2f(fx * 0.37, fy * 0.37 + t * 0.8)) * 0.4;\n      let heat = clamp((T - 800.0) / 700.0, 0.15, 1.3);\n      em = p.emit.rgb * (0.35 + 1.1 * nn * nn) * heat + blackbody(T) * 0.25;\n      alb = mix(vec3f(0.08, 0.02, 0.01), alb, nn);\n    } else if (rm == RM_WATER) {\n      let sh = 0.9 + 0.12 * sin(t * 1.7 + fx * 0.21 + fy * 0.13 + n * 6.0);\n      alb *= sh;\n      if (gid.y > 0u) {\n        let above = c_elem(cells[idx - U.W].x);\n        if (P[above].kind == K_EMPTY || P[above].kind == K_GAS) { alb = mix(alb, vec3f(0.55, 0.75, 0.95), 0.45); vis = min(vis + 0.15, 1.0); }\n      }\n    } else if (rm == RM_NEON) {\n      if (es >= 1u) { em = vec3f(1.0, 0.12, 0.48) * (7.0 - f32(es) * 0.5) * (0.92 + 0.08 * sin(t * 120.0)); }\n      else { em = vec3f(0.25, 0.02, 0.1) * 0.15; }\n      alb = mix(alb, vec3f(1.0, 0.6, 0.85), select(0.0, 0.6, es > 0u));\n    } else if (rm == RM_EMBER) {\n      let flick = 0.6 + 0.6 * vnoise(vec2f(fx * 0.7 + t * 3.0, fy * 0.7));\n      em = p.emit.rgb * flick * (f32(life) / 60.0 + 0.3);\n    } else if (rm == RM_GLASS) {\n      let hl = smoothstep(0.92, 1.0, fract((fx + fy) * 0.045));\n      alb += vec3f(hl * 0.4);\n      vis += hl * 0.4;\n    } else if (rm == RM_METAL) {\n      let sheen = 0.82 + 0.3 * smoothstep(0.3, 0.9, sin((fx - fy) * 0.08 + n));\n      alb *= sheen;\n    } else if (rm == RM_PLANT) {\n      alb *= 0.8 + 0.35 * vnoise(vec2f(fx * 0.5, fy * 0.5));\n    } else if (rm == RM_ACID) {\n      em *= 0.6 + 0.5 * sin(t * 2.5 + n * 6.28 + fx * 0.1);\n    } else if (rm == RM_MOLTEN) {\n      em = p.emit.rgb * 0.4 + blackbody(T) * 0.6;\n    } else if (rm == RM_BATTERY) {\n      let stripe = select(0.0, 1.0, (gid.y % 6u) < 2u);\n      alb = mix(alb, vec3f(0.85, 0.65, 0.1), stripe * 0.6);\n      em = p.emit.rgb * (0.5 + select(0.0, 5.0, es == 1u));\n    } else if (rm == RM_TORCH) {\n      em = p.emit.rgb * (0.75 + 0.5 * vnoise(vec2f(fx * 0.3, t * 8.0)));\n    } else if (rm == RM_CLONE || rm == RM_VOID) {\n      em *= 0.6 + 0.6 * sin(t * 3.0 + (fx + fy) * 0.2);\n    } else if (rm == RM_CLOUD) {\n      let nn = vnoise(vec2f(fx * 0.06 + t * 0.05, fy * 0.08));\n      alb *= 0.7 + 0.5 * nn;\n      vis *= 0.6 + 0.5 * nn;\n    } else if (rm == RM_SMOKE) {\n      vis *= clamp(f32(life) / 120.0, 0.2, 1.0);\n    } else if (rm == RM_STEAM) {\n      vis *= 0.6 + 0.4 * vnoise(vec2f(fx * 0.2, fy * 0.2 - t));\n    } else if (rm == RM_ICE) {\n      alb += vec3f(smoothstep(0.85, 1.0, n) * 0.3);\n    }\n    if ((fl & FL_BURNING) != 0u) {\n      let flick = vnoise(vec2f(fx * 0.5, fy * 0.5 - t * 7.0));\n      em += fireCol(0.35 + 0.5 * flick) * 1.6;\n      alb *= 0.5;\n    }\n    if (p.kind != K_GAS && T > 480.0 && rm != RM_LAVA && rm != RM_MOLTEN) { em += blackbody(T); }\n    if (es == 1u && rm != RM_NEON) {\n      if (p.kind == K_LIQUID) { em += vec3f(0.35, 0.85, 1.6) * 3.5; } else { em += vec3f(0.55, 0.75, 1.6) * 5.0; }\n    } else if (es >= 2u && rm != RM_NEON) {\n      em += vec3f(0.25, 0.45, 1.2) * (1.2 / f32(es));\n    }\n    if (isParticle) {\n      alb *= bright;\n      em *= bright;\n      vis = max(vis, 0.85) * bright;\n      if (e == E_FIRE) { em = fireCol(1.0) * 2.5 * bright; vis = bright; }\n      op = op * bright;\n    }\n  }\n  if (P[e].kind == K_EMPTY || P[e].kind == K_GAS) {\n    haze = clamp((T - 160.0) / 900.0, 0.0, 1.0);\n  }\n  if (flv > 0.01) {\n    em += vec3f(0.72, 0.72, 1.0) * flv * 3.0;\n  }\n  if (U.p0.x == 1.0) {\n    alb = vec3f(0.0);\n    em = thermal(T) * select(1.0, 0.25, e == E_EMPTY);\n    vis = 1.0;\n  }\n  textureStore(albedoOut, vec2i(gid.xy), vec4f(alb, vis));\n  textureStore(emisOut, vec2i(gid.xy), vec4f(em, op));\n  textureStore(miscOut, vec2i(gid.xy), vec4f(haze, kindc, select(0.0, 1.0, es > 0u), 0.0));\n}\n";

  // src/shaders/rc.wgsl
  var rc_default = "// 2D Radiance Cascades global illumination (after A. Sannikov).\n// Cascade c: probes every 2^c light texels, 4^(c+1) directions, interval [L0(4^c-1)/3, L0(4^(c+1)-1)/3].\n// Stored direction-first: the texture is a grid of 2^(c+1) x 2^(c+1) tiles, one per direction,\n// each tile holding every probe for that direction. Upper cascades are merged with hardware\n// bilinear filtering inside the matching direction tiles. Volumetric: emission + opacity.\n\nstruct RCU {\n  v0: vec4f,   // world W, H, light W, H\n  v1: vec4f,   // probes W, H (this cascade), probes W, H (upper)\n  v2: vec4f,   // upper texture W, H, lightDiv, cascade index\n  v3: vec4f,   // cascade count, L0, max lod, ground factor\n  sky: vec4f,  // rgb zenith radiance, w = horizon fraction\n  v5: vec4f,   // sky flash, sun/moon dir x, y, lobe sharpness\n  sun: vec4f,  // sun/moon radiance rgb, 0\n}\n\n@group(0) @binding(0) var<uniform> R: RCU;\n@group(0) @binding(1) var scene: texture_2d<f32>;\n@group(0) @binding(2) var samp: sampler;\n@group(0) @binding(3) var upper: texture_2d<f32>;\n@group(0) @binding(4) var outTex: texture_storage_2d<rgba16float, write>;\n\nconst TAU: f32 = 6.28318530718;\n\nfn sky(dir: vec2f) -> vec3f {\n  let up = clamp(-dir.y, 0.0, 1.0);\n  let s = R.sky.rgb * (R.sky.w + (1.0 - R.sky.w) * sqrt(up));\n  let fl = R.v5.x;\n  let sd = normalize(R.v5.yz);\n  let lobe = pow(max(dot(dir, sd), 0.0), R.v5.w);\n  return s + R.sun.rgb * lobe + vec3f(0.6, 0.65, 1.0) * fl * (0.3 + up);\n}\n\n@compute @workgroup_size(8, 8)\nfn cascade(@builtin(global_invocation_id) gid: vec3u) {\n  let c = u32(R.v2.w);\n  let tiles = 1u << (c + 1u);\n  let PW = u32(R.v1.x);\n  let PH = u32(R.v1.y);\n  if (gid.x >= tiles * PW || gid.y >= tiles * PH) { return; }\n  let tile = vec2u(gid.x / PW, gid.y / PH);\n  let probe = vec2u(gid.x % PW, gid.y % PH);\n  let d = tile.y * tiles + tile.x;\n  let nd = tiles * tiles;\n  let ang = (f32(d) + 0.5) * TAU / f32(nd);\n  let dir = vec2f(cos(ang), sin(ang));\n  let spacing = f32(1u << c);\n  let ld = R.v2.z;\n  let world = R.v0.xy;\n  let origin = (vec2f(probe) + 0.5) * spacing * ld;\n  let L0 = R.v3.y;\n  var a = L0 * (pow(4.0, f32(c)) - 1.0) / 3.0 * ld;\n  let b = L0 * (pow(4.0, f32(c) + 1.0) - 1.0) / 3.0 * ld;\n  if (c == 0u) { a = 0.55 * ld; }\n  let stepLen = max(spacing * ld * select(0.85, 1.1, c >= 3u), 0.75);\n  let steps = clamp(u32(ceil((b - a) / stepLen)), 1u, 24u);\n  let sl = (b - a) / f32(steps);\n  let lod = clamp(log2(max(sl, 1.0)), 0.0, R.v3.z);\n  var rad = vec3f(0.0);\n  var T = 1.0;\n  for (var s = 0u; s < steps; s++) {\n    let tt = a + (f32(s) + 0.5) * sl;\n    let pw = origin + dir * tt;\n    if (pw.y < 0.0 || pw.x < 0.0 || pw.x >= world.x) {\n      rad += T * sky(dir);\n      T = 0.0;\n      break;\n    }\n    if (pw.y >= world.y) { T = 0.0; break; }\n    let smp = textureSampleLevel(scene, samp, pw / world, lod);\n    let o = clamp(smp.a, 0.0, 0.999);\n    let tr = pow(1.0 - o, sl);\n    let w = select(sl, (1.0 - tr) / o, o > 0.0005);\n    rad += T * smp.rgb * w;\n    T *= tr;\n    if (T < 0.004) { T = 0.0; break; }\n  }\n  if (T > 0.0) {\n    if (c + 1u < u32(R.v3.x)) {\n      let tilesU = tiles * 2u;\n      let PWu = R.v1.z;\n      let PHu = R.v1.w;\n      let pos = clamp((vec2f(probe) + 0.5) * 0.5, vec2f(0.5), vec2f(PWu, PHu) - 0.5);\n      var acc = vec3f(0.0);\n      for (var k = 0u; k < 4u; k++) {\n        let du = d * 4u + k;\n        let tu = vec2f(f32(du % tilesU), f32(du / tilesU));\n        let uv = (tu * vec2f(PWu, PHu) + pos) / R.v2.xy;\n        acc += textureSampleLevel(upper, samp, uv, 0.0).rgb;\n      }\n      rad += T * acc * 0.25;\n    } else {\n      rad += T * sky(dir);\n    }\n  }\n  textureStore(outTex, vec2i(gid.xy), vec4f(rad, 1.0));\n}\n\n// Average the 4 directions of cascade 0 into per-texel irradiance.\n@compute @workgroup_size(8, 8)\nfn resolve(@builtin(global_invocation_id) gid: vec3u) {\n  let LW = u32(R.v0.z);\n  let LH = u32(R.v0.w);\n  if (gid.x >= LW || gid.y >= LH) { return; }\n  let p = vec2i(gid.xy);\n  let o = vec2i(i32(LW), i32(LH));\n  let s = textureLoad(upper, p, 0).rgb + textureLoad(upper, p + vec2i(o.x, 0), 0).rgb +\n          textureLoad(upper, p + vec2i(0, o.y), 0).rgb + textureLoad(upper, p + o, 0).rgb;\n  // emissive cells light their own neighbourhood (bleeds into adjacent solids via the mip chain)\n  let em = textureSampleLevel(scene, samp, (vec2f(p) + 0.5) / vec2f(f32(LW), f32(LH)), 0.0).rgb;\n  textureStore(outTex, p, vec4f(s * 0.25 + em * 0.6, 1.0));\n}\n\n";

  // src/shaders/mip.wgsl
  var mip_default = "// Mip generation for the scene texture (box filter).\n@group(0) @binding(0) var mipSrc: texture_2d<f32>;\n@group(0) @binding(1) var mipDst: texture_storage_2d<rgba16float, write>;\n\n@compute @workgroup_size(8, 8)\nfn mip(@builtin(global_invocation_id) gid: vec3u) {\n  let dd = textureDimensions(mipDst);\n  if (gid.x >= dd.x || gid.y >= dd.y) { return; }\n  let sd = vec2i(textureDimensions(mipSrc)) - 1;\n  let b = vec2i(gid.xy) * 2;\n  let s = textureLoad(mipSrc, min(b, sd), 0) + textureLoad(mipSrc, min(b + vec2i(1, 0), sd), 0) +\n          textureLoad(mipSrc, min(b + vec2i(0, 1), sd), 0) + textureLoad(mipSrc, min(b + vec2i(1, 1), sd), 0);\n  textureStore(mipDst, vec2i(gid.xy), s * 0.25);\n}\n";

  // src/shaders/composite.wgsl
  var composite_default = "// Composites materials, GI and the backdrop into an HDR image at screen resolution.\n\nstruct CU {\n  v0: vec4f,   // camera origin x, y (world px), zoom (screen px per cell), time\n  v1: vec4f,   // world W, H, view mode, exposure\n  v2: vec4f,   // screen W, H, backdrop mode, sky flash\n  skyTop: vec4f,   // rgb, ambient light\n  skyHor: vec4f,   // rgb, star amount\n  sun: vec4f,      // dir x, y, enabled\n  sunCol: vec4f,\n}\n\n@group(0) @binding(0) var<uniform> C: CU;\n@group(0) @binding(1) var albedo: texture_2d<f32>;\n@group(0) @binding(2) var emis: texture_2d<f32>;\n@group(0) @binding(3) var irr: texture_2d<f32>;\n@group(0) @binding(4) var misc: texture_2d<f32>;\n@group(0) @binding(5) var samp: sampler;\n\nstruct VO { @builtin(position) pos: vec4f, @location(0) uv: vec2f }\n\n@vertex\nfn vs(@builtin(vertex_index) i: u32) -> VO {\n  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));\n  var o: VO;\n  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);\n  o.uv = vec2f(p.x, 1.0 - p.y);\n  return o;\n}\n\nfn h21(p: vec2f) -> f32 {\n  var q = fract(p * vec2f(123.34, 456.21));\n  q += dot(q, q + 45.32);\n  return fract(q.x * q.y);\n}\n\nfn vn(p: vec2f) -> f32 {\n  let i = floor(p);\n  let f = fract(p);\n  let u = f * f * (3.0 - 2.0 * f);\n  return mix(mix(h21(i), h21(i + vec2f(1.0, 0.0)), u.x), mix(h21(i + vec2f(0.0, 1.0)), h21(i + vec2f(1.0, 1.0)), u.x), u.y);\n}\n\nfn backdrop(wp: vec2f, light: vec3f, in_px: vec2f) -> vec3f {\n  let world = C.v1.xy;\n  let mode = C.v2.z;\n  let t = C.v0.w;\n  if (mode < 0.5) {\n    // night sky\n    let h = clamp(wp.y / world.y, 0.0, 1.0);\n    var col = mix(C.skyTop.rgb, C.skyHor.rgb, pow(h, 1.4));\n    let sp = in_px / 2.0;\n    let cell = floor(sp);\n    let r = h21(cell);\n    if (r > 0.9965) {\n      let f = fract(sp) - 0.5;\n      let tw = 0.55 + 0.45 * sin(t * (1.0 + r * 3.0) + r * 50.0);\n      let core = exp(-dot(f, f) * 18.0);\n      col += vec3f(0.85, 0.9, 1.0) * C.skyHor.w * tw * (1.0 - h * 0.7) * core * (r - 0.9965) * 500.0;\n    }\n    col += vec3f(0.6, 0.65, 1.0) * C.v2.w * 0.25 * (1.0 - h);\n    if (C.sun.z > 0.5) {\n      // disc placed along the light direction from the view centre, in screen space\n      let nd = normalize(C.sun.xy);\n      let sc = C.v2.xy * vec2f(0.5 + nd.x * 0.38, 0.5 + nd.y * 0.46);\n      let d = length(in_px - sc) / (C.v2.y * 0.028);\n      let disc = smoothstep(1.0, 0.92, d);\n      let halo = exp(-d * 0.55) * 0.12 + exp(-d * 0.12) * 0.03;\n      col += C.sunCol.rgb * (disc * 0.9 + halo);\n    }\n    return col + light * 0.05;\n  } else if (mode < 1.5) {\n    // cave rock wall, lit by the scene\n    let n = vn(wp * 0.07) * 0.55 + vn(wp * 0.21) * 0.3 + vn(wp * 0.9) * 0.15;\n    let rock = mix(vec3f(0.09, 0.08, 0.075), vec3f(0.3, 0.25, 0.21), n);\n    return rock * light * 0.6 + vec3f(0.003, 0.003, 0.005);\n  } else {\n    // laboratory tiles\n    let g = fract(wp / 24.0);\n    let line = max(smoothstep(0.96, 1.0, g.x), smoothstep(0.96, 1.0, g.y));\n    let n = vn(wp * 0.3) * 0.08;\n    let tile = mix(vec3f(0.11, 0.12, 0.13) + n, vec3f(0.05, 0.05, 0.06), line);\n    return tile * light * 0.6 + vec3f(0.004, 0.004, 0.006);\n  }\n}\n\n@fragment\nfn fs(in: VO) -> @location(0) vec4f {\n  let world = C.v1.xy;\n  let wp = C.v0.xy + in.pos.xy / C.v0.z;\n  let t = C.v0.w;\n  if (wp.x < 0.0 || wp.y < 0.0 || wp.x >= world.x || wp.y >= world.y) {\n    return vec4f(0.0, 0.0, 0.0, 1.0);\n  }\n  var wq = wp;\n  let hc = vec2i(clamp(floor(wp + vec2f(0.0, 2.0)), vec2f(0.0), world - 1.0));\n  let haze = textureLoad(misc, hc, 0).r;\n  if (haze > 0.01) {\n    wq += vec2f(sin(wp.y * 0.45 + t * 9.0) + 0.5 * sin(wp.y * 1.3 - t * 13.0), cos(wp.x * 0.37 + t * 7.0)) * haze * 1.1;\n    wq = clamp(wq, vec2f(0.0), world - 0.01);\n  }\n  let cell = vec2i(floor(wq));\n  let a = textureLoad(albedo, cell, 0);\n  let e = textureLoad(emis, cell, 0).rgb;\n  if (C.v1.z == 1.0) {\n    return vec4f(e * C.v1.w, 1.0);\n  }\n  let uv = wq / world;\n  var li = textureSampleLevel(irr, samp, uv, 0.0).rgb;\n  let opq = textureLoad(emis, cell, 0).a;\n  if (opq > 0.3) {\n    // Solids only receive light on their skin; scatter nearby open-air light into them with a soft\n    // depth falloff using the irradiance mip pyramid.\n    let l1 = textureSampleLevel(irr, samp, uv, 1.0).rgb * 1.5;\n    let l2 = textureSampleLevel(irr, samp, uv, 2.0).rgb * 1.3;\n    let l3 = textureSampleLevel(irr, samp, uv, 3.0).rgb * 1.1;\n    let l4 = textureSampleLevel(irr, samp, uv, 4.0).rgb * 0.95;\n    let l5 = textureSampleLevel(irr, samp, uv, 5.0).rgb * 0.8;\n    let l6 = textureSampleLevel(irr, samp, uv, 6.0).rgb * 0.62;\n    let l7 = textureSampleLevel(irr, samp, uv, 7.0).rgb * 0.45;\n    let l5b = max(l5, max(l6, l7));\n    li = max(li, max(max(l1, l2), max(max(l3, l4), l5b)));\n  }\n  li += vec3f(C.skyTop.w);\n  if (C.v1.z == 2.0) { return vec4f(li, 1.0); }\n  if (C.v1.z == 3.0) { return vec4f(textureSampleLevel(irr, samp, uv, 3.0).rgb, 1.0); }\n  if (C.v1.z == 4.0) { return vec4f(a.rgb, 1.0); }\n  if (C.v1.z == 5.0) { return vec4f(vec3f(opq), 1.0); }\n  let bg = backdrop(wq, li, in.pos.xy);\n  // slight per-cell bevel so piles read as grains\n  let col = mix(bg, a.rgb * li, clamp(a.a, 0.0, 1.0)) + e;\n  return vec4f(col * C.v1.w, 1.0);\n}\n";

  // src/shaders/post.wgsl
  var post_default = "// Bloom (dual-filter downsample / tent upsample) and the final tonemap.\n\nstruct BU { v0: vec4f }   // src texel size x, y, upsample radius, karis (1 on first pass)\nstruct FU { v0: vec4f, v1: vec4f }   // bloom strength, exposure, time, grain | vignette, saturation, 0, 0\n\n@group(0) @binding(0) var src: texture_2d<f32>;\n@group(0) @binding(1) var samp: sampler;\n@group(0) @binding(2) var<uniform> B: BU;\n\nstruct VO { @builtin(position) pos: vec4f, @location(0) uv: vec2f }\n\n@vertex\nfn vs(@builtin(vertex_index) i: u32) -> VO {\n  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));\n  var o: VO;\n  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);\n  o.uv = vec2f(p.x, 1.0 - p.y);\n  return o;\n}\n\nfn s(uv: vec2f) -> vec3f { return textureSampleLevel(src, samp, uv, 0.0).rgb; }\nfn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }\nfn karis(c: vec3f) -> f32 { return 1.0 / (1.0 + luma(c)); }\n\n@fragment\nfn down(in: VO) -> @location(0) vec4f {\n  let t = B.v0.xy;\n  let uv = in.uv;\n  let a = s(uv + t * vec2f(-2.0, -2.0)); let b = s(uv + t * vec2f(0.0, -2.0)); let c = s(uv + t * vec2f(2.0, -2.0));\n  let d = s(uv + t * vec2f(-2.0, 0.0));  let e = s(uv);                        let f = s(uv + t * vec2f(2.0, 0.0));\n  let g = s(uv + t * vec2f(-2.0, 2.0));  let h = s(uv + t * vec2f(0.0, 2.0));  let i = s(uv + t * vec2f(2.0, 2.0));\n  let j = s(uv + t * vec2f(-1.0, -1.0)); let k = s(uv + t * vec2f(1.0, -1.0));\n  let l = s(uv + t * vec2f(-1.0, 1.0));  let m = s(uv + t * vec2f(1.0, 1.0));\n  var o: vec3f;\n  if (B.v0.w > 0.5) {\n    let g0 = (a + b + d + e) * 0.25; let g1 = (b + c + e + f) * 0.25;\n    let g2 = (d + e + g + h) * 0.25; let g3 = (e + f + h + i) * 0.25;\n    let g4 = (j + k + l + m) * 0.25;\n    let w0 = karis(g0); let w1 = karis(g1); let w2 = karis(g2); let w3 = karis(g3); let w4 = karis(g4);\n    o = (g0 * w0 * 0.125 + g1 * w1 * 0.125 + g2 * w2 * 0.125 + g3 * w3 * 0.125 + g4 * w4 * 0.5) /\n        (w0 * 0.125 + w1 * 0.125 + w2 * 0.125 + w3 * 0.125 + w4 * 0.5);\n  } else {\n    o = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;\n  }\n  return vec4f(max(o, vec3f(0.0)), 1.0);\n}\n\n@fragment\nfn up(in: VO) -> @location(0) vec4f {\n  let t = B.v0.xy * B.v0.z;\n  let uv = in.uv;\n  var o = s(uv) * 4.0;\n  o += (s(uv + vec2f(-t.x, 0.0)) + s(uv + vec2f(t.x, 0.0)) + s(uv + vec2f(0.0, -t.y)) + s(uv + vec2f(0.0, t.y))) * 2.0;\n  o += s(uv + vec2f(-t.x, -t.y)) + s(uv + vec2f(t.x, -t.y)) + s(uv + vec2f(-t.x, t.y)) + s(uv + vec2f(t.x, t.y));\n  return vec4f(o / 16.0, 1.0);\n}\n\n@group(0) @binding(3) var bloomTex: texture_2d<f32>;\n@group(0) @binding(4) var<uniform> F: FU;\n\nfn aces(x: vec3f) -> vec3f {\n  let m1 = mat3x3f(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);\n  let m2 = mat3x3f(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);\n  let v = m1 * x;\n  let a = v * (v + 0.0245786) - 0.000090537;\n  let b = v * (0.983729 * v + 0.4329510) + 0.238081;\n  return clamp(m2 * (a / b), vec3f(0.0), vec3f(1.0));\n}\n\nfn toSrgb(c: vec3f) -> vec3f {\n  return select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308));\n}\n\n@fragment\nfn finalFs(in: VO) -> @location(0) vec4f {\n  let hdr = textureSampleLevel(src, samp, in.uv, 0.0).rgb;\n  let bl = textureSampleLevel(bloomTex, samp, in.uv, 0.0).rgb;\n  var c = mix(hdr, bl, F.v0.x) * F.v0.y;\n  c = aces(c);\n  let l = luma(c);\n  c = mix(vec3f(l), c, F.v1.y);\n  let q = in.uv - 0.5;\n  c *= 1.0 - F.v1.x * dot(q, q) * 1.6;\n  var outc = toSrgb(max(c, vec3f(0.0)));\n  let n = fract(sin(dot(in.pos.xy + F.v0.z * 61.7, vec2f(12.9898, 78.233))) * 43758.5453);\n  outc += (n - 0.5) * F.v0.w;\n  return vec4f(outc, 1.0);\n}\n";

  // src/render.ts
  var LOOKS = {
    night: { sun: { dir: [-0.42, -0.9], color: [1.6, 1.8, 2.4], sharp: 60 }, backdrop: 0, skyTop: [2e-3, 3e-3, 0.012], skyHor: [0.014, 0.016, 0.04], skyLight: [0.36, 0.45, 0.85], horizon: 0.3, ambient: 0.01, stars: 1, exposure: 1.1, bloom: 0.06, saturation: 1.08, vignette: 0.55 },
    storm: { backdrop: 0, skyTop: [4e-3, 5e-3, 0.012], skyHor: [0.02, 0.022, 0.035], skyLight: [0.42, 0.5, 0.8], horizon: 0.4, ambient: 0.012, stars: 0.15, exposure: 1.1, bloom: 0.07, saturation: 1, vignette: 0.6 },
    dusk: { sun: { dir: [0.93, -0.36], color: [2.6, 1.1, 0.45], sharp: 40 }, backdrop: 0, skyTop: [0.01, 0.012, 0.04], skyHor: [0.12, 0.045, 0.05], skyLight: [0.16, 0.1, 0.12], horizon: 0.3, ambient: 0.01, stars: 0.4, exposure: 1, bloom: 0.05, saturation: 1.05, vignette: 0.5 },
    day: { sun: { dir: [-0.5, -0.86], color: [6, 5.4, 4.6], sharp: 50 }, backdrop: 0, skyTop: [0.18, 0.32, 0.6], skyHor: [0.55, 0.62, 0.72], skyLight: [2.2, 2.3, 2.6], horizon: 0.35, ambient: 0.04, stars: 0, exposure: 0.85, bloom: 0.03, saturation: 1, vignette: 0.35 },
    cave: { backdrop: 1, skyTop: [0, 0, 0], skyHor: [0, 0, 0], skyLight: [0, 0, 0], horizon: 0, ambient: 4e-3, stars: 0, exposure: 1.35, bloom: 0.07, saturation: 1.1, vignette: 0.6 },
    lab: { backdrop: 2, skyTop: [0, 0, 0], skyHor: [0, 0, 0], skyLight: [0.16, 0.16, 0.19], horizon: 0.9, ambient: 0.012, stars: 0, exposure: 1, bloom: 0.05, saturation: 1.05, vignette: 0.45 }
  };
  var HDR = "rgba16float";
  var IRR_MIPS = 8;
  var Renderer = class {
    constructor(device, sim, ring, format) {
      this.device = device;
      this.sim = sim;
      this.ring = ring;
      const W = sim.W, H = sim.H;
      this.lightDiv = W * H > 3e6 ? 3 : W * H > 13e5 ? 2 : 1;
      this.LW = Math.ceil(W / this.lightDiv);
      this.LH = Math.ceil(H / this.lightDiv);
      const L0 = 1.5;
      const diag = Math.hypot(this.LW, this.LH);
      this.cascades = Math.max(3, Math.ceil(Math.log(3 * diag / L0 + 1) / Math.log(4)));
      this.mipLevels = Math.min(Math.floor(Math.log2(Math.max(W, H))) + 1, this.cascades + 2);
      const usage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
      this.albedo = device.createTexture({ size: [W, H], format: HDR, usage, label: "albedo" });
      this.emis = device.createTexture({ size: [W, H], format: HDR, usage, mipLevelCount: this.mipLevels, label: "emis" });
      this.misc = device.createTexture({ size: [W, H], format: "rgba8unorm", usage, label: "misc" });
      let cw = 0, ch = 0;
      for (let c = 0; c < this.cascades; c++) {
        const PW = Math.ceil(this.LW / 2 ** c), PH = Math.ceil(this.LH / 2 ** c), tiles = 2 ** (c + 1);
        this.rcDims.push({ PW, PH, tiles });
        cw = Math.max(cw, PW * tiles);
        ch = Math.max(ch, PH * tiles);
      }
      this.casc = [0, 1].map((i) => device.createTexture({ size: [cw, ch], format: HDR, usage, label: "cascade" + i }));
      this.irr = device.createTexture({ size: [this.LW, this.LH], format: HDR, usage, mipLevelCount: IRR_MIPS, label: "irradiance" });
      this.sampler = device.createSampler({ magFilter: "linear", minFilter: "linear", mipmapFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
      const pre = prelude();
      const shadeL = makeLayout(device, ["ud", "r", "r", "r", "s", "r", `st:${HDR}`, `st:${HDR}`, "st:rgba8unorm"]);
      this.shadePL = compute(device, shader(device, "shade", pre + shade_default), "main", shadeL);
      const B = (b) => ({ buffer: b });
      this.shadeBG = bind(device, shadeL, [
        { buffer: ring.buffer, size: SIM_UNIFORM_SIZE },
        B(sim.cells),
        B(sim.props),
        B(sim.elec[0]),
        B(sim.flash),
        B(sim.pbuf),
        this.albedo.createView(),
        this.emis.createView({ baseMipLevel: 0, mipLevelCount: 1 }),
        this.misc.createView()
      ]);
      const mipL = makeLayout(device, ["t", `st:${HDR}`]);
      this.mipPL = compute(device, shader(device, "mip", mip_default), "mip", mipL);
      for (let l = 0; l < this.mipLevels; l++) this.mipViews.push(this.emis.createView({ baseMipLevel: l, mipLevelCount: 1 }));
      for (let l = 1; l < this.mipLevels; l++) this.mipBG.push(bind(device, mipL, [this.mipViews[l - 1], this.mipViews[l]]));
      const rcL = makeLayout(device, ["u", "t", "samp", "t", `st:${HDR}`]);
      const rcM = shader(device, "rc", rc_default);
      this.rcPL = compute(device, rcM, "cascade", rcL);
      this.resolvePL = compute(device, rcM, "resolve", rcL);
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
      const F = GPUShaderStage.FRAGMENT;
      this.compL = makeLayout(device, ["u", "t", "t", "t", "t", "samp"], F);
      const compM = shader(device, "composite", composite_default);
      this.compPL = device.createRenderPipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [this.compL] }),
        vertex: { module: compM, entryPoint: "vs" },
        fragment: { module: compM, entryPoint: "fs", targets: [{ format: HDR }] },
        primitive: { topology: "triangle-list" }
      });
      this.compU = device.createBuffer({ size: 112, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const postM = shader(device, "post", post_default);
      this.bloomL = makeLayout(device, ["t", "samp", "u"], F);
      this.finalL = makeLayout(device, ["t", "samp", null, "t", "u"], F);
      const rp = (layout, entry, format2, additive = false) => device.createRenderPipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: { module: postM, entryPoint: "vs" },
        fragment: {
          module: postM,
          entryPoint: entry,
          targets: [{ format: format2, blend: additive ? { color: { srcFactor: "one", dstFactor: "one", operation: "add" }, alpha: { srcFactor: "one", dstFactor: "one", operation: "add" } } : void 0 }]
        },
        primitive: { topology: "triangle-list" }
      });
      this.downPL = rp(this.bloomL, "down", HDR);
      this.upPL = rp(this.bloomL, "up", HDR, true);
      this.finalPL = rp(this.finalL, "finalFs", format);
      this.bloomU = device.createBuffer({ size: 256 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.finalU = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    }
    device;
    sim;
    ring;
    LW;
    LH;
    lightDiv;
    cascades;
    albedo;
    emis;
    misc;
    casc;
    irr;
    mipViews = [];
    mipBG = [];
    irrMipBG = [];
    shadePL;
    shadeBG;
    mipPL;
    rcPL;
    resolvePL;
    rcBG = [];
    resolveBG;
    rcU;
    rcDims = [];
    sampler;
    compPL;
    compL;
    compU;
    downPL;
    upPL;
    finalPL;
    bloomL;
    finalL;
    bloomU;
    finalU;
    screen = null;
    mipLevels;
    look = LOOKS.night;
    viewMode = 0;
    skyFlash = 0;
    ensureScreen(w2, h) {
      if (this.screen && this.screen.w === w2 && this.screen.h === h) return this.screen;
      if (this.screen) {
        this.screen.hdr.destroy();
        this.screen.levels.forEach((t) => t.destroy());
      }
      const d = this.device;
      const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
      const hdr = d.createTexture({ size: [w2, h], format: HDR, usage, label: "hdr" });
      const levels = [];
      let lw = w2, lh = h;
      for (let i = 0; i < 6; i++) {
        lw = Math.max(1, Math.floor(lw / 2));
        lh = Math.max(1, Math.floor(lh / 2));
        levels.push(d.createTexture({ size: [lw, lh], format: HDR, usage, label: "bloom" + i }));
      }
      const compBG = bind(d, this.compL, [{ buffer: this.compU }, this.albedo.createView(), this.mipViews[0], this.irr.createView(), this.misc.createView(), this.sampler]);
      const u = new Float32Array(16 * 64);
      const downBG = [];
      const upBG = [];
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
      this.screen = { w: w2, h, hdr, levels, compBG, downBG, upBG, finalBG };
      return this.screen;
    }
    render(enc, target, w2, h, cam, time) {
      const sim = this.sim;
      const L = this.look;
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
        cam.x,
        cam.y,
        cam.zoom,
        time,
        sim.W,
        sim.H,
        this.viewMode,
        L.exposure,
        w2,
        h,
        L.backdrop,
        this.skyFlash,
        ...L.skyTop,
        L.ambient,
        ...L.skyHor,
        L.stars,
        sd[0],
        sd[1],
        L.sun ? 1 : 0,
        0,
        ...L.sun ? L.sun.color : [0, 0, 0],
        0
      ]));
      this.device.queue.writeBuffer(this.finalU, 0, new Float32Array([L.bloom, 1, time % 100, 1.2 / 255, L.vignette, L.saturation, 0, 0]));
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
      const s = this.ensureScreen(w2, h);
      const rpass = (view, load = false) => enc.beginRenderPass({ colorAttachments: [{ view, loadOp: load ? "load" : "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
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
  };

  // src/grid.ts
  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a = a + 1831565813 >>> 0;
      let t = a;
      t = Math.imul(t ^ t >>> 15, t | 1);
      t ^= t + Math.imul(t ^ t >>> 7, t | 61);
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  var Grid = class {
    constructor(W, H, ambient = 20, seed = 1) {
      this.W = W;
      this.H = H;
      this.ambient = ambient;
      this.data = new Uint32Array(W * H * 2);
      this.f = new Float32Array(this.data.buffer);
      this.rnd = mulberry32(seed);
      for (let i = 0; i < W * H; i++) this.f[i * 2 + 1] = ambient;
    }
    W;
    H;
    ambient;
    data;
    f;
    rnd;
    inb(x, y) {
      return x >= 0 && y >= 0 && x < this.W && y < this.H;
    }
    set(x, y, key, T, life, flags = 0) {
      x = Math.floor(x);
      y = Math.floor(y);
      if (!this.inb(x, y)) return;
      const e = ID[key];
      const i = (y * this.W + x) * 2;
      if (e === 0) {
        this.data[i] = 0;
        this.f[i + 1] = T ?? this.ambient;
        return;
      }
      const def = ELEMENTS[e];
      let l = life ?? 0;
      if (life === void 0 && def.life) l = def.life[0] + Math.floor(this.rnd() * (def.life[1] - def.life[0]));
      if (key === "EMBER") {
        flags |= 1;
        l = def.fuel ?? 60;
      }
      const seed = Math.floor(this.rnd() * 256);
      this.data[i] = e & 255 | seed << 8 | (l & 255) << 16 | (flags & 255) << 24;
      this.f[i + 1] = T ?? def.temp0 ?? this.ambient;
    }
    get(x, y) {
      if (!this.inb(x, y)) return -1;
      return this.data[(Math.floor(y) * this.W + Math.floor(x)) * 2] & 255;
    }
    isEmpty(x, y) {
      return this.get(x, y) === 0;
    }
    rect(x0, y0, x1, y1, key, prob = 1, T) {
      for (let y = Math.floor(y0); y < y1; y++) for (let x = Math.floor(x0); x < x1; x++) if (prob >= 1 || this.rnd() < prob) this.set(x, y, key, T);
    }
    circle(cx, cy, r, key, prob = 1, T) {
      for (let y = Math.floor(cy - r); y <= cy + r; y++) for (let x = Math.floor(cx - r); x <= cx + r; x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r && (prob >= 1 || this.rnd() < prob)) this.set(x, y, key, T);
      }
    }
    line(x0, y0, x1, y1, thick, key, T) {
      const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        this.circle(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, thick / 2, key, 1, T);
      }
    }
    /** Fill each column from height[x] down to the bottom (or to `until`). */
    fillColumns(height, key, until = this.H) {
      for (let x = 0; x < this.W; x++) {
        const h = Math.max(0, Math.floor(height(x)));
        for (let y = h; y < until; y++) this.set(x, y, typeof key === "string" ? key : key(x, y, y - h));
      }
    }
    /** Replace only cells that are currently empty. */
    fillEmpty(x0, y0, x1, y1, key, prob = 1) {
      for (let y = Math.floor(y0); y < y1; y++) for (let x = Math.floor(x0); x < x1; x++) if (this.isEmpty(x, y) && (prob >= 1 || this.rnd() < prob)) this.set(x, y, key);
    }
    /** Flood a basin: fills empty cells below `level` that are enclosed, scanning columns from the surface. */
    flood(x0, x1, level, key) {
      for (let x = Math.floor(x0); x < x1; x++) {
        for (let y = Math.floor(level); y < this.H; y++) {
          if (!this.isEmpty(x, y)) break;
          this.set(x, y, key);
        }
      }
    }
    tree(x, groundY, height, canopy) {
      const r = this.rnd;
      let cx = x;
      for (let i = 0; i < height; i++) {
        const y = groundY - i;
        const w2 = i < height * 0.3 ? 3 : 2;
        for (let k = 0; k < w2; k++) this.set(Math.round(cx) + k - 1, y, "WOOD");
        if (i > height * 0.4 && r() < 0.08) {
          const dir = r() < 0.5 ? -1 : 1;
          const len = 4 + r() * canopy * 0.6;
          for (let k = 0; k < len; k++) this.set(Math.round(cx + dir * k), y - k * 0.6, "WOOD");
          this.blob(cx + dir * len, y - len * 0.6, canopy * 0.55, "PLANT");
        }
        cx += (r() - 0.5) * 0.4;
      }
      this.blob(cx, groundY - height, canopy, "PLANT");
    }
    blob(cx, cy, r, key) {
      for (let y = Math.floor(cy - r); y <= cy + r; y++) for (let x = Math.floor(cx - r * 1.3); x <= cx + r * 1.3; x++) {
        const d = Math.hypot((x - cx) / 1.3, y - cy) + (this.rnd() - 0.5) * r * 0.5;
        if (d < r && this.isEmpty(x, y)) this.set(x, y, key);
      }
    }
    text(str, x, y, scale, key) {
      let cx = x;
      for (const ch of str.toUpperCase()) {
        const g = FONT[ch];
        if (g) {
          for (let row = 0; row < 7; row++) for (let col = 0; col < 5; col++) {
            if (g[row][col] === "#") this.rect(cx + col * scale, y + row * scale, cx + (col + 1) * scale, y + (row + 1) * scale, key);
          }
        }
        cx += 6 * scale;
      }
    }
    textWidth(str, scale) {
      return str.length * 6 * scale - scale;
    }
  };
  function noise1(seed) {
    const r = mulberry32(seed);
    const pts = Array.from({ length: 512 }, () => r());
    return (x) => {
      const i = Math.floor(x), f = x - i;
      const a = pts[(i % 512 + 512) % 512], b = pts[((i + 1) % 512 + 512) % 512];
      const u = f * f * (3 - 2 * f);
      return a + (b - a) * u;
    };
  }
  function fbm1(seed) {
    const n = [noise1(seed), noise1(seed + 1), noise1(seed + 2), noise1(seed + 3)];
    return (x) => n[0](x) * 0.5 + n[1](x * 2) * 0.25 + n[2](x * 4) * 0.15 + n[3](x * 8) * 0.1;
  }
  var FONT = {
    A: [" ### ", "#   #", "#   #", "#####", "#   #", "#   #", "#   #"],
    B: ["#### ", "#   #", "#   #", "#### ", "#   #", "#   #", "#### "],
    C: [" ####", "#    ", "#    ", "#    ", "#    ", "#    ", " ####"],
    D: ["#### ", "#   #", "#   #", "#   #", "#   #", "#   #", "#### "],
    E: ["#####", "#    ", "#    ", "#### ", "#    ", "#    ", "#####"],
    H: ["#   #", "#   #", "#   #", "#####", "#   #", "#   #", "#   #"],
    I: ["#####", "  #  ", "  #  ", "  #  ", "  #  ", "  #  ", "#####"],
    L: ["#    ", "#    ", "#    ", "#    ", "#    ", "#    ", "#####"],
    M: ["#   #", "## ##", "# # #", "#   #", "#   #", "#   #", "#   #"],
    N: ["#   #", "##  #", "# # #", "#  ##", "#   #", "#   #", "#   #"],
    O: [" ### ", "#   #", "#   #", "#   #", "#   #", "#   #", " ### "],
    P: ["#### ", "#   #", "#   #", "#### ", "#    ", "#    ", "#    "],
    R: ["#### ", "#   #", "#   #", "#### ", "# #  ", "#  # ", "#   #"],
    S: [" ####", "#    ", "#    ", " ### ", "    #", "    #", "#### "],
    T: ["#####", "  #  ", "  #  ", "  #  ", "  #  ", "  #  ", "  #  "],
    U: ["#   #", "#   #", "#   #", "#   #", "#   #", "#   #", " ### "],
    V: ["#   #", "#   #", "#   #", "#   #", "#   #", " # # ", "  #  "],
    W: ["#   #", "#   #", "#   #", "#   #", "# # #", "## ##", "#   #"],
    Y: ["#   #", "#   #", " # # ", "  #  ", "  #  ", "  #  ", "  #  "],
    K: ["#   #", "#  # ", "# #  ", "##   ", "# #  ", "#  # ", "#   #"],
    G: [" ####", "#    ", "#    ", "#  ##", "#   #", "#   #", " ####"],
    F: ["#####", "#    ", "#    ", "#### ", "#    ", "#    ", "#    "],
    X: ["#   #", "#   #", " # # ", "  #  ", " # # ", "#   #", "#   #"],
    Z: ["#####", "    #", "   # ", "  #  ", " #   ", "#    ", "#####"],
    J: ["    #", "    #", "    #", "    #", "#   #", "#   #", " ### "],
    Q: [" ### ", "#   #", "#   #", "#   #", "# # #", "#  # ", " ## #"],
    "!": ["  #  ", "  #  ", "  #  ", "  #  ", "  #  ", "     ", "  #  "],
    " ": ["     ", "     ", "     ", "     ", "     ", "     ", "     "]
  };

  // src/scenes.ts
  var S = (W, H) => Math.min(W / 1024, H / 640);
  function cloudBank(g, W, H, y0, y1, density) {
    const r = g.rnd;
    const n = Math.floor(W / 60 * density);
    for (let i = 0; i < n; i++) {
      const cx = r() * W;
      const cy = y0 + r() * (y1 - y0);
      const rad = (14 + r() * 30) * S(W, H);
      for (let k = 0; k < 5; k++) g.circle(cx + (r() - 0.5) * rad * 2.2, cy + (r() - 0.5) * rad * 0.6, rad * (0.5 + r() * 0.5), "CLOUD", 0.85);
    }
  }
  var storm = {
    id: "storm",
    name: "Thunderstorm",
    tagline: "Lightning finds the tallest thing on the hill.",
    look: "storm",
    settings: { rain: 0, ambient: 12, breeze: 0.25 },
    duration: 30,
    build(W, H) {
      const g = new Grid(W, H, 12, 7);
      const s = S(W, H);
      const n = fbm1(11);
      const pondL = W * 0.56, pondR = W * 0.78;
      const ground = (x) => {
        let y = H * 0.7 + (n(x / (180 * s)) - 0.5) * H * 0.22;
        if (x > pondL && x < pondR) {
          const t = (x - pondL) / (pondR - pondL);
          y += Math.sin(t * Math.PI) * 70 * s;
        }
        return y;
      };
      g.fillColumns(ground, (_x, _y, d) => d < 2 ? "PLANT" : d < 18 * s ? "DIRT" : "STONE");
      const pondLevel = Math.min(ground(pondL), ground(pondR)) + 6 * s;
      g.flood(pondL, pondR, pondLevel, "WATER");
      const targets = [];
      let tallest = { x: 0, y: H, h: 0 };
      for (let x = 40 * s; x < W - 30 * s; x += (40 + g.rnd() * 70) * s) {
        if (x > pondL - 20 * s && x < pondR + 20 * s) continue;
        const gy = Math.floor(ground(x)) - 1;
        const h = (45 + g.rnd() * 60) * s;
        g.tree(x, gy, h, (9 + g.rnd() * 7) * s);
        targets.push([x, gy - h]);
        if (gy - h < tallest.y) tallest = { x, y: gy - h, h };
      }
      const rx = pondR + 40 * s;
      const ry = Math.floor(ground(rx));
      g.rect(rx, ry - 90 * s, rx + 3 * s, ry, "METAL");
      g.line(rx, ry + 2, pondR - 15 * s, pondLevel + 20 * s, 3 * s, "COPPER");
      targets.push([rx + 1, ry - 90 * s]);
      cloudBank(g, W, H, H * 0.02, H * 0.16, 1.4);
      return {
        grid: g,
        cues: [
          { t: 2.2, run: (a) => a.bolt(tallest.x + 30 * s, 0, tallest.x, tallest.y, 1.2) },
          { t: 9, run: (a) => a.bolt(rx - 40 * s, 0, rx + 1, ry - 92 * s, 1.1) },
          { t: 15, run: (a) => a.bolt(W * 0.2, 0, W * 0.25, H * 0.6, 1) }
        ]
      };
    },
    storm: { min: 3.5, max: 8 }
  };
  var thermite = {
    id: "thermite",
    name: "Thermite",
    tagline: "Burns at 2900\xB0. Steel does not stand a chance.",
    look: "lab",
    duration: 30,
    build(W, H) {
      const g = new Grid(W, H, 20, 3);
      const s = S(W, H);
      const floor = H - 40 * s;
      g.rect(0, floor, W, H, "WALL");
      const cx = W * 0.5;
      const tw = 260 * s, th = 120 * s;
      const tx0 = cx - tw / 2, tx1 = cx + tw / 2;
      g.rect(tx0 - 6 * s, floor - th, tx0, floor, "GLASS");
      g.rect(tx1, floor - th, tx1 + 6 * s, floor, "GLASS");
      g.rect(tx0, floor - th * 0.75, tx1, floor, "WATER");
      const py = floor - th - 70 * s;
      g.rect(tx0 - 60 * s, py, tx0 - 20 * s, floor, "STONE");
      g.rect(tx1 + 20 * s, py, tx1 + 60 * s, floor, "STONE");
      g.rect(tx0 - 70 * s, py - 10 * s, tx1 + 70 * s, py, "METAL");
      for (let i = 0; i < 70 * s; i++) {
        const w2 = (140 - i * 1.6 / s) * s;
        if (w2 <= 0) break;
        g.rect(cx - w2 / 2, py - 10 * s - i - 1, cx + w2 / 2, py - 10 * s - i, "THERMITE");
      }
      g.rect(tx1 + 120 * s, floor - 70 * s, tx1 + 190 * s, floor, "ICE");
      g.rect(tx0 - 190 * s, floor - 50 * s, tx0 - 120 * s, floor, "SAND");
      const top = py - 10 * s - 55 * s;
      return {
        grid: g,
        cues: [
          { t: 1.5, run: (a) => a.heat(cx, top, 10 * s, 900) },
          { t: 1.6, run: (a) => a.paint(cx, top - 4 * s, 4 * s, "FIRE", 1) },
          { t: 2, run: (a) => a.heat(cx, top, 12 * s, 900) }
        ]
      };
    }
  };
  var volcano = {
    id: "volcano",
    name: "Volcano",
    tagline: "Pressure builds under the crust.",
    look: "dusk",
    settings: { ambient: 18, breeze: 0.15 },
    duration: 32,
    build(W, H) {
      const g = new Grid(W, H, 18, 5);
      const s = S(W, H);
      const n = fbm1(4);
      const cx = W * 0.42;
      const sea = W * 0.74;
      const peak = H * 0.3;
      const ground = (x) => {
        const d = Math.abs(x - cx) / (W * 0.36);
        let y = peak + Math.pow(d, 1.25) * (H * 0.55) + (n(x / 60) - 0.5) * 18 * s;
        if (Math.abs(x - cx) < 18 * s) y = peak + 16 * s;
        if (x > sea) y = Math.max(y, H * 0.78 + (x - sea) * 0.05);
        return Math.min(y, H * 0.93);
      };
      g.fillColumns(ground, (x, _y, d) => d < 2 && x < sea ? "PLANT" : d < 10 * s ? "DIRT" : "STONE");
      g.circle(cx, H * 0.78, 70 * s, "LAVA");
      g.rect(cx - 10 * s, peak + 16 * s, cx + 10 * s, H * 0.75, "LAVA");
      g.rect(cx - 12 * s, peak + 12 * s, cx + 12 * s, peak + 17 * s, "STONE");
      g.flood(sea - 10 * s, W, H * 0.72, "WATER");
      g.rect(W - 4, 0, W, H, "WALL");
      for (let x = cx - W * 0.33; x < sea - 20 * s; x += (28 + g.rnd() * 40) * s) {
        if (Math.abs(x - cx) < 60 * s) continue;
        const gy = Math.floor(ground(x)) - 1;
        g.tree(x, gy, (25 + g.rnd() * 30) * s, (6 + g.rnd() * 4) * s);
      }
      cloudBank(g, W, H, H * 0.03, H * 0.1, 0.5);
      const chamberTop = H * 0.78 - 60 * s;
      const cues = [
        { t: 2.4, run: (a) => a.blast(cx, peak + 22 * s, 12) },
        { t: 2.5, run: (a) => a.blast(cx, chamberTop, 14) }
      ];
      for (let t = 2.6; t < 16; t += 1 / 30) {
        const pulse = 0.55 + 0.45 * Math.sin(t * 2.3) * Math.sin(t * 0.7 + 1);
        const v = (7.5 + 5.5 * pulse) * Math.sqrt(s);
        cues.push({ t, run: (a) => a.launch(cx, peak + 18 * s, 13 * s, 0, -v, 5.5 * Math.sqrt(s), 0.85) });
        cues.push({ t: t + 0.01, run: (a) => a.paint(cx, peak + 30 * s, 10 * s, "LAVA", 1, cx, H * 0.7) });
      }
      cues.push({ t: 9, run: (a) => a.blast(cx, peak + 30 * s, 10) });
      return { grid: g, cues };
    }
  };
  var grid = {
    id: "power",
    name: "Power Grid",
    tagline: "Current flows, water splits, hydrogen waits for a spark.",
    look: "lab",
    duration: 32,
    build(W, H) {
      const g = new Grid(W, H, 20, 9);
      const s = S(W, H);
      const floor = H - 30 * s;
      g.rect(0, floor, W, H, "WALL");
      const bx = 50 * s, by = floor - 120 * s;
      g.rect(bx, by, bx + 40 * s, floor, "BATTERY");
      const sc = Math.max(2, Math.round(5 * s));
      const text = "CHEM LAB";
      const tw = g.textWidth(text, sc);
      const sx = (W - tw) / 2, sy = H * 0.12;
      g.text(text, sx, sy, sc, "NEON");
      const busY = sy + 7 * sc + 4 * s;
      g.rect(sx - 10 * s, busY, sx + tw + 4 * s, busY + 3 * s, "COPPER");
      for (let x = sx; x < sx + tw; x += 1) {
        if (g.get(x, sy + 7 * sc - 1) === g.get(sx, sy) || g.get(x, sy + 7 * sc - 1) > 0) g.rect(x, sy + 7 * sc, x + 1, busY, "COPPER");
      }
      g.rect(bx + 15 * s, busY, sx - 10 * s, busY + 3 * s, "COPPER");
      g.rect(bx + 15 * s, busY, bx + 18 * s, by, "COPPER");
      const t0 = W * 0.3, t1 = W * 0.52, ty = floor - 140 * s;
      g.rect(t0 - 5 * s, ty, t0, floor, "GLASS");
      g.rect(t1, ty, t1 + 5 * s, floor, "GLASS");
      g.rect(t0, ty + 20 * s, t1, floor, "SALTWATER");
      g.rect(bx + 40 * s, floor - 60 * s, t0 + 30 * s, floor - 57 * s, "COPPER");
      g.rect(t0 + 27 * s, floor - 60 * s, t0 + 30 * s, floor - 10 * s, "COPPER");
      const dcx = (t0 + t1) / 2, dr = (t1 - t0) / 2 + 5 * s;
      for (let a = 0; a <= Math.PI; a += 4e-3) g.rect(dcx + Math.cos(a) * dr, ty - Math.sin(a) * dr * 0.7, dcx + Math.cos(a) * dr + 4 * s, ty - Math.sin(a) * dr * 0.7 + 4 * s, "GLASS");
      g.rect(dcx - 3 * s, ty - dr * 0.7 - 5 * s, dcx + 3 * s, ty - dr * 0.7 + 4 * s, "EMPTY");
      const c0 = W * 0.7;
      g.rect(c0, floor - 160 * s, c0 + 30 * s, floor, "STONE");
      g.rect(c0 + 30 * s, floor - 160 * s, c0 + 60 * s, floor, "STONE");
      g.rect(c0 + 22 * s, floor - 20 * s, c0 + 38 * s, floor - 4 * s, "C4");
      g.rect(t1 + 5 * s, floor - 12 * s, c0 - 40 * s, floor - 9 * s, "COPPER");
      g.rect(c0 - 30 * s, floor - 12 * s, c0 + 22 * s, floor - 9 * s, "COPPER");
      g.rect(t1 + 5 * s, floor - 140 * s, t1 + 8 * s, floor - 9 * s, "COPPER");
      g.rect(t1 + 5 * s, floor - 143 * s, t1 + 40 * s, floor - 140 * s, "COPPER");
      g.rect(c0 + 70 * s, floor - 60 * s, c0 + 120 * s, floor, "SAND");
      g.rect(c0 + 140 * s, floor - 90 * s, c0 + 200 * s, floor, "WATER");
      g.rect(c0 + 135 * s, floor - 90 * s, c0 + 140 * s, floor, "GLASS");
      g.rect(c0 + 200 * s, floor - 90 * s, c0 + 205 * s, floor, "GLASS");
      return {
        grid: g,
        cues: [
          { t: 13, run: (a) => a.paint(dcx, ty - dr * 0.7 - 10 * s, 3 * s, "FIRE", 1) },
          { t: 13.2, run: (a) => a.heat(dcx, ty - dr * 0.7, 6 * s, 600) },
          { t: 20, run: (a) => a.paint(c0 - 40 * s, floor - 11 * s, 3 * s, "COPPER", 1, c0 - 30 * s, floor - 11 * s) }
        ]
      };
    }
  };
  var cave = {
    id: "cave",
    name: "Ember Cave",
    tagline: "One spark in the dark.",
    look: "cave",
    duration: 30,
    build(W, H) {
      const g = new Grid(W, H, 16, 21);
      const s = S(W, H);
      g.rect(0, 0, W, H, "STONE");
      const top = fbm1(31), bot = fbm1(32);
      for (let x = 0; x < W; x++) {
        const yt = H * 0.18 + (top(x / (120 * s)) - 0.5) * H * 0.25;
        const yb = H * 0.78 + (bot(x / (100 * s)) - 0.5) * H * 0.18;
        for (let y = Math.floor(yt); y < yb; y++) g.set(x, y, "EMPTY");
      }
      for (let i = 0; i < 6; i++) {
        const x = (0.12 + i * 0.16) * W + (g.rnd() - 0.5) * 30 * s;
        g.circle(x, H * (0.45 + g.rnd() * 0.15), (14 + g.rnd() * 16) * s, "STONE");
      }
      const floorAt = (x) => {
        for (let y = 0; y < H; y++) if (g.get(x, y) === 0 && g.get(x, y + 1) !== 0 && y > H * 0.5) return y;
        return H * 0.8;
      };
      g.flood(W * 0.72, W * 0.98, H * 0.66, "WATER");
      g.flood(W * 0.38, W * 0.55, H * 0.7, "OIL");
      const lx = W * 0.47, ly = H * 0.92;
      g.circle(lx, ly, 26 * s, "LAVA");
      g.line(W * 0.5, floorAt(W * 0.5) + 2, lx, ly - 20 * s, 4 * s, "GUNPOWDER");
      g.line(W * 0.55, floorAt(W * 0.55) + 3, W * 0.68, H * 0.86, 4 * s, "GUNPOWDER");
      for (let i = 0; i < 18; i++) {
        const x = g.rnd() * W;
        const y = floorAt(x);
        const h = (6 + g.rnd() * 14) * s;
        g.line(x, y, x + (g.rnd() - 0.5) * 8 * s, y - h, 2.5 * s, "GLASS");
      }
      const torches = [];
      for (let i = 0; i < 4; i++) {
        const x = W * (0.08 + i * 0.2);
        const y = floorAt(x) - 30 * s;
        g.rect(x - 2 * s, y, x + 2 * s, y + 12 * s, "WOOD");
        g.rect(x - 2 * s, y - 3 * s, x + 2 * s, y, "TORCH");
        torches.push([x, y]);
      }
      const wx = W * 0.3;
      const wy = floorAt(wx);
      g.rect(wx - 30 * s, wy - 50 * s, wx - 26 * s, wy, "WOOD");
      g.rect(wx + 26 * s, wy - 50 * s, wx + 30 * s, wy, "WOOD");
      g.rect(wx - 34 * s, wy - 54 * s, wx + 34 * s, wy - 50 * s, "WOOD");
      g.rect(wx - 20 * s, wy - 70 * s, wx + 20 * s, wy - 54 * s, "SAND");
      const oilX = W * 0.465;
      return {
        grid: g,
        cues: [
          { t: 3, run: (a) => a.paint(oilX, H * 0.3, 2 * s, "EMBER", 1) },
          { t: 3.4, run: (a) => a.paint(oilX + 8 * s, H * 0.32, 2 * s, "EMBER", 1) },
          { t: 4, run: (a) => a.heat(oilX, floorAt(oilX), 6 * s, 400) }
        ]
      };
    }
  };
  var sandbox = {
    id: "sandbox",
    name: "Empty Lab",
    tagline: "Your bench. Paint something.",
    look: "lab",
    duration: 20,
    build(W, H) {
      const g = new Grid(W, H, 20, 1);
      const s = S(W, H);
      g.rect(0, H - 24 * s, W, H, "WALL");
      return { grid: g, cues: [] };
    }
  };
  var frost = {
    id: "frost",
    name: "Fire & Ice",
    tagline: "Liquid nitrogen meets a river of lava.",
    look: "night",
    settings: { ambient: -4 },
    duration: 28,
    build(W, H) {
      const g = new Grid(W, H, -4, 13);
      const s = S(W, H);
      const n = fbm1(77);
      const ground = (x) => H * 0.8 + (n(x / (150 * s)) - 0.5) * H * 0.12;
      g.fillColumns(ground, (_x, _y, d) => d < 4 * s ? "SNOW" : d < 12 * s ? "ICE" : "STONE");
      g.flood(W * 0.1, W * 0.45, ground(W * 0.28) + 3, "ICE");
      g.rect(W * 0.78, H * 0.25, W, H * 0.8, "STONE");
      g.rect(W * 0.86, H * 0.12, W, H * 0.25, "LAVA");
      g.rect(W * 0.84, H * 0.08, W * 0.86, H * 0.25, "STONE");
      g.rect(W * 0.86, H * 0.08, W, H * 0.1, "STONE");
      g.rect(W * 0.84, H * 0.16, W * 0.86, H * 0.22, "EMPTY");
      g.rect(W * 0.05, H * 0.45, W * 0.06, H * 0.62, "GLASS");
      g.rect(W * 0.2, H * 0.45, W * 0.21, H * 0.62, "GLASS");
      g.rect(W * 0.05, H * 0.62, W * 0.21, H * 0.63, "GLASS");
      g.rect(W * 0.06, H * 0.48, W * 0.2, H * 0.62, "CRYO");
      for (let x = W * 0.5; x < W * 0.75; x += 45 * s) g.tree(x, Math.floor(ground(x)) - 1, (30 + g.rnd() * 30) * s, 8 * s);
      cloudBank(g, W, H, H * 0.02, H * 0.07, 0.25);
      return {
        grid: g,
        cues: [
          { t: 6, run: (a) => a.paint(W * 0.205, H * 0.5, 4 * s, "EMPTY", 1, W * 0.205, H * 0.6) },
          { t: 6.1, run: (a) => a.blast(W * 0.205, H * 0.55, 4) }
        ]
      };
    }
  };
  var SCENES = [storm, volcano, thermite, grid, cave, frost, sandbox];
  var ATTRACT_ORDER = ["storm", "volcano", "thermite", "power", "cave", "frost"];
  function sceneById(id) {
    return SCENES.find((s) => s.id === id) ?? SCENES[0];
  }

  // src/ui.ts
  var CATS = ["Powders", "Liquids", "Gases", "Solids", "Energy", "Explosive", "Electric", "Life", "Special"];
  var TOOLS = [
    { id: "brush", label: "Brush", key: "B", icon: "M4 20c3 0 5-2 5-5l9-9-3-3-9 9c-3 0-5 2-5 5 0 1 1 3 3 3z", desc: "Paint the selected element. Hold Shift to replace what is there." },
    { id: "erase", label: "Erase", key: "E", icon: "M16 3l5 5-11 11H5l-2-2 13-14zM9 19h11", desc: "Remove anything (right mouse button always erases)." },
    { id: "heat", label: "Heat", key: "Q", icon: "M12 2c2 4 6 6 6 11a6 6 0 0 1-12 0c0-3 2-5 3-7 1 2 2 3 3 3 0-3-1-5 0-7z", desc: "Pump heat in. Melt, boil, ignite." },
    { id: "cool", label: "Freeze", key: "Z", icon: "M12 2v20M3 7l18 10M21 7L3 17M9 4l3 3 3-3M9 20l3-3 3 3", desc: "Pull heat out. Freeze water, solidify lava." },
    { id: "spark", label: "Spark", key: "X", icon: "M13 2L4 14h7l-1 8 9-12h-7l1-8z", desc: "Inject electricity into conductors and set off charges." },
    { id: "lightning", label: "Lightning", key: "V", icon: "M7 2h9l-4 7h6L8 22l3-9H6l1-11z", desc: "Call a lightning strike down on the cursor." },
    { id: "blast", label: "Blast", key: "J", icon: "M12 1l2 6 6-3-3 6 6 2-6 2 3 6-6-3-2 6-2-6-6 3 3-6-6-2 6-2-3-6 6 3z", desc: "Detonate an explosion. Brush size sets the power." },
    { id: "wind", label: "Wind", key: "K", icon: "M3 8h11a3 3 0 1 0-3-3M3 12h16a3 3 0 1 1-3 3M3 16h8", desc: "Drag to push air. Blows smoke, fans flames." }
  ];
  var QUICK = ["SAND", "WATER", "FIRE", "WOOD", "OIL", "ACID", "LAVA", "GUNPOWDER", "METAL", "PLANT"];
  var LOOK_NAMES = { night: "Night", storm: "Storm", dusk: "Dusk", day: "Day", cave: "Cave", lab: "Lab" };
  function el(tag, cls, html) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html !== void 0) e.innerHTML = html;
    return e;
  }
  var svg = (d) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
  var fmt = (n) => n >= 1e9 ? (n / 1e9).toFixed(2) + "B" : n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(Math.round(n));
  var UI = class {
    constructor(app) {
      this.app = app;
      this.build();
      this.sync();
    }
    app;
    root = document.getElementById("ui");
    elButtons = /* @__PURE__ */ new Map();
    toolButtons = /* @__PURE__ */ new Map();
    toggles = {};
    lookButtons = /* @__PURE__ */ new Map();
    sceneButtons = /* @__PURE__ */ new Map();
    sizeButtons = /* @__PURE__ */ new Map();
    hud = el("div", "hud panel");
    hint = el("div", "hint");
    caption = el("div", "caption");
    title = el("div", "title");
    cursor = el("div", "cursor");
    brushSlider;
    brushLabel;
    hidden = false;
    hudT = 0;
    captionT = 0;
    hintText = "";
    build() {
      const r = this.root;
      const pal = el("div", "palette panel");
      pal.appendChild(el("div", "brand", '<span class="logo">chem</span><span class="logo2">LAB</span>'));
      const list = uiElements();
      for (const cat of CATS) {
        const items = list.filter((e) => e.ui.cat === cat);
        if (!items.length) continue;
        pal.appendChild(el("div", "cat", cat));
        const grid2 = el("div", "els");
        for (const e of items) {
          const b = el("button", "elbtn");
          const glow = e.emit && e.emit[1] > 0.2 ? `box-shadow:0 0 8px ${e.emit[0]}, inset 0 0 4px ${e.emit[0]}` : "";
          b.innerHTML = `<i style="background:linear-gradient(135deg, ${e.color[0]}, ${e.color[1]});${glow}"></i><span>${e.name}</span>`;
          const qi = QUICK.indexOf(e.key);
          b.title = e.ui.desc + (qi >= 0 ? `  [${(qi + 1) % 10}]` : "");
          b.onclick = () => {
            this.app.element = e.id;
            if (this.app.tool !== "brush") this.app.tool = "brush";
            this.sync();
          };
          b.onmouseenter = () => this.setHint(`<b>${e.name}</b> \xB7 ${e.ui.desc}`);
          b.onmouseleave = () => this.setHint("");
          this.elButtons.set(e.id, b);
          grid2.appendChild(b);
        }
        pal.appendChild(grid2);
      }
      r.appendChild(pal);
      const tools = el("div", "tools panel");
      for (const t of TOOLS) {
        const b = el("button", "tool", svg(t.icon) + `<span>${t.label}</span>`);
        b.title = `${t.desc}  [${t.key}]`;
        b.onclick = () => {
          this.app.tool = t.id;
          this.sync();
        };
        b.onmouseenter = () => this.setHint(`<b>${t.label}</b> \xB7 ${t.desc} <kbd>${t.key}</kbd>`);
        b.onmouseleave = () => this.setHint("");
        this.toolButtons.set(t.id, b);
        tools.appendChild(b);
      }
      const bs = el("label", "brush");
      bs.innerHTML = `<span>Size</span>`;
      this.brushSlider = el("input");
      Object.assign(this.brushSlider, { type: "range", min: "1", max: "60", step: "1" });
      this.brushSlider.oninput = () => {
        this.app.brush = Number(this.brushSlider.value);
        this.sync();
      };
      this.brushLabel = el("span", "val");
      bs.append(this.brushSlider, this.brushLabel);
      tools.appendChild(bs);
      r.appendChild(tools);
      const world = el("div", "world panel");
      world.appendChild(el("div", "cat", "Scenes"));
      const sl = el("div", "scenes");
      for (const s of SCENES) {
        const b = el("button", "chip", s.name);
        b.title = s.tagline;
        b.onclick = () => {
          this.app.exitAttract();
          this.app.loadScene(s.id);
        };
        this.sceneButtons.set(s.id, b);
        sl.appendChild(b);
      }
      world.appendChild(sl);
      world.appendChild(el("div", "cat", "Light"));
      const looks = el("div", "row");
      for (const k of Object.keys(LOOKS)) {
        const b = el("button", "chip", LOOK_NAMES[k]);
        b.onclick = () => {
          this.app.renderer.look = LOOKS[k];
          this.sync();
        };
        this.lookButtons.set(k, b);
        looks.appendChild(b);
      }
      world.appendChild(looks);
      world.appendChild(el("div", "cat", "World"));
      const tg = el("div", "row");
      const toggle = (key, label, hk, fn) => {
        const b = el("button", "chip", label);
        b.title = `[${hk}]`;
        b.onclick = () => {
          fn();
          this.sync();
        };
        this.toggles[key] = b;
        tg.appendChild(b);
      };
      toggle("pause", "Pause", "Space", () => this.togglePause());
      toggle("rain", "Rain", "R", () => this.toggleRain());
      toggle("storm", "Storm", "G", () => this.app.storm = !this.app.storm);
      toggle("thermal", "Thermal", "T", () => this.toggleThermal());
      toggle("sound", "Sound", "M", () => this.app.audio.toggleMute());
      toggle("slow", "Slow-mo", "-", () => this.app.speed = this.app.speed < 1 ? 1 : 0.35);
      world.appendChild(tg);
      const size = el("div", "row");
      for (const k of Object.keys(SIZES)) {
        const [w2, h] = SIZES[k];
        const b = el("button", "chip", `${k} <small>${fmt(w2 * h)}</small>`);
        b.title = `${w2}\xD7${h} cells`;
        b.onclick = () => {
          this.app.setSize(k);
          this.sync();
        };
        this.sizeButtons.set(k, b);
        size.appendChild(b);
      }
      world.appendChild(size);
      const act = el("div", "row");
      const action = (label, title, fn) => {
        const b = el("button", "chip", label);
        b.title = title;
        b.onclick = fn;
        act.appendChild(b);
      };
      action("Clear", "Empty the world [Delete]", () => this.app.loadScene("sandbox"));
      action("Reset", "Reload this scene [Enter]", () => this.app.loadScene(this.app.scene.id));
      action("Save", "Download the world [\u2318S]", () => this.saveWorld());
      action("Load", "Open a saved world [\u2318O]", () => this.loadWorld());
      action("Photo", "Save a screenshot [P]", () => this.app.pendingShot = true);
      world.appendChild(act);
      r.appendChild(world);
      r.append(this.hud, this.hint, this.caption, this.cursor);
      this.title.innerHTML = `<div class="t1">chem<b>LAB</b></div><div class="t2">a living chemistry sandbox on your GPU</div><div class="t3">click anywhere to start painting</div>`;
      document.body.appendChild(this.title);
      addEventListener("dragover", (e) => e.preventDefault());
      addEventListener("drop", (e) => {
        e.preventDefault();
        const f = e.dataTransfer?.files[0];
        if (f) this.readWorldFile(f);
      });
    }
    setHint(h) {
      this.hintText = h;
      this.hint.innerHTML = h || this.defaultHint();
    }
    defaultHint() {
      return `<kbd>LMB</kbd> paint \xB7 <kbd>RMB</kbd> erase \xB7 <kbd>wheel</kbd> zoom \xB7 <kbd>MMB</kbd>/<kbd>WASD</kbd> pan \xB7 <kbd>[ ]</kbd> size \xB7 <kbd>Space</kbd> pause \xB7 <kbd>T</kbd> thermal \xB7 <kbd>N</kbd> next scene \xB7 <kbd>H</kbd> hide`;
    }
    togglePause() {
      this.app.sim.settings.paused = !this.app.sim.settings.paused;
    }
    toggleRain() {
      const s = this.app.sim.settings;
      s.rain = s.rain > 0 ? 0 : 16e-4;
    }
    toggleThermal() {
      const r = this.app.renderer;
      r.viewMode = r.viewMode === 1 ? 0 : 1;
    }
    sync() {
      const a = this.app;
      for (const [id, b] of this.elButtons) b.classList.toggle("on", id === a.element && a.tool === "brush");
      for (const [id, b] of this.toolButtons) b.classList.toggle("on", id === a.tool);
      for (const [k, b] of this.lookButtons) b.classList.toggle("on", LOOKS[k] === a.renderer.look);
      for (const [k, b] of this.sceneButtons) b.classList.toggle("on", k === a.scene?.id);
      for (const [k, b] of this.sizeButtons) b.classList.toggle("on", k === a.sizeKey);
      const t = this.toggles;
      t.pause.classList.toggle("on", a.sim.settings.paused);
      t.rain.classList.toggle("on", a.sim.settings.rain > 0);
      t.storm.classList.toggle("on", a.storm);
      t.thermal.classList.toggle("on", a.renderer.viewMode === 1);
      t.sound.classList.toggle("on", !a.audio.muted);
      t.slow.classList.toggle("on", a.speed < 1);
      this.brushSlider.value = String(Math.round(a.brush));
      this.brushLabel.textContent = String(Math.round(a.brush));
      if (!this.hintText) this.hint.innerHTML = this.defaultHint();
    }
    onScene(s) {
      this.caption.innerHTML = `<div class="c1">${s.name}</div><div class="c2">${s.tagline}</div>`;
      this.caption.classList.add("show");
      this.captionT = 5;
      this.sync();
    }
    setAttract(on) {
      document.body.classList.toggle("attract", on);
      this.title.classList.toggle("show", on);
    }
    onKey(e) {
      const a = this.app;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.code === "KeyS") {
        e.preventDefault();
        this.saveWorld();
        return;
      }
      if (mod && e.code === "KeyO") {
        e.preventDefault();
        this.loadWorld();
        return;
      }
      if (mod) return;
      const k = e.code;
      const tool = TOOLS.find((t) => "Key" + t.key === k);
      if (tool) {
        a.tool = tool.id;
        this.sync();
        return;
      }
      if (k.startsWith("Digit")) {
        const n = Number(k.slice(5));
        const key = QUICK[(n + 9) % 10];
        if (key) {
          a.element = ID[key];
          a.tool = "brush";
        }
      } else if (k === "Space") {
        e.preventDefault();
        this.togglePause();
      } else if (k === "Period") {
        a.stepOnce = true;
      } else if (k === "KeyT") this.toggleThermal();
      else if (k === "KeyR") this.toggleRain();
      else if (k === "KeyG") a.storm = !a.storm;
      else if (k === "KeyM") a.audio.toggleMute();
      else if (k === "KeyH") {
        this.hidden = !this.hidden;
        document.body.classList.toggle("noui", this.hidden);
      } else if (k === "KeyF") {
        if (document.fullscreenElement) document.exitFullscreen();
        else document.documentElement.requestFullscreen();
      } else if (k === "KeyN") a.nextScene(e.shiftKey ? -1 : 1);
      else if (k === "KeyL") {
        const ks = Object.keys(LOOKS);
        const i = ks.findIndex((x) => LOOKS[x] === a.renderer.look);
        a.renderer.look = LOOKS[ks[(i + 1) % ks.length]];
      } else if (k === "KeyC") a.fitCamera();
      else if (k === "KeyP") a.pendingShot = true;
      else if (k === "BracketLeft") a.brush = Math.max(1, a.brush - (a.brush > 10 ? 3 : 1));
      else if (k === "BracketRight") a.brush = Math.min(60, a.brush + (a.brush >= 10 ? 3 : 1));
      else if (k === "Minus") a.speed = a.speed < 1 ? 1 : 0.35;
      else if (k === "Delete" || k === "Backspace") a.loadScene("sandbox");
      else if (k === "Enter") a.loadScene(a.scene.id);
      else return;
      this.sync();
    }
    frame(dt) {
      const a = this.app;
      const p = a.pointerWorld;
      const showCursor = p && !a.attract && ["brush", "erase", "heat", "cool", "spark", "wind", "blast"].includes(a.tool);
      if (showCursor && p) {
        const r = (a.tool === "blast" ? Math.max(3, a.brush * 0.9) * 2 + 2 : a.brush) * a.cam.zoom / a.dpr;
        const sx = (p.x - a.cam.x) * a.cam.zoom / a.dpr, sy = (p.y - a.cam.y) * a.cam.zoom / a.dpr;
        this.cursor.style.cssText = `display:block;width:${r * 2}px;height:${r * 2}px;transform:translate(${sx - r}px,${sy - r}px)`;
      } else this.cursor.style.display = "none";
      if (this.captionT > 0) {
        this.captionT -= dt;
        if (this.captionT <= 0) this.caption.classList.remove("show");
      }
      this.hudT -= dt;
      if (this.hudT <= 0) {
        this.hudT = 0.25;
        const s = a.sim;
        const cells = s.W * s.H;
        const ups = cells * s.settings.passes * a.stepsPerSec;
        this.hud.innerHTML = `<div><b>${a.fps.toFixed(0)}</b> fps</div><div><b>${fmt(cells)}</b> cells</div><div><b>${fmt(ups)}</b> cell updates/s</div><div><b>${fmt(s.particleCount)}</b> flying particles</div><div><b>${a.renderer.cascades}</b> light cascades</div>`;
      }
    }
    // ---------------------------------------------------------------- files
    async saveWorld() {
      const s = this.app.sim;
      const cells = await s.readCells();
      const header = new Uint32Array([1128811586, 1, s.W, s.H]);
      const blob = new Blob([header, cells]);
      const gz = blob.stream().pipeThrough(new CompressionStream("gzip"));
      const out = await new Response(gz).blob();
      this.download(out, `chemlab-${this.app.scene.id}-${Date.now()}.chemlab`);
    }
    loadWorld() {
      const inp = el("input");
      inp.type = "file";
      inp.accept = ".chemlab";
      inp.onchange = () => {
        const f = inp.files?.[0];
        if (f) this.readWorldFile(f);
      };
      inp.click();
    }
    async readWorldFile(f) {
      try {
        const ds = f.stream().pipeThrough(new DecompressionStream("gzip"));
        const buf = await new Response(ds).arrayBuffer();
        const h = new Uint32Array(buf, 0, 4);
        if (h[0] !== 1128811586) throw new Error("not a chemLab file");
        const key = Object.keys(SIZES).find((k) => SIZES[k][0] === h[2] && SIZES[k][1] === h[3]);
        if (!key) throw new Error("unsupported world size");
        if (key !== this.app.sizeKey) this.app.setSize(key);
        this.app.exitAttract();
        this.app.sim.load(new Uint32Array(buf.slice(16)));
        this.setHint(`Loaded <b>${f.name}</b>`);
      } catch (e) {
        this.setHint(`Could not load file: ${e.message}`);
      }
    }
    saveScreenshot() {
      this.app.canvas.toBlob((b) => b && this.download(b, `chemlab-${Date.now()}.png`), "image/png");
    }
    download(b, name) {
      const u = URL.createObjectURL(b);
      const aEl = el("a");
      aEl.href = u;
      aEl.download = name;
      aEl.click();
      setTimeout(() => URL.revokeObjectURL(u), 2e3);
    }
  };

  // src/audio.ts
  function noiseBuffer(ctx, seconds, kind) {
    const n = Math.floor(ctx.sampleRate * seconds);
    const b = ctx.createBuffer(2, n, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c);
      let b0 = 0, b1 = 0, b2 = 0, last = 0;
      for (let i = 0; i < n; i++) {
        const w2 = Math.random() * 2 - 1;
        if (kind === "white") d[i] = w2;
        else if (kind === "pink") {
          b0 = 0.99765 * b0 + w2 * 0.099046;
          b1 = 0.963 * b1 + w2 * 0.2965164;
          b2 = 0.57 * b2 + w2 * 1.0526913;
          d[i] = (b0 + b1 + b2 + w2 * 0.1848) * 0.18;
        } else {
          last = (last + 0.02 * w2) / 1.02;
          d[i] = last * 3.5;
        }
      }
    }
    return b;
  }
  function clickBuffer(ctx, seconds, rate, len, tone) {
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
          d[at + i] += (Math.random() * 2 - 1) * env * amp * 0.9 + Math.sin(i / sr * f * 6.283) * env * amp * 0.3;
        }
      }
    }
    return b;
  }
  function impulse(ctx, seconds, decay) {
    const n = Math.floor(ctx.sampleRate * seconds);
    const b = ctx.createBuffer(2, n, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c);
      for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, decay);
    }
    return b;
  }
  var Audio = class {
    ctx = null;
    muted = false;
    master;
    bus;
    verb;
    layers = {};
    buffers = {};
    lastSerial = -1;
    boomBudget = 0;
    splashBudget = 0;
    zapBudget = 0;
    unlock() {
      if (this.ctx) {
        if (this.ctx.state === "suspended") this.ctx.resume();
        return;
      }
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC({ latencyHint: "interactive" });
      this.ctx = ctx;
      this.master = ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.75;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -16;
      comp.knee.value = 12;
      comp.ratio.value = 5;
      comp.attack.value = 4e-3;
      comp.release.value = 0.25;
      this.master.connect(comp).connect(ctx.destination);
      this.bus = ctx.createGain();
      this.bus.connect(this.master);
      const conv = ctx.createConvolver();
      conv.buffer = impulse(ctx, 3.2, 3);
      this.verb = ctx.createGain();
      this.verb.gain.value = 0.35;
      this.verb.connect(conv).connect(this.master);
      const B = this.buffers;
      B.white = noiseBuffer(ctx, 3, "white");
      B.pink = noiseBuffer(ctx, 4, "pink");
      B.brown = noiseBuffer(ctx, 4, "brown");
      B.crackle = clickBuffer(ctx, 4, 60, 6e-3, 2500);
      B.fizz = clickBuffer(ctx, 3, 900, 2e-3, 6e3);
      B.zap = clickBuffer(ctx, 3, 40, 0.012, 1200);
      B.drip = clickBuffer(ctx, 3, 25, 0.02, 700);
      const layer = (name, buf, filters, rate = 1, send = 0.2) => {
        const src = ctx.createBufferSource();
        src.buffer = B[buf];
        src.loop = true;
        src.playbackRate.value = rate;
        let node = src;
        let first;
        for (const [type, f, q] of filters) {
          const bq = ctx.createBiquadFilter();
          bq.type = type;
          bq.frequency.value = f;
          bq.Q.value = q;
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
      layer("roar", "brown", [["lowpass", 520, 0.7]], 1, 0.25);
      layer("crackle", "crackle", [["highpass", 900, 0.7]], 1, 0.3);
      layer("flow", "pink", [["bandpass", 900, 0.6], ["lowpass", 2600, 0.5]], 1, 0.2);
      layer("pour", "white", [["bandpass", 3800, 0.9]], 1, 0.1);
      layer("hiss", "white", [["highpass", 4500, 0.7]], 1, 0.15);
      layer("fizz", "fizz", [["highpass", 2500, 0.7]], 1, 0.15);
      layer("buzzc", "zap", [["bandpass", 1800, 0.8]], 1, 0.2);
      layer("drip", "drip", [["bandpass", 1100, 1.2]], 1, 0.4);
      layer("wind", "pink", [["lowpass", 380, 0.5]], 0.5, 0.4);
      const hum = ctx.createOscillator();
      hum.type = "sawtooth";
      hum.frequency.value = 60;
      const hf = ctx.createBiquadFilter();
      hf.type = "bandpass";
      hf.frequency.value = 480;
      hf.Q.value = 2;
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
    set(name, target, pan, attack = 0.08, release = 0.35, maxGain = 1) {
      const L = this.layers[name];
      if (!L || !this.ctx) return;
      const tau = target > L.level ? attack : release;
      L.level += (target - L.level) * Math.min(1, 1 / 60 / tau);
      L.panV += (pan - L.panV) * 0.1;
      const t = this.ctx.currentTime;
      L.gain.gain.setTargetAtTime(L.level * maxGain, t, 0.05);
      L.pan.pan.setTargetAtTime(Math.max(-0.9, Math.min(0.9, L.panV)), t, 0.1);
    }
    update(sim, app, dt) {
      const ctx = this.ctx;
      if (!ctx || this.muted) return;
      const fresh = sim.statsSerial !== this.lastSerial;
      if (!fresh) return;
      this.lastSerial = sim.statsSerial;
      const st = sim.lastStats;
      const paused = sim.settings.paused;
      const cnt = (k) => paused ? 0 : st[k * 2] / Math.max(1, sim.settings.passes);
      const pan = (k) => {
        const c = st[k * 2];
        return c > 0 ? app.panFor(st[k * 2 + 1] / c * 16) : 0;
      };
      const sat = (c, k) => 1 - Math.exp(-c / k);
      const crackle = cnt(3 /* Crackle */);
      this.set("roar", sat(crackle, 2500) * 0.6, pan(3 /* Crackle */), 0.3, 0.8);
      this.set("crackle", sat(crackle, 700) * 0.8, pan(3 /* Crackle */), 0.1, 0.5);
      const lf = this.layers.roar.filter;
      if (lf) lf.frequency.setTargetAtTime(380 + sat(crackle, 6e3) * 900, ctx.currentTime, 0.2);
      this.set("flow", sat(cnt(10 /* Flow */), 9e3) * 0.32, pan(10 /* Flow */), 0.15, 0.6);
      this.set("pour", sat(cnt(9 /* Pour */), 3e3) * 0.22, pan(9 /* Pour */), 0.05, 0.25);
      this.set("hiss", sat(cnt(1 /* Sizzle */) + cnt(13 /* Hiss */), 120) * 0.35, pan(1 /* Sizzle */), 0.03, 0.4);
      this.set("fizz", sat(cnt(2 /* Fizz */), 150) * 0.5, pan(2 /* Fizz */), 0.05, 0.3);
      const zap = cnt(5 /* Zap */);
      this.set("buzzc", sat(zap, 400) * 0.45, pan(5 /* Zap */), 0.02, 0.15);
      this.set("hum", sat(zap, 1500) * 0.06, pan(5 /* Zap */), 0.05, 0.2);
      this.set("drip", sat(cnt(6 /* Splash */), 30) * 0.5, pan(6 /* Splash */), 0.02, 0.3);
      this.set("wind", 0.06 + Math.min(0.2, Math.abs(sim.settings.breeze) * 0.3), 0, 1, 1);
      this.boomBudget = Math.min(3, this.boomBudget + dt * 6);
      const boom = st[4 /* Boom */ * 2];
      if (boom > 0 && this.boomBudget >= 1 && !paused) {
        this.boomBudget -= 1;
        this.boom(Math.min(1, Math.sqrt(boom) / 18), pan(4 /* Boom */));
      }
      this.splashBudget += dt;
      this.zapBudget += dt;
      if (zap > 50 && this.zapBudget > 0.07 && Math.random() < sat(zap, 800)) {
        this.zapBudget = 0;
        this.zap(pan(5 /* Zap */));
      }
      if (cnt(7 /* Freeze */) > 0 && this.splashBudget > 0.12) {
        this.splashBudget = 0;
        this.tink(pan(7 /* Freeze */));
      }
    }
    shot(buf, rate, filter, gain, decay, pan, send, sweepTo) {
      const ctx = this.ctx;
      const t = ctx.currentTime;
      const src = ctx.createBufferSource();
      src.buffer = this.buffers[buf];
      src.playbackRate.value = rate;
      const f = ctx.createBiquadFilter();
      f.type = filter[0];
      f.frequency.value = filter[1];
      f.Q.value = filter[2];
      if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + decay);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(gain, t + 4e-3);
      g.gain.exponentialRampToValueAtTime(8e-4, t + decay);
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
    boom(size, pan) {
      const ctx = this.ctx;
      const s = Math.max(0.15, size);
      this.shot("white", 1, ["lowpass", 5e3, 0.7], 0.9 * s, 0.12 + 0.2 * s, pan, 0.2, 400);
      this.shot("brown", 0.7, ["lowpass", 900, 0.8], 1.4 * s, 0.6 + 1.6 * s, pan, 0.6, 60);
      const t = ctx.currentTime;
      const o = ctx.createOscillator();
      o.frequency.setValueAtTime(90, t);
      o.frequency.exponentialRampToValueAtTime(28, t + 0.6 + s);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.9 * s, t + 0.01);
      g.gain.exponentialRampToValueAtTime(1e-3, t + 0.7 + s);
      o.connect(g).connect(this.bus);
      o.start(t);
      o.stop(t + 1 + s);
    }
    thunder(pan, intensity, dist) {
      if (!this.ctx || this.muted) return;
      const ctx = this.ctx;
      this.shot("white", 1, ["highpass", 1200, 0.6], 0.7 * intensity, 0.18, pan, 0.4);
      this.shot("white", 0.6, ["bandpass", 2200, 0.8], 0.5 * intensity, 0.4, pan, 0.6, 500);
      const delay = 0.15 + (1 - dist) * 0.5;
      const t = ctx.currentTime + delay;
      const src = ctx.createBufferSource();
      src.buffer = this.buffers.brown;
      src.playbackRate.value = 0.55;
      const f = ctx.createBiquadFilter();
      f.type = "lowpass";
      f.frequency.value = 420;
      f.Q.value = 0.8;
      const g = ctx.createGain();
      const len = 2.8 + intensity * 1.5;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(1.1 * intensity, t + 0.08);
      for (let k = 1; k < 8; k++) g.gain.linearRampToValueAtTime((0.4 + Math.random() * 0.6) * intensity * (1 - k / 8), t + k * len / 8);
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
    zap(pan) {
      this.shot("white", 1, ["bandpass", 2500 + Math.random() * 3e3, 3], 0.25, 0.05 + Math.random() * 0.06, pan, 0.1);
    }
    tink(pan) {
      const ctx = this.ctx;
      const t = ctx.currentTime;
      const o = ctx.createOscillator();
      o.type = "sine";
      o.frequency.value = 2400 + Math.random() * 2400;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.05, t);
      g.gain.exponentialRampToValueAtTime(5e-4, t + 0.4);
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      o.connect(g).connect(p).connect(this.bus);
      const s = ctx.createGain();
      s.gain.value = 0.5;
      p.connect(s).connect(this.verb);
      o.start(t);
      o.stop(t + 0.45);
    }
  };

  // src/main.ts
  var params = new URLSearchParams(location.search);
  var w = window;
  var SHOT = params.has("shot");
  var SIZES = { S: [640, 400], M: [1024, 640], L: [1600, 1e3], XL: [2560, 1600] };
  var DT = 1 / 60;
  var App = class {
    constructor(device, ctx, canvas, format) {
      this.device = device;
      this.ctx = ctx;
      this.canvas = canvas;
      this.format = format;
      this.ring = new UniformRing(device, 1024);
      this.createWorld(this.sizeKey);
      this.ui = new UI(this);
      this.bindInput();
      addEventListener("resize", () => this.resize());
      this.resize();
      this.loadScene(params.get("scene") ?? ATTRACT_ORDER[0]);
      if (params.get("look")) this.renderer.look = LOOKS[params.get("look")];
      this.renderer.viewMode = Number(params.get("view") ?? 0);
      this.ui.setAttract(this.attract);
    }
    device;
    ctx;
    canvas;
    format;
    ring;
    sim;
    renderer;
    cam = { x: 0, y: 0, zoom: 1 };
    dpr = Math.min(devicePixelRatio || 1, 2);
    scene;
    sceneTime = 0;
    cues = [];
    cueIdx = 0;
    stormNext = 3;
    ops = { paints: [], bolts: [], blasts: [], wind: null };
    ui;
    audio = new Audio();
    // user state
    tool = "brush";
    element = ID.SAND;
    brush = 6;
    replace = false;
    storm = false;
    speed = 1;
    attract = !SHOT && !params.has("scene") || params.has("attract");
    acc = 0;
    lastT = 0;
    fpsT = 0;
    fpsN = 0;
    fps = 0;
    stepsPerSec = 0;
    stepN = 0;
    sizeKey = params.get("size")?.toUpperCase() ?? "M";
    pointer = { x: 0, y: 0, wx: 0, wy: 0, buttons: 0, lastWx: NaN, lastWy: NaN, inside: false, lastBolt: 0 };
    keys = /* @__PURE__ */ new Set();
    stepOnce = false;
    pendingShot = false;
    createWorld(key) {
      this.sizeKey = SIZES[key] ? key : "M";
      const [W, H] = SIZES[this.sizeKey];
      const look = this.renderer?.look;
      this.sim?.destroy();
      this.sim = new Simulation(this.device, W, H, this.ring);
      this.renderer = new Renderer(this.device, this.sim, this.ring, this.format);
      if (look) this.renderer.look = look;
    }
    setSize(key) {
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
      const c = params.get("cam");
      if (c) {
        const [x, y, zz] = c.split(",").map(Number);
        this.cam.zoom = zz;
        this.cam.x = x - cw / zz / 2;
        this.cam.y = y - ch / zz / 2;
      }
    }
    loadScene(id) {
      const sc = sceneById(id);
      this.scene = sc;
      const { grid: grid2, cues } = sc.build(this.sim.W, this.sim.H);
      this.sim.load(grid2.data);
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
    api = {
      blast: (x, y, power) => {
        this.ops.blasts.push({ x, y, power });
      },
      bolt: (sx, sy, tx, ty, intensity = 1) => {
        this.ops.bolts.push({ sx, sy, tx, ty, intensity });
        this.renderer.skyFlash = Math.max(this.renderer.skyFlash, 0.8 * intensity);
        this.audio.thunder(this.panFor(tx), intensity, this.distanceFor(ty));
      },
      paint: (x, y, r, key, prob = 1, x2, y2) => {
        this.ops.paints.push({ ax: x, ay: y, bx: x2 ?? x, by: y2 ?? y, radius: r, element: ID[key], tool: key === "EMPTY" ? 1 /* Erase */ : 0 /* Paint */, replace: true, prob, strength: 0 });
      },
      heat: (x, y, r, amount) => {
        this.ops.paints.push({ ax: x, ay: y, bx: x, by: y, radius: r, element: 0, tool: 2 /* Heat */, replace: false, prob: 1, strength: amount });
      },
      spark: (x, y, r) => {
        this.ops.paints.push({ ax: x, ay: y, bx: x, by: y, radius: r, element: 0, tool: 4 /* Spark */, replace: false, prob: 1, strength: 0 });
      },
      launch: (x, y, r, vx, vy, spread, prob = 1) => {
        this.ops.paints.push({ ax: x, ay: y, bx: x, by: y, radius: r, element: 0, tool: 5 /* Launch */, replace: false, prob, strength: 0, vel: [vx, vy, spread] });
      }
    };
    panFor(wx) {
      const vw = this.canvas.width / this.cam.zoom;
      return Math.max(-1, Math.min(1, (wx - this.cam.x) / vw * 2 - 1));
    }
    distanceFor(wy) {
      return Math.max(0, Math.min(1, wy / this.sim.H));
    }
    // ---------------------------------------------------------------- input
    screenToWorld(px, py) {
      return { x: this.cam.x + px * this.dpr / this.cam.zoom, y: this.cam.y + py * this.dpr / this.cam.zoom };
    }
    bindInput() {
      const c = this.canvas;
      c.addEventListener("contextmenu", (e) => e.preventDefault());
      c.addEventListener("pointerdown", (e) => {
        try {
          c.setPointerCapture(e.pointerId);
        } catch {
        }
        this.audio.unlock();
        if (this.attract) {
          this.exitAttract();
          return;
        }
        const p = this.screenToWorld(e.clientX, e.clientY);
        Object.assign(this.pointer, { buttons: e.buttons, wx: p.x, wy: p.y, lastWx: p.x, lastWy: p.y, x: e.clientX, y: e.clientY });
        if (e.button === 0) this.toolDown(p.x, p.y);
      });
      c.addEventListener("pointermove", (e) => {
        const p = this.screenToWorld(e.clientX, e.clientY);
        if (this.pointer.buttons & 4) {
          this.cam.x -= (e.clientX - this.pointer.x) * this.dpr / this.cam.zoom;
          this.cam.y -= (e.clientY - this.pointer.y) * this.dpr / this.cam.zoom;
        }
        Object.assign(this.pointer, { x: e.clientX, y: e.clientY, wx: p.x, wy: p.y, buttons: e.buttons, inside: true });
      });
      c.addEventListener("pointerup", (e) => {
        this.pointer.buttons = e.buttons;
        this.pointer.lastWx = NaN;
      });
      c.addEventListener("pointerleave", () => {
        this.pointer.inside = false;
      });
      c.addEventListener("wheel", (e) => {
        e.preventDefault();
        if (e.altKey) {
          this.brush = Math.max(1, Math.min(60, this.brush * Math.exp(-e.deltaY * 2e-3)));
          this.ui.sync();
          return;
        }
        const before = this.screenToWorld(e.clientX, e.clientY);
        const f = Math.exp(-e.deltaY * 15e-4);
        const minZ = Math.min(this.canvas.width / this.sim.W, this.canvas.height / this.sim.H) * 0.9;
        this.cam.zoom = Math.max(minZ, Math.min(48, this.cam.zoom * f));
        const after = this.screenToWorld(e.clientX, e.clientY);
        this.cam.x += before.x - after.x;
        this.cam.y += before.y - after.y;
      }, { passive: false });
      addEventListener("keydown", (e) => {
        if (e.target?.tagName === "INPUT") return;
        this.keys.add(e.code);
        this.audio.unlock();
        if (this.attract && !e.metaKey && !e.ctrlKey) {
          this.exitAttract();
          if (e.code !== "KeyN") return;
        }
        this.ui.onKey(e);
      });
      addEventListener("keyup", (e) => this.keys.delete(e.code));
      addEventListener("blur", () => {
        this.keys.clear();
        this.pointer.buttons = 0;
      });
    }
    get pointerWorld() {
      return this.pointer.inside ? { x: this.pointer.wx, y: this.pointer.wy } : null;
    }
    toolDown(x, y) {
      if (this.tool === "lightning") this.fireBolt(x, y);
      if (this.tool === "blast") this.api.blast(x, y, Math.max(3, this.brush * 0.9));
    }
    fireBolt(x, y) {
      this.api.bolt(x + (Math.random() - 0.5) * 120, Math.max(0, this.cam.y), x, y, 1);
      this.pointer.lastBolt = performance.now();
    }
    applyInput(dt) {
      const p = this.pointer;
      const pan = 900 / this.cam.zoom * dt;
      if (!this.keys.has("MetaLeft") && !this.keys.has("ControlLeft")) {
        if (this.keys.has("KeyA") || this.keys.has("ArrowLeft")) this.cam.x -= pan;
        if (this.keys.has("KeyD") || this.keys.has("ArrowRight")) this.cam.x += pan;
        if (this.keys.has("KeyW") || this.keys.has("ArrowUp")) this.cam.y -= pan;
        if (this.keys.has("KeyS") || this.keys.has("ArrowDown")) this.cam.y += pan;
      }
      if (!(p.buttons & 3)) return;
      const ax = isNaN(p.lastWx) ? p.wx : p.lastWx;
      const ay = isNaN(p.lastWy) ? p.wy : p.lastWy;
      const erase = (p.buttons & 2) !== 0 || this.tool === "erase";
      const replace = this.replace || this.keys.has("ShiftLeft") || this.keys.has("ShiftRight");
      const r = this.brush;
      if (erase) {
        this.ops.paints.push({ ax, ay, bx: p.wx, by: p.wy, radius: r, element: 0, tool: 1 /* Erase */, replace: true, prob: 1, strength: 0 });
      } else if (this.tool === "brush") {
        const k = ELEMENTS[this.element].kind;
        const prob = k === 1 /* Static */ ? 1 : k === 2 /* Powder */ ? 0.45 : k === 3 /* Liquid */ ? 0.55 : 0.3;
        this.ops.paints.push({ ax, ay, bx: p.wx, by: p.wy, radius: r, element: this.element, tool: 0 /* Paint */, replace, prob, strength: 0 });
      } else if (this.tool === "heat" || this.tool === "cool") {
        this.ops.paints.push({ ax, ay, bx: p.wx, by: p.wy, radius: r, element: 0, tool: this.tool === "heat" ? 2 /* Heat */ : 3 /* Cool */, replace: false, prob: 1, strength: 30 });
      } else if (this.tool === "spark") {
        this.ops.paints.push({ ax, ay, bx: p.wx, by: p.wy, radius: r, element: 0, tool: 4 /* Spark */, replace: false, prob: 1, strength: 0 });
      } else if (this.tool === "lightning") {
        if (performance.now() - p.lastBolt > 260) this.fireBolt(p.wx, p.wy);
      } else if (this.tool === "wind") {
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
    runCues() {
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
    frame(now) {
      const t = now / 1e3;
      const dt = this.lastT ? Math.min(0.1, t - this.lastT) : DT;
      this.lastT = t;
      this.fpsN++;
      if (t - this.fpsT > 0.5) {
        this.fps = this.fpsN / (t - this.fpsT);
        this.stepsPerSec = this.stepN / (t - this.fpsT);
        this.fpsN = 0;
        this.stepN = 0;
        this.fpsT = t;
      }
      const settings = this.sim.settings;
      let steps;
      if (SHOT) {
        steps = Number(params.get("warp") ?? 1);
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
        steps = 1;
        if (this.stepOnce) {
          settings.paused = false;
        }
      } else if (steps === 0 && this.ops.paints.length) {
        steps = 1;
      }
      for (let i = 0; i < steps; i++) {
        if (!settings.paused) {
          this.sceneTime += DT;
          this.runCues();
          this.stepN++;
        }
        if (!params.has("nosim")) this.sim.step(enc, this.ops);
        this.ops = { paints: [], bolts: [], blasts: [], wind: null };
      }
      if (this.stepOnce) {
        settings.paused = true;
        this.stepOnce = false;
      }
      this.renderer.skyFlash *= Math.pow(0.02, dt);
      if (!params.has("norender")) this.renderer.render(enc, this.ctx.getCurrentTexture().createView(), this.canvas.width, this.canvas.height, this.cam, t);
      this.ring.flush();
      this.device.queue.submit([enc.finish()]);
      this.sim.afterSubmit();
      this.audio.update(this.sim, this, dt);
      this.ui.frame(dt);
      if (this.pendingShot) {
        this.pendingShot = false;
        this.ui.saveScreenshot();
      }
      if (SHOT && !params.has("bench") && this.sim.frame >= Number(params.get("frames") ?? 0) && !w.__shotReady) {
        this.device.queue.onSubmittedWorkDone().then(() => w.__shotReady = true);
      }
    }
  };
  async function boot() {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) throw new Error("WebGPU is not available here. Try a recent Chrome, Edge or Safari.");
    const device = await adapter.requestDevice({
      requiredLimits: {
        maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
        maxBufferSize: adapter.limits.maxBufferSize,
        maxStorageBuffersPerShaderStage: Math.min(10, adapter.limits.maxStorageBuffersPerShaderStage)
      }
    });
    device.onuncapturederror = (e) => console.error("GPU error:", e.error.message);
    device.lost.then((i) => console.error("device lost", i.message));
    const canvas = document.getElementById("view");
    const ctx = canvas.getContext("webgpu");
    const format = navigator.gpu.getPreferredCanvasFormat();
    ctx.configure({ device, format, alphaMode: "opaque" });
    const app = new App(device, ctx, canvas, format);
    w.__chemlab = { app, debugStats: () => ({ frame: app.sim.frame, particles: app.sim.particleCount, stats: Array.from(app.sim.lastStats), fps: app.fps }) };
    if (params.has("bench")) {
      const n = Number(params.get("bench") || 240);
      const times = [];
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
    const loop = (now) => {
      app.frame(now);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
  boot().catch((e) => {
    console.error(e);
    w.__shotFail = String(e);
    const el2 = document.getElementById("fatal");
    if (el2) {
      el2.textContent = String(e.message ?? e);
      el2.style.display = "flex";
    }
  });
})();
//# sourceMappingURL=chemlab.js.map
