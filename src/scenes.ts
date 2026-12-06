// Hand-designed showcase scenes. Each builds a grid procedurally (resolution independent) and
// may run a timeline of scripted cues, used both by the attract mode and when picked by hand.
import { fbm1, Grid } from './grid';
import type { SimSettings } from './sim';

export interface ScriptApi {
  blast(x: number, y: number, power: number): void;
  bolt(sx: number, sy: number, tx: number, ty: number, intensity?: number): void;
  paint(x: number, y: number, r: number, key: string, prob?: number, x2?: number, y2?: number): void;
  heat(x: number, y: number, r: number, amount: number): void;
  spark(x: number, y: number, r: number): void;
  launch(x: number, y: number, r: number, vx: number, vy: number, spread: number, prob?: number): void;
}

export interface Cue { t: number; run: (api: ScriptApi) => void }

export interface Scene {
  id: string;
  name: string;
  tagline: string;
  look: string;
  settings?: Partial<SimSettings>;
  storm?: { min: number; max: number; targets?: [number, number][] };
  duration: number; // attract-mode length (s)
  build(W: number, H: number): { grid: Grid; cues: Cue[] };
}

const S = (W: number, H: number) => Math.min(W / 1024, H / 640);

function cloudBank(g: Grid, W: number, H: number, y0: number, y1: number, density: number) {
  const r = g.rnd;
  const n = Math.floor((W / 60) * density);
  for (let i = 0; i < n; i++) {
    const cx = r() * W;
    const cy = y0 + r() * (y1 - y0);
    const rad = (14 + r() * 30) * S(W, H);
    for (let k = 0; k < 5; k++) g.circle(cx + (r() - 0.5) * rad * 2.2, cy + (r() - 0.5) * rad * 0.6, rad * (0.5 + r() * 0.5), 'CLOUD', 0.85);
  }
}

// ------------------------------------------------------------------------------------ scenes
const storm: Scene = {
  id: 'storm',
  name: 'Thunderstorm',
  tagline: 'Lightning finds the tallest thing on the hill.',
  look: 'storm',
  settings: { rain: 0, ambient: 12, breeze: 0.25 },
  duration: 30,
  build(W, H) {
    const g = new Grid(W, H, 12, 7);
    const s = S(W, H);
    const n = fbm1(11);
    const pondL = W * 0.56, pondR = W * 0.78;
    const ground = (x: number) => {
      let y = H * 0.7 + (n(x / (180 * s)) - 0.5) * H * 0.22;
      if (x > pondL && x < pondR) {
        const t = (x - pondL) / (pondR - pondL);
        y += Math.sin(t * Math.PI) * 70 * s;
      }
      return y;
    };
    g.fillColumns(ground, (_x, _y, d) => (d < 2 ? 'PLANT' : d < 18 * s ? 'DIRT' : 'STONE'));
    // pond
    const pondLevel = Math.min(ground(pondL), ground(pondR)) + 6 * s;
    g.flood(pondL, pondR, pondLevel, 'WATER');
    // trees
    const targets: [number, number][] = [];
    let tallest = { x: 0, y: H, h: 0 };
    for (let x = 40 * s; x < W - 30 * s; x += (40 + g.rnd() * 70) * s) {
      if (x > pondL - 20 * s && x < pondR + 20 * s) continue;
      const gy = Math.floor(ground(x)) - 1;
      const h = (45 + g.rnd() * 60) * s;
      g.tree(x, gy, h, (9 + g.rnd() * 7) * s);
      targets.push([x, gy - h]);
      if (gy - h < tallest.y) tallest = { x, y: gy - h, h };
    }
    // lightning rod on the right hill, wired down into the pond
    const rx = pondR + 40 * s;
    const ry = Math.floor(ground(rx));
    g.rect(rx, ry - 90 * s, rx + 3 * s, ry, 'METAL');
    g.line(rx, ry + 2, pondR - 15 * s, pondLevel + 20 * s, 3 * s, 'COPPER');
    targets.push([rx + 1, ry - 90 * s]);
    cloudBank(g, W, H, H * 0.02, H * 0.16, 1.4);
    return {
      grid: g,
      cues: [
        { t: 2.2, run: (a) => a.bolt(tallest.x + 30 * s, 0, tallest.x, tallest.y, 1.2) },
        { t: 9, run: (a) => a.bolt(rx - 40 * s, 0, rx + 1, ry - 92 * s, 1.1) },
        { t: 15, run: (a) => a.bolt(W * 0.2, 0, W * 0.25, H * 0.6, 1) },
      ],
    };
  },
  storm: { min: 3.5, max: 8 },
};

