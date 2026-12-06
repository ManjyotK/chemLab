// Shared definitions. Generated element constants are prepended by the host.

struct Props {
  colA: vec4f,   // albedo A (linear), w = visual coverage
  colB: vec4f,   // albedo B (linear), w = light opacity
  emit: vec4f,   // xyz emission (HDR linear); w = render mode (bitcast u32)
  kind: u32, density: f32, conduct: f32, heatcap: f32,
  highT: f32, highInto: u32, highP: f32, lowT: f32,
  lowInto: u32, lowP: f32, igniteT: f32, burnInto: u32,
  fuel: u32, burnRate: f32, burnTemp: f32, explode: f32,
  hardness: f32, elec: f32, lifeMin: u32, lifeMax: u32,
  lifeRate: f32, decayInto: u32, spread: f32, fall: f32,
  temp0: f32, flags: u32, pad0: u32, pad1: u32,
}

struct Sim {
  W: u32, H: u32, frame: u32, pass_: u32,
  ox: u32, oy: u32, seed: u32, flags: u32,
  AW: u32, AH: u32, maxParticles: u32, parity: u32,
  gravity: f32, ambient: f32, rain: f32, time: f32,
  p0: vec4f,   // multi-purpose (paint / bolt / tool params)
  p1: vec4f,
  p2: vec4u,
  p3: vec4f,
}

struct Event { pos: vec2f, power: f32, kind: u32 }

struct Particle { pos: vec2f, vel: vec2f, word: u32, temp: f32, age: f32, pad: f32 }

const MAX_EVENTS: u32 = 256u;
// merged counter buffer layout (u32 indices)
const PC_BASE: u32 = 0u;   // particle counts [2]
const EV_BASE: u32 = 4u;   // event counts [2]
const ST_BASE: u32 = 16u;  // stats [64]
const AIR_SCALE: u32 = 4u;

// cell word layout: bits 0-7 element, 8-15 seed, 16-23 life, 24-31 flags
const FL_BURNING: u32 = 1u;
const FL_SPARKED: u32 = 2u;
const FL_DIR: u32 = 4u;      // liquids: persistent horizontal flow direction (1 = +x)

fn c_elem(w: u32) -> u32 { return w & 0xffu; }
fn c_seed(w: u32) -> u32 { return (w >> 8u) & 0xffu; }
fn c_life(w: u32) -> u32 { return (w >> 16u) & 0xffu; }
fn c_flags(w: u32) -> u32 { return w >> 24u; }
fn mk_word(e: u32, seed: u32, life: u32, flags: u32) -> u32 {
  if (e == 0u) { return 0u; }
  return (e & 0xffu) | ((seed & 0xffu) << 8u) | ((life & 0xffu) << 16u) | ((flags & 0xffu) << 24u);
}
fn set_life(w: u32, l: u32) -> u32 { return (w & 0xff00ffffu) | ((l & 0xffu) << 16u); }
fn set_flags(w: u32, f: u32) -> u32 { return (w & 0x00ffffffu) | ((f & 0xffu) << 24u); }

fn pcg(v: u32) -> u32 {
  let state = v * 747796405u + 2891336453u;
  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}
fn hash2(a: u32, b: u32) -> u32 { return pcg(a ^ pcg(b + 0x9e3779b9u)); }
fn rnd(s: ptr<function, u32>) -> f32 {
  *s = pcg(*s);
  return f32(*s >> 8u) * (1.0 / 16777216.0);
}
fn rndu(s: ptr<function, u32>) -> u32 { *s = pcg(*s); return *s; }
