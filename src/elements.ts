// Element definitions. Everything here is data: it is packed into GPU buffers (props + a
// 64x64 pairwise reaction table) and into generated WGSL constants. Adding an element is a
// matter of adding an entry here and (optionally) a few reaction rules below.

export const enum Kind { Empty = 0, Static = 1, Powder = 2, Liquid = 3, Gas = 4 }

// Render modes (special-cased in shade.wgsl)
export const enum RM {
  Default = 0, Fire = 1, Lava = 2, Water = 3, Neon = 4, Ember = 5, Glass = 6, Metal = 7, Plant = 8,
  Cloud = 9, Smoke = 10, Steam = 11, Acid = 12, Molten = 13, Battery = 14, Torch = 15, Ice = 16, Clone = 17, Void = 18,
}

// Element flags
export const F_ACIDPROOF = 1, F_INDESTRUCT = 2, F_NEON = 4, F_ALWAYSBURN = 8, F_FLOATY = 16;

// Sound categories (stats buffer slots); keep in sync with audio.ts
export const enum Snd { None = 0, Sizzle = 1, Fizz = 2, Crackle = 3, Boom = 4, Zap = 5, Splash = 6, Freeze = 7, Grow = 8, Pour = 9, Flow = 10, Thunder = 11, Glass = 12, Hiss = 13 }
export const SND_COUNT = 16;

export interface ElementDef {
  key: string; // WGSL constant suffix: E_<KEY>
  name: string;
  kind: Kind;
  density?: number;
  color: [string, string];
  vis?: number; // visual coverage (0 transparent .. 1 opaque)
  opacity?: number; // light occlusion per cell
  emit?: [string, number];
  rm?: RM;
  conduct?: number; heatcap?: number; temp0?: number;
  high?: [number, string, number?]; low?: [number, string, number?];
  ignite?: number; burnInto?: string; fuel?: number; burnRate?: number; burnTemp?: number;
  explode?: number;
  hardness?: number;
  elec?: number;
  life?: [number, number]; lifeRate?: number; decayInto?: string;
  spread?: number; fall?: number;
  flags?: number;
  ui?: { cat: string; desc: string } | null;
}

const D = (e: ElementDef) => e;