const thermite: Scene = {
  id: 'thermite',
  name: 'Thermite',
  tagline: 'Burns at 2900°. Steel does not stand a chance.',
  look: 'lab',
  duration: 30,
  build(W, H) {
    const g = new Grid(W, H, 20, 3);
    const s = S(W, H);
    const floor = H - 40 * s;
    g.rect(0, floor, W, H, 'WALL');
    const cx = W * 0.5;
    // glass tank of water
    const tw = 260 * s, th = 120 * s;
    const tx0 = cx - tw / 2, tx1 = cx + tw / 2;
    g.rect(tx0 - 6 * s, floor - th, tx0, floor, 'GLASS');
    g.rect(tx1, floor - th, tx1 + 6 * s, floor, 'GLASS');
    g.rect(tx0, floor - th * 0.75, tx1, floor, 'WATER');
    // stone pillars + steel plate
    const py = floor - th - 70 * s;
    g.rect(tx0 - 60 * s, py, tx0 - 20 * s, floor, 'STONE');
    g.rect(tx1 + 20 * s, py, tx1 + 60 * s, floor, 'STONE');
    g.rect(tx0 - 70 * s, py - 10 * s, tx1 + 70 * s, py, 'METAL');
    // thermite mound
    for (let i = 0; i < 70 * s; i++) {
      const w = (140 - i * 1.6 / s) * s;
      if (w <= 0) break;
      g.rect(cx - w / 2, py - 10 * s - i - 1, cx + w / 2, py - 10 * s - i, 'THERMITE');
    }
    // a second, smaller experiment: ice block next to the tank
    g.rect(tx1 + 120 * s, floor - 70 * s, tx1 + 190 * s, floor, 'ICE');
    g.rect(tx0 - 190 * s, floor - 50 * s, tx0 - 120 * s, floor, 'SAND');
    const top = py - 10 * s - 55 * s;
    return {
      grid: g,
      cues: [
        { t: 1.5, run: (a) => a.heat(cx, top, 10 * s, 900) },
        { t: 1.6, run: (a) => a.paint(cx, top - 4 * s, 4 * s, 'FIRE', 1) },
        { t: 2.0, run: (a) => a.heat(cx, top, 12 * s, 900) },
      ],
    };
  },
};

const volcano: Scene = {
  id: 'volcano',
  name: 'Volcano',
  tagline: 'Pressure builds under the crust.',
  look: 'dusk',
  settings: { ambient: 18, breeze: 0.15 },
  duration: 32,
  build(W, H) {
    const g = new Grid(W, H, 18, 5);
    const s = S(W, H);
    const n = fbm1(4);
    const cx = W * 0.42;
    const sea = W * 0.74;
    const peak = H * 0.3;
    const ground = (x: number) => {
      const d = Math.abs(x - cx) / (W * 0.36);
      let y = peak + Math.pow(d, 1.25) * (H * 0.55) + (n(x / 60) - 0.5) * 18 * s;
      if (Math.abs(x - cx) < 18 * s) y = peak + 16 * s; // crater
      if (x > sea) y = Math.max(y, H * 0.78 + (x - sea) * 0.05);
      return Math.min(y, H * 0.93);
    };
    g.fillColumns(ground, (x, _y, d) => (d < 2 && x < sea ? 'PLANT' : d < 10 * s ? 'DIRT' : 'STONE'));
    // magma chamber + vent
    g.circle(cx, H * 0.78, 70 * s, 'LAVA');
    g.rect(cx - 10 * s, peak + 16 * s, cx + 10 * s, H * 0.75, 'LAVA');
    g.rect(cx - 12 * s, peak + 12 * s, cx + 12 * s, peak + 17 * s, 'STONE');
    // ocean
    g.flood(sea - 10 * s, W, H * 0.72, 'WATER');
    g.rect(W - 4, 0, W, H, 'WALL');
    // forest on the slopes
    for (let x = cx - W * 0.33; x < sea - 20 * s; x += (28 + g.rnd() * 40) * s) {
      if (Math.abs(x - cx) < 60 * s) continue;
      const gy = Math.floor(ground(x)) - 1;
      g.tree(x, gy, (25 + g.rnd() * 30) * s, (6 + g.rnd() * 4) * s);
    }
    cloudBank(g, W, H, H * 0.03, H * 0.1, 0.5);
    const chamberTop = H * 0.78 - 60 * s;
    const cues: Cue[] = [
      { t: 2.4, run: (a) => a.blast(cx, peak + 22 * s, 12) },
      { t: 2.5, run: (a) => a.blast(cx, chamberTop, 14) },
    ];
    // eruption: pulses of lava fountaining out of the vent, refilled from the chamber
    for (let t = 2.6; t < 16; t += 1 / 30) {
      const pulse = 0.55 + 0.45 * Math.sin(t * 2.3) * Math.sin(t * 0.7 + 1);
      const v = (7.5 + 5.5 * pulse) * Math.sqrt(s);
      cues.push({ t, run: (a) => a.launch(cx, peak + 18 * s, 13 * s, 0, -v, 5.5 * Math.sqrt(s), 0.85) });
      cues.push({ t: t + 0.01, run: (a) => a.paint(cx, peak + 30 * s, 10 * s, 'LAVA', 1, cx, H * 0.7) });
    }
    cues.push({ t: 9, run: (a) => a.blast(cx, peak + 30 * s, 10) });
    return { grid: g, cues };
  },
};

