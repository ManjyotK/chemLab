// CPU-side grid builder used by scenes. Produces the packed cell buffer uploaded to the GPU.
import { ELEMENTS, ID } from './elements';

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Grid {
  readonly data: Uint32Array<ArrayBuffer>;
  private f: Float32Array;
  readonly rnd: () => number;
  constructor(readonly W: number, readonly H: number, readonly ambient = 20, seed = 1) {
    this.data = new Uint32Array(W * H * 2);
    this.f = new Float32Array(this.data.buffer);
    this.rnd = mulberry32(seed);
    for (let i = 0; i < W * H; i++) this.f[i * 2 + 1] = ambient;
  }
  inb(x: number, y: number) { return x >= 0 && y >= 0 && x < this.W && y < this.H; }
  set(x: number, y: number, key: string, T?: number, life?: number, flags = 0) {
    x = Math.floor(x); y = Math.floor(y);
    if (!this.inb(x, y)) return;
    const e = ID[key];
    const i = (y * this.W + x) * 2;
    if (e === 0) { this.data[i] = 0; this.f[i + 1] = T ?? this.ambient; return; }
    const def = ELEMENTS[e];
    let l = life ?? 0;
    if (life === undefined && def.life) l = def.life[0] + Math.floor(this.rnd() * (def.life[1] - def.life[0]));
    if (key === 'EMBER') { flags |= 1; l = def.fuel ?? 60; }
    const seed = Math.floor(this.rnd() * 256);
    this.data[i] = (e & 255) | (seed << 8) | ((l & 255) << 16) | ((flags & 255) << 24);
    this.f[i + 1] = T ?? def.temp0 ?? this.ambient;
  }
  get(x: number, y: number): number {
    if (!this.inb(x, y)) return -1;
    return this.data[(Math.floor(y) * this.W + Math.floor(x)) * 2] & 255;
  }
  isEmpty(x: number, y: number) { return this.get(x, y) === 0; }
  rect(x0: number, y0: number, x1: number, y1: number, key: string, prob = 1, T?: number) {
    for (let y = Math.floor(y0); y < y1; y++) for (let x = Math.floor(x0); x < x1; x++) if (prob >= 1 || this.rnd() < prob) this.set(x, y, key, T);
  }
  circle(cx: number, cy: number, r: number, key: string, prob = 1, T?: number) {
    for (let y = Math.floor(cy - r); y <= cy + r; y++) for (let x = Math.floor(cx - r); x <= cx + r; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r && (prob >= 1 || this.rnd() < prob)) this.set(x, y, key, T);
    }
  }
  line(x0: number, y0: number, x1: number, y1: number, thick: number, key: string, T?: number) {
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      this.circle(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, thick / 2, key, 1, T);
    }
  }
  /** Fill each column from height[x] down to the bottom (or to `until`). */
  fillColumns(height: (x: number) => number, key: string | ((x: number, y: number, depth: number) => string), until = this.H) {
    for (let x = 0; x < this.W; x++) {
      const h = Math.max(0, Math.floor(height(x)));
      for (let y = h; y < until; y++) this.set(x, y, typeof key === 'string' ? key : key(x, y, y - h));
    }
  }
  /** Replace only cells that are currently empty. */
  fillEmpty(x0: number, y0: number, x1: number, y1: number, key: string, prob = 1) {
    for (let y = Math.floor(y0); y < y1; y++) for (let x = Math.floor(x0); x < x1; x++) if (this.isEmpty(x, y) && (prob >= 1 || this.rnd() < prob)) this.set(x, y, key);
  }
  /** Flood a basin: fills empty cells below `level` that are enclosed, scanning columns from the surface. */
  flood(x0: number, x1: number, level: number, key: string) {
    for (let x = Math.floor(x0); x < x1; x++) {
      for (let y = Math.floor(level); y < this.H; y++) {
        if (!this.isEmpty(x, y)) break;
        this.set(x, y, key);
      }
    }
  }
  tree(x: number, groundY: number, height: number, canopy: number) {
    const r = this.rnd;
    let cx = x;
    for (let i = 0; i < height; i++) {
      const y = groundY - i;
      const w = i < height * 0.3 ? 3 : 2;
      for (let k = 0; k < w; k++) this.set(Math.round(cx) + k - 1, y, 'WOOD');
      if (i > height * 0.4 && r() < 0.08) {
        const dir = r() < 0.5 ? -1 : 1;
        const len = 4 + r() * canopy * 0.6;
        for (let k = 0; k < len; k++) this.set(Math.round(cx + dir * k), y - k * 0.6, 'WOOD');
        this.blob(cx + dir * len, y - len * 0.6, canopy * 0.55, 'PLANT');
      }
      cx += (r() - 0.5) * 0.4;
    }
    this.blob(cx, groundY - height, canopy, 'PLANT');
  }
  blob(cx: number, cy: number, r: number, key: string) {
    for (let y = Math.floor(cy - r); y <= cy + r; y++) for (let x = Math.floor(cx - r * 1.3); x <= cx + r * 1.3; x++) {
      const d = Math.hypot((x - cx) / 1.3, y - cy) + (this.rnd() - 0.5) * r * 0.5;
      if (d < r && this.isEmpty(x, y)) this.set(x, y, key);
    }
  }
  text(str: string, x: number, y: number, scale: number, key: string) {
    let cx = x;
    for (const ch of str.toUpperCase()) {
      const g = FONT[ch];
      if (g) {
        for (let row = 0; row < 7; row++) for (let col = 0; col < 5; col++) {
          if (g[row][col] === '#') this.rect(cx + col * scale, y + row * scale, cx + (col + 1) * scale, y + (row + 1) * scale, key);
        }
      }
      cx += 6 * scale;
    }
  }
  textWidth(str: string, scale: number) { return str.length * 6 * scale - scale; }
}