export const ELEMENTS: ElementDef[] = [
  D({ key: 'EMPTY', name: 'Eraser', kind: Kind.Empty, density: 1, color: ['#000000', '#000000'], vis: 0, opacity: 0, conduct: 0.04, heatcap: 0.2, ui: null }),
  D({ key: 'WALL', name: 'Wall', kind: Kind.Static, color: ['#3b3f47', '#454a53'], hardness: 1, flags: F_ACIDPROOF | F_INDESTRUCT, conduct: 0.02, ui: { cat: 'Solids', desc: 'Indestructible. Acid and blasts cannot touch it.' } }),
  D({ key: 'STONE', name: 'Stone', kind: Kind.Static, color: ['#6b6460', '#7d766f'], hardness: 0.6, conduct: 0.08, heatcap: 1.2, high: [1150, 'LAVA', 0.02], ui: { cat: 'Solids', desc: 'Melts into lava around 1150°.' } }),
  D({ key: 'SAND', name: 'Sand', kind: Kind.Powder, density: 40, color: ['#d8b26e', '#c99d55'], hardness: 0.1, conduct: 0.06, spread: 0.9, fall: 0.97, high: [1500, 'MOLTEN_GLASS', 0.02], ui: { cat: 'Powders', desc: 'Piles up. Melts into glass.' } }),
  D({ key: 'WATER', name: 'Water', kind: Kind.Liquid, density: 10, color: ['#1f63c8', '#2a74d8'], vis: 0.72, opacity: 0.06, rm: RM.Water, conduct: 0.2, heatcap: 3, high: [100, 'STEAM', 0.2], low: [-1, 'ICE', 0.03], elec: 0.55, spread: 0.95, fall: 1, ui: { cat: 'Liquids', desc: 'Puts out fire, boils, freezes and conducts electricity.' } }),
  D({ key: 'FIRE', name: 'Fire', kind: Kind.Gas, density: 0.3, color: ['#ff8a1c', '#ffb43c'], vis: 0.85, opacity: 0.08, emit: ['#ff7a1a', 5], rm: RM.Fire, conduct: 0.35, heatcap: 0.4, temp0: 950, life: [18, 70], lifeRate: 1, decayInto: 'EMPTY', spread: 0.35, fall: 0.75, ui: { cat: 'Energy', desc: 'Short-lived and very hot. Rises and ignites what it touches.' } }),
  D({ key: 'SMOKE', name: 'Smoke', kind: Kind.Gas, density: 0.6, color: ['#3c3a3a', '#4a4645'], vis: 0.55, opacity: 0.12, rm: RM.Smoke, conduct: 0.05, heatcap: 0.3, temp0: 150, life: [120, 255], lifeRate: 0.35, decayInto: 'EMPTY', spread: 0.4, fall: 0.5, ui: { cat: 'Gases', desc: 'Drifts, billows and fades.' } }),
  D({ key: 'STEAM', name: 'Steam', kind: Kind.Gas, density: 0.4, color: ['#c7d3e0', '#e4ebf2'], vis: 0.35, opacity: 0.05, rm: RM.Steam, conduct: 0.06, heatcap: 0.6, temp0: 130, low: [95, 'WATER', 0.004], life: [200, 255], lifeRate: 0.02, decayInto: 'EMPTY', spread: 0.5, fall: 0.7, ui: { cat: 'Gases', desc: 'Condenses back into water as it cools.' } }),
  D({ key: 'WOOD', name: 'Wood', kind: Kind.Static, color: ['#6b4423', '#7d5230'], hardness: 0.35, conduct: 0.03, heatcap: 1.5, ignite: 300, burnInto: 'ASH', fuel: 255, burnRate: 0.06, burnTemp: 820, ui: { cat: 'Solids', desc: 'Burns slowly into ash and drops embers.' } }),
  D({ key: 'PLANT', name: 'Plant', kind: Kind.Static, color: ['#2f8f3a', '#3fae45'], rm: RM.Plant, hardness: 0.15, conduct: 0.05, heatcap: 1.2, ignite: 190, burnInto: 'EMPTY', fuel: 40, burnRate: 0.25, burnTemp: 650, ui: { cat: 'Life', desc: 'Grows into water. Very flammable.' } }),
  D({ key: 'OIL', name: 'Oil', kind: Kind.Liquid, density: 8, color: ['#3a2a12', '#4d3816'], vis: 0.9, opacity: 0.4, conduct: 0.06, heatcap: 1.2, ignite: 230, burnInto: 'SMOKE', fuel: 80, burnRate: 0.2, burnTemp: 950, spread: 0.7, fall: 1, ui: { cat: 'Liquids', desc: 'Floats on water and burns ferociously.' } }),
  D({ key: 'ACID', name: 'Acid', kind: Kind.Liquid, density: 12, color: ['#7ef03a', '#a6ff4f'], vis: 0.8, opacity: 0.05, emit: ['#5cff2a', 0.35], rm: RM.Acid, conduct: 0.1, heatcap: 1.5, high: [180, 'TOXIC', 0.05], elec: 0.5, spread: 0.85, fall: 1, flags: F_ACIDPROOF, ui: { cat: 'Liquids', desc: 'Eats through almost anything. Glass and walls resist it.' } }),
  D({ key: 'LAVA', name: 'Lava', kind: Kind.Liquid, density: 25, color: ['#ff5a10', '#ff8a20'], vis: 1, opacity: 1, emit: ['#ff4a08', 3.2], rm: RM.Lava, conduct: 0.18, heatcap: 2.5, temp0: 1400, low: [850, 'STONE', 0.01], elec: 0.2, spread: 0.12, fall: 0.8, ui: { cat: 'Liquids', desc: 'Molten rock. Glows, sets things on fire, hardens in water.' } }),
  D({ key: 'METAL', name: 'Steel', kind: Kind.Static, color: ['#8a9099', '#a1a7ae'], rm: RM.Metal, hardness: 0.85, conduct: 0.45, heatcap: 1, high: [1450, 'MOLTEN_METAL', 0.02], elec: 1, ui: { cat: 'Solids', desc: 'Conducts heat and electricity. Melts at 1450°.' } }),
  D({ key: 'COPPER', name: 'Copper', kind: Kind.Static, color: ['#c2703d', '#d98a52'], rm: RM.Metal, hardness: 0.7, conduct: 0.5, heatcap: 0.9, high: [1085, 'MOLTEN_METAL', 0.02], elec: 1, ui: { cat: 'Electric', desc: 'The best conductor. Draw wires with it.' } }),
  D({ key: 'GLASS', name: 'Glass', kind: Kind.Static, color: ['#a8d8e8', '#c4ecf6'], vis: 0.28, opacity: 0.03, rm: RM.Glass, hardness: 0.4, conduct: 0.05, high: [1500, 'MOLTEN_GLASS', 0.02], flags: F_ACIDPROOF, ui: { cat: 'Solids', desc: 'Transparent and acid-proof. Light passes through.' } }),
  D({ key: 'ICE', name: 'Ice', kind: Kind.Static, color: ['#a9dcf5', '#c9ecff'], vis: 0.75, opacity: 0.2, rm: RM.Ice, hardness: 0.3, conduct: 0.2, heatcap: 2, temp0: -20, high: [1, 'WATER', 0.03], ui: { cat: 'Solids', desc: 'Melts into water and freezes water next to it.' } }),
  D({ key: 'SNOW', name: 'Snow', kind: Kind.Powder, density: 9, color: ['#e8f0f8', '#ffffff'], hardness: 0.05, conduct: 0.1, heatcap: 1.5, temp0: -8, high: [1, 'WATER', 0.05], spread: 0.25, fall: 0.6, ui: { cat: 'Powders', desc: 'Drifts down softly and melts.' } }),
  D({ key: 'SALT', name: 'Salt', kind: Kind.Powder, density: 35, color: ['#eeeeee', '#d8d8de'], hardness: 0.1, conduct: 0.06, spread: 0.6, fall: 0.95, ui: { cat: 'Powders', desc: 'Dissolves in water to make conductive salt water.' } }),
  D({ key: 'SALTWATER', name: 'Salt water', kind: Kind.Liquid, density: 11, color: ['#2a6fb8', '#3a80c4'], vis: 0.72, opacity: 0.06, rm: RM.Water, conduct: 0.2, heatcap: 3, high: [104, 'STEAM', 0.2], low: [-12, 'ICE', 0.02], elec: 0.97, spread: 0.95, fall: 1, ui: { cat: 'Liquids', desc: 'Conducts electricity much better than fresh water.' } }),
  D({ key: 'GUNPOWDER', name: 'Gunpowder', kind: Kind.Powder, density: 30, color: ['#2b2b2e', '#3c3a3a'], hardness: 0.1, conduct: 0.08, ignite: 180, explode: 5, spread: 0.55, fall: 0.95, ui: { cat: 'Explosive', desc: 'Explodes when heated. Lay a trail as a fuse.' } }),
  D({ key: 'NITRO', name: 'Nitro', kind: Kind.Liquid, density: 13, color: ['#d4e05a', '#e8f070'], vis: 0.85, opacity: 0.1, conduct: 0.1, ignite: 120, explode: 14, spread: 0.8, fall: 1, ui: { cat: 'Explosive', desc: 'A very violent liquid explosive. Heat or a spark sets it off.' } }),
  D({ key: 'C4', name: 'C-4', kind: Kind.Static, color: ['#d8cfb0', '#e6dec2'], hardness: 0.3, conduct: 0.04, ignite: 420, explode: 22, ui: { cat: 'Explosive', desc: 'A stable charge. Needs electricity or extreme heat.' } }),
  D({ key: 'THERMITE', name: 'Thermite', kind: Kind.Powder, density: 45, color: ['#8a3a2a', '#a04a35'], hardness: 0.1, conduct: 0.08, ignite: 600, burnInto: 'MOLTEN_METAL', fuel: 200, burnRate: 0.08, burnTemp: 2900, spread: 0.5, fall: 0.95, ui: { cat: 'Explosive', desc: 'Burns white-hot at 2900° into molten iron and melts through steel.' } }),
  D({ key: 'HYDROGEN', name: 'Hydrogen', kind: Kind.Gas, density: 0.1, color: ['#c8d8ff', '#d8e4ff'], vis: 0.12, opacity: 0.0, conduct: 0.08, ignite: 480, explode: 2.2, spread: 0.6, fall: 0.9, ui: { cat: 'Gases', desc: 'Very light. Pops when it meets a flame.' } }),
  D({ key: 'BATTERY', name: 'Battery', kind: Kind.Static, color: ['#2c2c34', '#36363f'], emit: ['#3a8cff', 0.25], rm: RM.Battery, hardness: 0.8, elec: 1, flags: F_ACIDPROOF, ui: { cat: 'Electric', desc: 'Sends electrical pulses into anything it touches.' } }),
  D({ key: 'NEON', name: 'Neon tube', kind: Kind.Static, color: ['#5a2a48', '#6a3456'], vis: 0.6, opacity: 0.05, emit: ['#ff2a8a', 0], rm: RM.Neon, hardness: 0.3, elec: 1, flags: F_NEON | F_ACIDPROOF, ui: { cat: 'Electric', desc: 'Glows when powered. Make signs with it.' } }),
  D({ key: 'TORCH', name: 'Torch', kind: Kind.Static, color: ['#5a3a1a', '#6a4422'], emit: ['#ff8a2a', 5], rm: RM.Torch, hardness: 0.5, conduct: 0.3, temp0: 700, flags: F_ALWAYSBURN, ui: { cat: 'Energy', desc: 'An endless flame.' } }),
  D({ key: 'CLONE', name: 'Cloner', kind: Kind.Static, color: ['#2a5a5a', '#2f6a6a'], emit: ['#2affd0', 0.25], rm: RM.Clone, hardness: 1, flags: F_ACIDPROOF | F_INDESTRUCT, ui: { cat: 'Special', desc: 'Copies the first thing that touches it, forever.' } }),
  D({ key: 'VOID', name: 'Void', kind: Kind.Static, color: ['#0a0612', '#120a1e'], emit: ['#6a2aff', 0.3], rm: RM.Void, hardness: 1, flags: F_ACIDPROOF | F_INDESTRUCT, ui: { cat: 'Special', desc: 'Deletes anything that touches it.' } }),
  D({ key: 'SEED', name: 'Seed', kind: Kind.Powder, density: 20, color: ['#9a7a3a', '#b08a40'], hardness: 0.05, ignite: 200, burnInto: 'EMPTY', fuel: 10, burnRate: 0.3, burnTemp: 500, spread: 0.3, fall: 0.9, ui: { cat: 'Life', desc: 'Lands on dirt or sand and grows into a tree.' } }),
  D({ key: 'STEM', name: 'Stem', kind: Kind.Static, color: ['#4a8a2a', '#5a9a32'], hardness: 0.3, ignite: 220, burnInto: 'ASH', fuel: 60, burnRate: 0.15, burnTemp: 700, ui: null }),
  D({ key: 'DIRT', name: 'Dirt', kind: Kind.Powder, density: 38, color: ['#5a3c24', '#6a4a2e'], hardness: 0.15, conduct: 0.05, spread: 0.3, fall: 0.9, ui: { cat: 'Powders', desc: 'Soil. Seeds grow in it.' } }),
  D({ key: 'ASH', name: 'Ash', kind: Kind.Powder, density: 6, color: ['#5a5654', '#6e6a66'], hardness: 0.05, conduct: 0.03, spread: 0.25, fall: 0.5, ui: { cat: 'Powders', desc: 'What is left after a fire.' } }),
  D({ key: 'OBSIDIAN', name: 'Obsidian', kind: Kind.Static, color: ['#1a1424', '#2a2038'], rm: RM.Glass, hardness: 0.8, conduct: 0.06, high: [1300, 'LAVA', 0.02], ui: { cat: 'Solids', desc: 'Forms where lava meets water.' } }),
  D({ key: 'MOLTEN_GLASS', name: 'Molten glass', kind: Kind.Liquid, density: 22, color: ['#ffb060', '#ffd080'], emit: ['#ff8a30', 1.6], rm: RM.Molten, conduct: 0.15, heatcap: 2, temp0: 1600, low: [1100, 'GLASS', 0.02], spread: 0.06, fall: 0.7, ui: null }),
  D({ key: 'MOLTEN_METAL', name: 'Molten iron', kind: Kind.Liquid, density: 30, color: ['#ffd070', '#fff0b0'], emit: ['#ffa040', 3], rm: RM.Molten, conduct: 0.4, heatcap: 1.5, temp0: 1700, low: [1250, 'METAL', 0.015], elec: 0.9, spread: 0.3, fall: 1, ui: { cat: 'Liquids', desc: 'Liquid steel. Burns through almost everything.' } }),
  D({ key: 'CRYO', name: 'Liquid N₂', kind: Kind.Liquid, density: 9, color: ['#bfe8ff', '#dff4ff'], vis: 0.45, opacity: 0.03, rm: RM.Water, conduct: 0.4, heatcap: 0.8, temp0: -196, high: [-180, 'FROST', 0.04], spread: 0.95, fall: 1, ui: { cat: 'Liquids', desc: 'At −196° it freezes everything and boils into heavy fog.' } }),
  D({ key: 'FROST', name: 'Cold fog', kind: Kind.Gas, density: 1.6, color: ['#d8f0ff', '#f0fbff'], vis: 0.3, opacity: 0.04, rm: RM.Steam, conduct: 0.3, heatcap: 0.5, temp0: -150, life: [100, 255], lifeRate: 0.3, decayInto: 'EMPTY', spread: 0.7, fall: 0.3, ui: null }),
  D({ key: 'TOXIC', name: 'Acid fumes', kind: Kind.Gas, density: 0.8, color: ['#8ac43a', '#9ad44a'], vis: 0.3, opacity: 0.04, emit: ['#5cff2a', 0.06], conduct: 0.05, life: [100, 255], lifeRate: 0.3, decayInto: 'EMPTY', spread: 0.5, fall: 0.4, ui: { cat: 'Gases', desc: 'Corrosive vapour. Turns back into acid in water.' } }),
  D({ key: 'CLOUD', name: 'Storm cloud', kind: Kind.Gas, density: 0.98, color: ['#8a92a8', '#a4abc0'], vis: 0.5, opacity: 0.012, rm: RM.Cloud, conduct: 0.02, temp0: 5, spread: 0.08, fall: 0.02, flags: F_FLOATY, ui: { cat: 'Gases', desc: 'Drifts and rains. Snows if it is cold.' } }),
  D({ key: 'EMBER', name: 'Ember', kind: Kind.Powder, density: 5, color: ['#ff7a20', '#ffaa40'], emit: ['#ff6a10', 2.5], rm: RM.Ember, hardness: 0.05, conduct: 0.2, temp0: 700, ignite: 1, burnInto: 'ASH', fuel: 60, burnRate: 0.5, burnTemp: 800, spread: 0.2, fall: 0.4, flags: F_ALWAYSBURN, ui: null }),
  D({ key: 'RUST', name: 'Rust', kind: Kind.Static, color: ['#7a3a1a', '#8a4a22'], hardness: 0.3, conduct: 0.1, ui: null }),
];