const grid: Scene = {
  id: 'power',
  name: 'Power Grid',
  tagline: 'Current flows, water splits, hydrogen waits for a spark.',
  look: 'lab',
  duration: 32,
  build(W, H) {
    const g = new Grid(W, H, 20, 9);
    const s = S(W, H);
    const floor = H - 30 * s;
    g.rect(0, floor, W, H, 'WALL');
    // battery
    const bx = 50 * s, by = floor - 120 * s;
    g.rect(bx, by, bx + 40 * s, floor, 'BATTERY');
    // bus wire up to the neon sign
    const sc = Math.max(2, Math.round(5 * s));
    const text = 'CHEM LAB';
    const tw = g.textWidth(text, sc);
    const sx = (W - tw) / 2, sy = H * 0.12;
    g.text(text, sx, sy, sc, 'NEON');
    const busY = sy + 7 * sc + 4 * s;
    g.rect(sx - 10 * s, busY, sx + tw + 4 * s, busY + 3 * s, 'COPPER');
    // connect each glyph column bottom to the bus with short stubs
    for (let x = sx; x < sx + tw; x += 1) {
      if (g.get(x, sy + 7 * sc - 1) === g.get(sx, sy) || g.get(x, sy + 7 * sc - 1) > 0) g.rect(x, sy + 7 * sc, x + 1, busY, 'COPPER');
    }
    g.rect(bx + 15 * s, busY, sx - 10 * s, busY + 3 * s, 'COPPER');
    g.rect(bx + 15 * s, busY, bx + 18 * s, by, 'COPPER');
    // electrolysis tank (salt water) with copper electrodes, glass dome above collecting hydrogen
    const t0 = W * 0.3, t1 = W * 0.52, ty = floor - 140 * s;
    g.rect(t0 - 5 * s, ty, t0, floor, 'GLASS');
    g.rect(t1, ty, t1 + 5 * s, floor, 'GLASS');
    g.rect(t0, ty + 20 * s, t1, floor, 'SALTWATER');
    g.rect(bx + 40 * s, floor - 60 * s, t0 + 30 * s, floor - 57 * s, 'COPPER');
    g.rect(t0 + 27 * s, floor - 60 * s, t0 + 30 * s, floor - 10 * s, 'COPPER');
    // dome
    const dcx = (t0 + t1) / 2, dr = (t1 - t0) / 2 + 5 * s;
    for (let a = 0; a <= Math.PI; a += 0.004) g.rect(dcx + Math.cos(a) * dr, ty - Math.sin(a) * dr * 0.7, dcx + Math.cos(a) * dr + 4 * s, ty - Math.sin(a) * dr * 0.7 + 4 * s, 'GLASS');
    // torch on a shelf near a small gap at the dome top
    g.rect(dcx - 3 * s, ty - dr * 0.7 - 5 * s, dcx + 3 * s, ty - dr * 0.7 + 4 * s, 'EMPTY');
    // C4 demolition: wire with a gap (switch) leading to charges under a brick wall
    const c0 = W * 0.7;
    g.rect(c0, floor - 160 * s, c0 + 30 * s, floor, 'STONE');
    g.rect(c0 + 30 * s, floor - 160 * s, c0 + 60 * s, floor, 'STONE');
    g.rect(c0 + 22 * s, floor - 20 * s, c0 + 38 * s, floor - 4 * s, 'C4');
    g.rect(t1 + 5 * s, floor - 12 * s, c0 - 40 * s, floor - 9 * s, 'COPPER');
    g.rect(c0 - 30 * s, floor - 12 * s, c0 + 22 * s, floor - 9 * s, 'COPPER');
    g.rect(t1 + 5 * s, floor - 140 * s, t1 + 8 * s, floor - 9 * s, 'COPPER');
    g.rect(t1 + 5 * s, floor - 143 * s, t1 + 40 * s, floor - 140 * s, 'COPPER');
    // sand bags + water barrel to make the blast messy
    g.rect(c0 + 70 * s, floor - 60 * s, c0 + 120 * s, floor, 'SAND');
    g.rect(c0 + 140 * s, floor - 90 * s, c0 + 200 * s, floor, 'WATER');
    g.rect(c0 + 135 * s, floor - 90 * s, c0 + 140 * s, floor, 'GLASS');
    g.rect(c0 + 200 * s, floor - 90 * s, c0 + 205 * s, floor, 'GLASS');
    return {
      grid: g,
      cues: [
        { t: 13, run: (a) => a.paint(dcx, ty - dr * 0.7 - 10 * s, 3 * s, 'FIRE', 1) },
        { t: 13.2, run: (a) => a.heat(dcx, ty - dr * 0.7, 6 * s, 600) },
        { t: 20, run: (a) => a.paint(c0 - 40 * s, floor - 11 * s, 3 * s, 'COPPER', 1, c0 - 30 * s, floor - 11 * s) },
      ],
    };
  },
};