// value noise 1D for terrain
export function noise1(seed: number) {
  const r = mulberry32(seed);
  const pts = Array.from({ length: 512 }, () => r());
  return (x: number) => {
    const i = Math.floor(x), f = x - i;
    const a = pts[((i % 512) + 512) % 512], b = pts[(((i + 1) % 512) + 512) % 512];
    const u = f * f * (3 - 2 * f);
    return a + (b - a) * u;
  };
}
export function fbm1(seed: number) {
  const n = [noise1(seed), noise1(seed + 1), noise1(seed + 2), noise1(seed + 3)];
  return (x: number) => n[0](x) * 0.5 + n[1](x * 2) * 0.25 + n[2](x * 4) * 0.15 + n[3](x * 8) * 0.1;
}

const FONT: Record<string, string[]> = {
  A: [' ### ', '#   #', '#   #', '#####', '#   #', '#   #', '#   #'],
  B: ['#### ', '#   #', '#   #', '#### ', '#   #', '#   #', '#### '],
  C: [' ####', '#    ', '#    ', '#    ', '#    ', '#    ', ' ####'],
  D: ['#### ', '#   #', '#   #', '#   #', '#   #', '#   #', '#### '],
  E: ['#####', '#    ', '#    ', '#### ', '#    ', '#    ', '#####'],
  H: ['#   #', '#   #', '#   #', '#####', '#   #', '#   #', '#   #'],
  I: ['#####', '  #  ', '  #  ', '  #  ', '  #  ', '  #  ', '#####'],
  L: ['#    ', '#    ', '#    ', '#    ', '#    ', '#    ', '#####'],
  M: ['#   #', '## ##', '# # #', '#   #', '#   #', '#   #', '#   #'],
  N: ['#   #', '##  #', '# # #', '#  ##', '#   #', '#   #', '#   #'],
  O: [' ### ', '#   #', '#   #', '#   #', '#   #', '#   #', ' ### '],
  P: ['#### ', '#   #', '#   #', '#### ', '#    ', '#    ', '#    '],
  R: ['#### ', '#   #', '#   #', '#### ', '# #  ', '#  # ', '#   #'],
  S: [' ####', '#    ', '#    ', ' ### ', '    #', '    #', '#### '],
  T: ['#####', '  #  ', '  #  ', '  #  ', '  #  ', '  #  ', '  #  '],
  U: ['#   #', '#   #', '#   #', '#   #', '#   #', '#   #', ' ### '],
  V: ['#   #', '#   #', '#   #', '#   #', '#   #', ' # # ', '  #  '],
  W: ['#   #', '#   #', '#   #', '#   #', '# # #', '## ##', '#   #'],
  Y: ['#   #', '#   #', ' # # ', '  #  ', '  #  ', '  #  ', '  #  '],
  K: ['#   #', '#  # ', '# #  ', '##   ', '# #  ', '#  # ', '#   #'],
  G: [' ####', '#    ', '#    ', '#  ##', '#   #', '#   #', ' ####'],
  F: ['#####', '#    ', '#    ', '#### ', '#    ', '#    ', '#    '],
  X: ['#   #', '#   #', ' # # ', '  #  ', ' # # ', '#   #', '#   #'],
  Z: ['#####', '    #', '   # ', '  #  ', ' #   ', '#    ', '#####'],
  J: ['    #', '    #', '    #', '    #', '#   #', '#   #', ' ### '],
  Q: [' ### ', '#   #', '#   #', '#   #', '# # #', '#  # ', ' ## #'],
  '!': ['  #  ', '  #  ', '  #  ', '  #  ', '  #  ', '     ', '  #  '],
  ' ': ['     ', '     ', '     ', '     ', '     ', '     ', '     '],
};