export const NUM_ELEMENTS = ELEMENTS.length;
export const ID: Record<string, number> = Object.fromEntries(ELEMENTS.map((e, i) => [e.key, i]));
if (NUM_ELEMENTS > 63) throw new Error('too many elements');

// ---- Pairwise reactions -------------------------------------------------------------------
interface Rule { a: string; b: string; ra: string; rb: string; p: number; alt?: [string, string, number]; heat?: number; snd?: Snd }
const KEEP = '_';
const rules: Rule[] = [
  { a: 'WATER', b: 'FIRE', ra: 'STEAM', rb: 'EMPTY', p: 0.5, alt: [KEEP, 'EMPTY', 0.6], snd: Snd.Sizzle },
  { a: 'SALTWATER', b: 'FIRE', ra: 'STEAM', rb: 'EMPTY', p: 0.5, alt: [KEEP, 'EMPTY', 0.6], snd: Snd.Sizzle },
  { a: 'ICE', b: 'FIRE', ra: 'WATER', rb: 'EMPTY', p: 0.2, snd: Snd.Sizzle },
  { a: 'SNOW', b: 'FIRE', ra: 'WATER', rb: 'EMPTY', p: 0.4, snd: Snd.Sizzle },
  { a: 'LAVA', b: 'WATER', ra: 'OBSIDIAN', rb: 'STEAM', p: 0.12, alt: ['STONE', 'STEAM', 0.5], snd: Snd.Sizzle },
  { a: 'LAVA', b: 'SALTWATER', ra: 'OBSIDIAN', rb: 'STEAM', p: 0.12, snd: Snd.Sizzle },
  { a: 'LAVA', b: 'ICE', ra: 'STONE', rb: 'WATER', p: 0.15, snd: Snd.Sizzle },
  { a: 'LAVA', b: 'SNOW', ra: KEEP, rb: 'STEAM', p: 0.4, snd: Snd.Sizzle },
  { a: 'MOLTEN_METAL', b: 'WATER', ra: 'METAL', rb: 'STEAM', p: 0.15, alt: [KEEP, 'STEAM', 0.6], snd: Snd.Sizzle },
  { a: 'MOLTEN_GLASS', b: 'WATER', ra: 'GLASS', rb: 'STEAM', p: 0.15, snd: Snd.Sizzle },
  { a: 'SALT', b: 'WATER', ra: 'EMPTY', rb: 'SALTWATER', p: 0.04 },
  { a: 'PLANT', b: 'WATER', ra: KEEP, rb: 'PLANT', p: 0.012, snd: Snd.Grow },
  { a: 'CRYO', b: 'WATER', ra: 'FROST', rb: 'ICE', p: 0.25, snd: Snd.Freeze },
  { a: 'CRYO', b: 'SALTWATER', ra: 'FROST', rb: 'ICE', p: 0.25, snd: Snd.Freeze },
  { a: 'CRYO', b: 'FIRE', ra: 'FROST', rb: 'EMPTY', p: 0.6, snd: Snd.Sizzle },
  { a: 'CRYO', b: 'LAVA', ra: 'FROST', rb: 'OBSIDIAN', p: 0.3, snd: Snd.Sizzle },
  { a: 'TOXIC', b: 'WATER', ra: 'EMPTY', rb: 'ACID', p: 0.01, snd: Snd.Fizz },
  { a: 'ACID', b: 'WATER', ra: 'WATER', rb: KEEP, p: 0.0015 },
  { a: 'METAL', b: 'WATER', ra: 'RUST', rb: KEEP, p: 0.00015 },
  { a: 'METAL', b: 'SALTWATER', ra: 'RUST', rb: KEEP, p: 0.0015 },
  { a: 'FIRE', b: 'ICE', ra: 'EMPTY', rb: 'WATER', p: 0.15, snd: Snd.Sizzle },
];
// Acid eats most things. Main result: target dissolves; alt: the acid is used up as fumes.
for (const e of ELEMENTS) {
  if (e.kind === Kind.Empty || e.kind === Kind.Gas) continue;
  if ((e.flags ?? 0) & F_ACIDPROOF) continue;
  if (['WATER', 'SALTWATER', 'CRYO', 'LAVA', 'MOLTEN_METAL', 'MOLTEN_GLASS'].includes(e.key)) continue;
  const h = e.hardness ?? 0.2;
  const into = e.key === 'METAL' || e.key === 'COPPER' ? 'HYDROGEN' : 'EMPTY';
  rules.push({ a: 'ACID', b: e.key, ra: KEEP, rb: into, p: 0.22 * (1 - h) + 0.015, alt: ['TOXIC', into, 0.25], snd: Snd.Fizz });
}
// Void eats everything that is not a wall/void/clone.
for (const e of ELEMENTS) {
  if (e.kind === Kind.Empty || ['WALL', 'VOID', 'CLONE'].includes(e.key)) continue;
  rules.push({ a: 'VOID', b: e.key, ra: KEEP, rb: 'EMPTY', p: 0.9 });
}