const cave: Scene = {
  id: 'cave',
  name: 'Ember Cave',
  tagline: 'One spark in the dark.',
  look: 'cave',
  duration: 30,
  build(W, H) {
    const g = new Grid(W, H, 16, 21);
    const s = S(W, H);
    // carve a cave: start solid, cut tunnels with noise
    g.rect(0, 0, W, H, 'STONE');
    const top = fbm1(31), bot = fbm1(32);
    for (let x = 0; x < W; x++) {
      const yt = H * 0.18 + (top(x / (120 * s)) - 0.5) * H * 0.25;
      const yb = H * 0.78 + (bot(x / (100 * s)) - 0.5) * H * 0.18;
      for (let y = Math.floor(yt); y < yb; y++) g.set(x, y, 'EMPTY');
    }
    // pillars and ledges
    for (let i = 0; i < 6; i++) {
      const x = (0.12 + i * 0.16) * W + (g.rnd() - 0.5) * 30 * s;
      g.circle(x, H * (0.45 + g.rnd() * 0.15), (14 + g.rnd() * 16) * s, 'STONE');
    }
    // underground lake on the right, oil seep in the middle, gunpowder vein, lava pocket
    const floorAt = (x: number) => { for (let y = 0; y < H; y++) if (g.get(x, y) === 0 && g.get(x, y + 1) !== 0 && y > H * 0.5) return y; return H * 0.8; };
    g.flood(W * 0.72, W * 0.98, H * 0.66, 'WATER');
    g.flood(W * 0.38, W * 0.55, H * 0.7, 'OIL');
    const lx = W * 0.47, ly = H * 0.92;
    g.circle(lx, ly, 26 * s, 'LAVA');
    g.line(W * 0.5, floorAt(W * 0.5) + 2, lx, ly - 20 * s, 4 * s, 'GUNPOWDER');
    g.line(W * 0.55, floorAt(W * 0.55) + 3, W * 0.68, H * 0.86, 4 * s, 'GUNPOWDER');
    // glass crystals
    for (let i = 0; i < 18; i++) {
      const x = g.rnd() * W;
      const y = floorAt(x);
      const h = (6 + g.rnd() * 14) * s;
      g.line(x, y, x + (g.rnd() - 0.5) * 8 * s, y - h, 2.5 * s, 'GLASS');
    }
    // torches on the walls
    const torches: [number, number][] = [];
    for (let i = 0; i < 4; i++) {
      const x = W * (0.08 + i * 0.2);
      const y = floorAt(x) - 30 * s;
      g.rect(x - 2 * s, y, x + 2 * s, y + 12 * s, 'WOOD');
      g.rect(x - 2 * s, y - 3 * s, x + 2 * s, y, 'TORCH');
      torches.push([x, y]);
    }
    // wooden scaffolding + coal-like dirt mounds
    const wx = W * 0.3;
    const wy = floorAt(wx);
    g.rect(wx - 30 * s, wy - 50 * s, wx - 26 * s, wy, 'WOOD');
    g.rect(wx + 26 * s, wy - 50 * s, wx + 30 * s, wy, 'WOOD');
    g.rect(wx - 34 * s, wy - 54 * s, wx + 34 * s, wy - 50 * s, 'WOOD');
    g.rect(wx - 20 * s, wy - 70 * s, wx + 20 * s, wy - 54 * s, 'SAND');
    const oilX = W * 0.465;
    return {
      grid: g,
      cues: [
        { t: 3, run: (a) => a.paint(oilX, H * 0.3, 2 * s, 'EMBER', 1) },
        { t: 3.4, run: (a) => a.paint(oilX + 8 * s, H * 0.32, 2 * s, 'EMBER', 1) },
        { t: 4, run: (a) => a.heat(oilX, floorAt(oilX), 6 * s, 400) },
      ],
    };
  },
};