export function buildReactionTable(): Uint32Array<ArrayBuffer> {
  const N = 64;
  const t = new Uint32Array(N * N * 4);
  const f = new Float32Array(t.buffer);
  const id = (k: string) => (k === KEEP ? 255 : ID[k]);
  const put = (a: number, b: number, ra: number, rb: number, altA: number, altB: number, p: number, altP: number, snd: number, heat: number) => {
    const i = (a * N + b) * 4;
    t[i] = ra | (rb << 8) | (altA << 16) | (altB << 24);
    f[i + 1] = p;
    f[i + 2] = altP;
    t[i + 3] = (snd & 0xff) | ((Math.max(-32767, Math.min(32767, Math.round(heat))) + 32768) << 16);
  };
  for (const r of rules) {
    const a = ID[r.a], b = ID[r.b];
    if (a === undefined || b === undefined) throw new Error('bad rule ' + r.a + '+' + r.b);
    const ra = id(r.ra), rb = id(r.rb);
    const [aa, ab, ap] = r.alt ? [id(r.alt[0]), id(r.alt[1]), r.alt[2]] : [ra, rb, 0];
    put(a, b, ra, rb, aa, ab, r.p, ap, r.snd ?? 0, r.heat ?? 0);
    put(b, a, rb, ra, ab, aa, r.p, ap, r.snd ?? 0, r.heat ?? 0);
  }
  return t;
}

// ---- Props buffer (layout must match struct Props in common.wgsl) ---------------------------
export const PROPS_STRIDE = 40; // 32-bit words
function srgbToLinear(c: number) { return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
export function hexToLinear(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [srgbToLinear(((n >> 16) & 255) / 255), srgbToLinear(((n >> 8) & 255) / 255), srgbToLinear((n & 255) / 255)];
}

export function buildPropsBuffer(): ArrayBuffer {
  const buf = new ArrayBuffer(64 * PROPS_STRIDE * 4);
  const f = new Float32Array(buf), u = new Uint32Array(buf);
  ELEMENTS.forEach((e, i) => {
    const o = i * PROPS_STRIDE;
    const kind = e.kind;
    const ca = hexToLinear(e.color[0]), cb = hexToLinear(e.color[1]);
    const defOpacity = kind === Kind.Empty ? 0 : kind === Kind.Gas ? 0.05 : kind === Kind.Liquid ? 0.15 : 1;
    f.set([...ca, e.vis ?? (kind === Kind.Gas ? 0.5 : 1)], o);
    f.set([...cb, e.opacity ?? defOpacity], o + 4);
    const em = e.emit ? hexToLinear(e.emit[0]).map((c) => c * e.emit![1]) : [0, 0, 0];
    f.set(em, o + 8);
    u[o + 11] = e.rm ?? RM.Default;
    u[o + 12] = kind;
    f[o + 13] = kind === Kind.Static ? 1e9 : e.density ?? 1;
    f[o + 14] = e.conduct ?? 0.08;
    f[o + 15] = e.heatcap ?? 1;
    f[o + 16] = e.high ? e.high[0] : 1e9;
    u[o + 17] = e.high ? ID[e.high[1]] : i;
    f[o + 18] = e.high ? e.high[2] ?? 0.05 : 0;
    f[o + 19] = e.low ? e.low[0] : -1e9;
    u[o + 20] = e.low ? ID[e.low[1]] : i;
    f[o + 21] = e.low ? e.low[2] ?? 0.05 : 0;
    f[o + 22] = e.ignite ?? 0;
    u[o + 23] = e.burnInto ? ID[e.burnInto] : 0;
    u[o + 24] = e.fuel ?? 0;
    f[o + 25] = e.burnRate ?? 0.1;
    f[o + 26] = e.burnTemp ?? 800;
    f[o + 27] = e.explode ?? 0;
    f[o + 28] = e.hardness ?? (kind === Kind.Static ? 0.5 : 0.1);
    f[o + 29] = e.elec ?? 0;
    u[o + 30] = e.life ? e.life[0] : 0;
    u[o + 31] = e.life ? e.life[1] : 0;
    f[o + 32] = e.lifeRate ?? 1;
    u[o + 33] = e.decayInto ? ID[e.decayInto] : 0;
    f[o + 34] = e.spread ?? 0.5;
    f[o + 35] = e.fall ?? 1;
    f[o + 36] = e.temp0 ?? 20;
    u[o + 37] = e.flags ?? 0;
  });
  // Slot 63 = out-of-bounds boundary: behaves like an indestructible wall.
  const o = 63 * PROPS_STRIDE;
  u[o + 12] = Kind.Static; f[o + 13] = 1e9; f[o + 14] = 0; f[o + 15] = 1; f[o + 16] = 1e9; u[o + 17] = 63; f[o + 19] = -1e9; u[o + 20] = 63;
  f[o + 28] = 1; u[o + 37] = F_ACIDPROOF | F_INDESTRUCT; f[o + 7] = 1;
  return buf;
}

export function wgslConstants(): string {
  const lines = ELEMENTS.map((e, i) => `const E_${e.key}: u32 = ${i}u;`);
  lines.push(`const E_BOUND: u32 = 63u;`, `const NUM_ELEMENTS: u32 = ${NUM_ELEMENTS}u;`);
  lines.push(`const K_EMPTY: u32 = 0u; const K_STATIC: u32 = 1u; const K_POWDER: u32 = 2u; const K_LIQUID: u32 = 3u; const K_GAS: u32 = 4u;`);
  lines.push(`const F_ACIDPROOF: u32 = ${F_ACIDPROOF}u; const F_INDESTRUCT: u32 = ${F_INDESTRUCT}u; const F_NEON: u32 = ${F_NEON}u; const F_ALWAYSBURN: u32 = ${F_ALWAYSBURN}u; const F_FLOATY: u32 = ${F_FLOATY}u;`);
  const snd = ['NONE', 'SIZZLE', 'FIZZ', 'CRACKLE', 'BOOM', 'ZAP', 'SPLASH', 'FREEZE', 'GROW', 'POUR', 'FLOW', 'THUNDER', 'GLASS', 'HISS'];
  snd.forEach((s, i) => lines.push(`const S_${s}: u32 = ${i}u;`));
  lines.push(`const SND_COUNT: u32 = ${SND_COUNT}u;`);
  const rms = ['DEFAULT', 'FIRE', 'LAVA', 'WATER', 'NEON', 'EMBER', 'GLASS', 'METAL', 'PLANT', 'CLOUD', 'SMOKE', 'STEAM', 'ACID', 'MOLTEN', 'BATTERY', 'TORCH', 'ICE', 'CLONE', 'VOID'];
  rms.forEach((s, i) => lines.push(`const RM_${s}: u32 = ${i}u;`));
  return lines.join('\n') + '\n';
}

export function uiElements() {
  return ELEMENTS.map((e, i) => ({ id: i, ...e })).filter((e) => e.ui);
}