const sandbox: Scene = {
  id: 'sandbox',
  name: 'Empty Lab',
  tagline: 'Your bench. Paint something.',
  look: 'lab',
  duration: 20,
  build(W, H) {
    const g = new Grid(W, H, 20, 1);
    const s = S(W, H);
    g.rect(0, H - 24 * s, W, H, 'WALL');
    return { grid: g, cues: [] };
  },
};

const frost: Scene = {
  id: 'frost',
  name: 'Fire & Ice',
  tagline: 'Liquid nitrogen meets a river of lava.',
  look: 'night',
  settings: { ambient: -4 },
  duration: 28,
  build(W, H) {
    const g = new Grid(W, H, -4, 13);
    const s = S(W, H);
    const n = fbm1(77);
    const ground = (x: number) => H * 0.8 + (n(x / (150 * s)) - 0.5) * H * 0.12;
    g.fillColumns(ground, (_x, _y, d) => (d < 4 * s ? 'SNOW' : d < 12 * s ? 'ICE' : 'STONE'));
    // frozen lake
    g.flood(W * 0.1, W * 0.45, ground(W * 0.28) + 3, 'ICE');
    // lava fall from a cliff on the right
    g.rect(W * 0.78, H * 0.25, W, H * 0.8, 'STONE');
    g.rect(W * 0.86, H * 0.12, W, H * 0.25, 'LAVA');
    g.rect(W * 0.84, H * 0.08, W * 0.86, H * 0.25, 'STONE');
    g.rect(W * 0.86, H * 0.08, W, H * 0.1, 'STONE');
    g.rect(W * 0.84, H * 0.16, W * 0.86, H * 0.22, 'EMPTY');
    // a tank of liquid nitrogen on the left
    g.rect(W * 0.05, H * 0.45, W * 0.06, H * 0.62, 'GLASS');
    g.rect(W * 0.2, H * 0.45, W * 0.21, H * 0.62, 'GLASS');
    g.rect(W * 0.05, H * 0.62, W * 0.21, H * 0.63, 'GLASS');
    g.rect(W * 0.06, H * 0.48, W * 0.2, H * 0.62, 'CRYO');
    for (let x = W * 0.5; x < W * 0.75; x += 45 * s) g.tree(x, Math.floor(ground(x)) - 1, (30 + g.rnd() * 30) * s, 8 * s);
    cloudBank(g, W, H, H * 0.02, H * 0.07, 0.25);
    return {
      grid: g,
      cues: [
        { t: 6, run: (a) => a.paint(W * 0.205, H * 0.5, 4 * s, 'EMPTY', 1, W * 0.205, H * 0.6) },
        { t: 6.1, run: (a) => a.blast(W * 0.205, H * 0.55, 4) },
      ],
    };
  },
};

export const SCENES: Scene[] = [storm, volcano, thermite, grid, cave, frost, sandbox];
export const ATTRACT_ORDER = ['storm', 'volcano', 'thermite', 'power', 'cave', 'frost'];
export function sceneById(id: string) { return SCENES.find((s) => s.id === id) ?? SCENES[0]; }
