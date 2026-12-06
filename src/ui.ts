import type { App, ToolId } from './main';
import { SIZES } from './main';
import { ELEMENTS, ID, uiElements } from './elements';
import { LOOKS } from './render';
import { SCENES, Scene } from './scenes';

const CATS = ['Powders', 'Liquids', 'Gases', 'Solids', 'Energy', 'Explosive', 'Electric', 'Life', 'Special'];
const TOOLS: { id: ToolId; label: string; key: string; icon: string; desc: string }[] = [
  { id: 'brush', label: 'Brush', key: 'B', icon: 'M4 20c3 0 5-2 5-5l9-9-3-3-9 9c-3 0-5 2-5 5 0 1 1 3 3 3z', desc: 'Paint the selected element. Hold Shift to replace what is there.' },
  { id: 'erase', label: 'Erase', key: 'E', icon: 'M16 3l5 5-11 11H5l-2-2 13-14zM9 19h11', desc: 'Remove anything (right mouse button always erases).' },
  { id: 'heat', label: 'Heat', key: 'Q', icon: 'M12 2c2 4 6 6 6 11a6 6 0 0 1-12 0c0-3 2-5 3-7 1 2 2 3 3 3 0-3-1-5 0-7z', desc: 'Pump heat in. Melt, boil, ignite.' },
  { id: 'cool', label: 'Freeze', key: 'Z', icon: 'M12 2v20M3 7l18 10M21 7L3 17M9 4l3 3 3-3M9 20l3-3 3 3', desc: 'Pull heat out. Freeze water, solidify lava.' },
  { id: 'spark', label: 'Spark', key: 'X', icon: 'M13 2L4 14h7l-1 8 9-12h-7l1-8z', desc: 'Inject electricity into conductors and set off charges.' },
  { id: 'lightning', label: 'Lightning', key: 'V', icon: 'M7 2h9l-4 7h6L8 22l3-9H6l1-11z', desc: 'Call a lightning strike down on the cursor.' },
  { id: 'blast', label: 'Blast', key: 'J', icon: 'M12 1l2 6 6-3-3 6 6 2-6 2 3 6-6-3-2 6-2-6-6 3 3-6-6-2 6-2-3-6 6 3z', desc: 'Detonate an explosion. Brush size sets the power.' },
  { id: 'wind', label: 'Wind', key: 'K', icon: 'M3 8h11a3 3 0 1 0-3-3M3 12h16a3 3 0 1 1-3 3M3 16h8', desc: 'Drag to push air. Blows smoke, fans flames.' },
];
const QUICK = ['SAND', 'WATER', 'FIRE', 'WOOD', 'OIL', 'ACID', 'LAVA', 'GUNPOWDER', 'METAL', 'PLANT'];
const LOOK_NAMES: Record<string, string> = { night: 'Night', storm: 'Storm', dusk: 'Dusk', day: 'Day', cave: 'Cave', lab: 'Lab' };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, html?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html !== undefined) e.innerHTML = html;
  return e;
}
const svg = (d: string) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
const fmt = (n: number) => (n >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(Math.round(n)));

export class UI {
  private root = document.getElementById('ui')!;
  private elButtons = new Map<number, HTMLButtonElement>();
  private toolButtons = new Map<ToolId, HTMLButtonElement>();
  private toggles: Record<string, HTMLButtonElement> = {};
  private lookButtons = new Map<string, HTMLButtonElement>();
  private sceneButtons = new Map<string, HTMLButtonElement>();
  private sizeButtons = new Map<string, HTMLButtonElement>();
  private hud = el('div', 'hud panel');
  private hint = el('div', 'hint');
  private caption = el('div', 'caption');
  private title = el('div', 'title');
  private cursor = el('div', 'cursor');
  private brushSlider!: HTMLInputElement;
  private brushLabel!: HTMLSpanElement;
  private hidden = false;
  private hudT = 0;
  private captionT = 0;
  private hintText = '';

  constructor(private app: App) {
    this.build();
    this.sync();
  }

  private build() {
    const r = this.root;
    // ---- palette
    const pal = el('div', 'palette panel');
    pal.appendChild(el('div', 'brand', '<span class="logo">chem</span><span class="logo2">LAB</span>'));
    const list = uiElements();
    for (const cat of CATS) {
      const items = list.filter((e) => e.ui!.cat === cat);
      if (!items.length) continue;
      pal.appendChild(el('div', 'cat', cat));
      const grid = el('div', 'els');
      for (const e of items) {
        const b = el('button', 'elbtn');
        const glow = e.emit && e.emit[1] > 0.2 ? `box-shadow:0 0 8px ${e.emit[0]}, inset 0 0 4px ${e.emit[0]}` : '';
        b.innerHTML = `<i style="background:linear-gradient(135deg, ${e.color[0]}, ${e.color[1]});${glow}"></i><span>${e.name}</span>`;
        const qi = QUICK.indexOf(e.key);
        b.title = e.ui!.desc + (qi >= 0 ? `  [${(qi + 1) % 10}]` : '');
        b.onclick = () => { this.app.element = e.id; if (this.app.tool !== 'brush') this.app.tool = 'brush'; this.sync(); };
        b.onmouseenter = () => this.setHint(`<b>${e.name}</b> · ${e.ui!.desc}`);
        b.onmouseleave = () => this.setHint('');
        this.elButtons.set(e.id, b);
        grid.appendChild(b);
      }
      pal.appendChild(grid);
    }
    r.appendChild(pal);

    // ---- tools
    const tools = el('div', 'tools panel');
    for (const t of TOOLS) {
      const b = el('button', 'tool', svg(t.icon) + `<span>${t.label}</span>`);
      b.title = `${t.desc}  [${t.key}]`;
      b.onclick = () => { this.app.tool = t.id; this.sync(); };
      b.onmouseenter = () => this.setHint(`<b>${t.label}</b> · ${t.desc} <kbd>${t.key}</kbd>`);
      b.onmouseleave = () => this.setHint('');
      this.toolButtons.set(t.id, b);
      tools.appendChild(b);
    }
    const bs = el('label', 'brush');
    bs.innerHTML = `<span>Size</span>`;
    this.brushSlider = el('input') as HTMLInputElement;
    Object.assign(this.brushSlider, { type: 'range', min: '1', max: '60', step: '1' });
    this.brushSlider.oninput = () => { this.app.brush = Number(this.brushSlider.value); this.sync(); };
    this.brushLabel = el('span', 'val');
    bs.append(this.brushSlider, this.brushLabel);
    tools.appendChild(bs);
    r.appendChild(tools);

    // ---- world panel
    const world = el('div', 'world panel');
    world.appendChild(el('div', 'cat', 'Scenes'));
    const sl = el('div', 'scenes');
    for (const s of SCENES) {
      const b = el('button', 'chip', s.name);
      b.title = s.tagline;
      b.onclick = () => { this.app.exitAttract(); this.app.loadScene(s.id); };
      this.sceneButtons.set(s.id, b);
      sl.appendChild(b);
    }
    world.appendChild(sl);
    world.appendChild(el('div', 'cat', 'Light'));
    const looks = el('div', 'row');
    for (const k of Object.keys(LOOKS)) {
      const b = el('button', 'chip', LOOK_NAMES[k]);
      b.onclick = () => { this.app.renderer.look = LOOKS[k]; this.sync(); };
      this.lookButtons.set(k, b);
      looks.appendChild(b);
    }
    world.appendChild(looks);
    world.appendChild(el('div', 'cat', 'World'));
    const tg = el('div', 'row');
    const toggle = (key: string, label: string, hk: string, fn: () => void) => {
      const b = el('button', 'chip', label);
      b.title = `[${hk}]`;
      b.onclick = () => { fn(); this.sync(); };
      this.toggles[key] = b;
      tg.appendChild(b);
    };
    toggle('pause', 'Pause', 'Space', () => this.togglePause());
    toggle('rain', 'Rain', 'R', () => this.toggleRain());
    toggle('storm', 'Storm', 'G', () => (this.app.storm = !this.app.storm));
    toggle('thermal', 'Thermal', 'T', () => this.toggleThermal());
    toggle('sound', 'Sound', 'M', () => this.app.audio.toggleMute());
    toggle('slow', 'Slow-mo', '-', () => (this.app.speed = this.app.speed < 1 ? 1 : 0.35));
    world.appendChild(tg);
    const size = el('div', 'row');
    for (const k of Object.keys(SIZES)) {
      const [w, h] = SIZES[k];
      const b = el('button', 'chip', `${k} <small>${fmt(w * h)}</small>`);
      b.title = `${w}×${h} cells`;
      b.onclick = () => { this.app.setSize(k); this.sync(); };
      this.sizeButtons.set(k, b);
      size.appendChild(b);
    }
    world.appendChild(size);
    const act = el('div', 'row');
    const action = (label: string, title: string, fn: () => void) => { const b = el('button', 'chip', label); b.title = title; b.onclick = fn; act.appendChild(b); };
    action('Clear', 'Empty the world [Delete]', () => this.app.loadScene('sandbox'));
    action('Reset', 'Reload this scene [Enter]', () => this.app.loadScene(this.app.scene.id));
    action('Save', 'Download the world [⌘S]', () => this.saveWorld());
    action('Load', 'Open a saved world [⌘O]', () => this.loadWorld());
    action('Photo', 'Save a screenshot [P]', () => (this.app.pendingShot = true));
    world.appendChild(act);
    r.appendChild(world);

    r.append(this.hud, this.hint, this.caption, this.cursor);
    this.title.innerHTML = `<div class="t1">chem<b>LAB</b></div><div class="t2">a living chemistry sandbox on your GPU</div><div class="t3">click anywhere to start painting</div>`;
    document.body.appendChild(this.title);

    // drag & drop load
    addEventListener('dragover', (e) => e.preventDefault());
    addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer?.files[0]; if (f) this.readWorldFile(f); });
  }

  private setHint(h: string) { this.hintText = h; this.hint.innerHTML = h || this.defaultHint(); }
  private defaultHint() {
    return `<kbd>LMB</kbd> paint · <kbd>RMB</kbd> erase · <kbd>wheel</kbd> zoom · <kbd>MMB</kbd>/<kbd>WASD</kbd> pan · <kbd>[ ]</kbd> size · <kbd>Space</kbd> pause · <kbd>T</kbd> thermal · <kbd>N</kbd> next scene · <kbd>H</kbd> hide`;
  }

  togglePause() { this.app.sim.settings.paused = !this.app.sim.settings.paused; }
  toggleRain() { const s = this.app.sim.settings; s.rain = s.rain > 0 ? 0 : 0.0016; }
  toggleThermal() { const r = this.app.renderer; r.viewMode = r.viewMode === 1 ? 0 : 1; }

  sync() {
    const a = this.app;
    for (const [id, b] of this.elButtons) b.classList.toggle('on', id === a.element && a.tool === 'brush');
    for (const [id, b] of this.toolButtons) b.classList.toggle('on', id === a.tool);
    for (const [k, b] of this.lookButtons) b.classList.toggle('on', LOOKS[k] === a.renderer.look);
    for (const [k, b] of this.sceneButtons) b.classList.toggle('on', k === a.scene?.id);
    for (const [k, b] of this.sizeButtons) b.classList.toggle('on', k === a.sizeKey);
    const t = this.toggles;
    t.pause.classList.toggle('on', a.sim.settings.paused);
    t.rain.classList.toggle('on', a.sim.settings.rain > 0);
    t.storm.classList.toggle('on', a.storm);
    t.thermal.classList.toggle('on', a.renderer.viewMode === 1);
    t.sound.classList.toggle('on', !a.audio.muted);
    t.slow.classList.toggle('on', a.speed < 1);
    this.brushSlider.value = String(Math.round(a.brush));
    this.brushLabel.textContent = String(Math.round(a.brush));
    if (!this.hintText) this.hint.innerHTML = this.defaultHint();
  }

  onScene(s: Scene) {
    this.caption.innerHTML = `<div class="c1">${s.name}</div><div class="c2">${s.tagline}</div>`;
    this.caption.classList.add('show');
    this.captionT = 5;
    this.sync();
  }

  setAttract(on: boolean) {
    document.body.classList.toggle('attract', on);
    this.title.classList.toggle('show', on);
  }

  onKey(e: KeyboardEvent) {
    const a = this.app;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.code === 'KeyS') { e.preventDefault(); this.saveWorld(); return; }
    if (mod && e.code === 'KeyO') { e.preventDefault(); this.loadWorld(); return; }
    if (mod) return;
    const k = e.code;
    const tool = TOOLS.find((t) => 'Key' + t.key === k);
    if (tool) { a.tool = tool.id; this.sync(); return; }
    if (k.startsWith('Digit')) {
      const n = Number(k.slice(5));
      const key = QUICK[(n + 9) % 10];
      if (key) { a.element = ID[key]; a.tool = 'brush'; }
    } else if (k === 'Space') { e.preventDefault(); this.togglePause(); }
    else if (k === 'Period') { a.stepOnce = true; }
    else if (k === 'KeyT') this.toggleThermal();
    else if (k === 'KeyR') this.toggleRain();
    else if (k === 'KeyG') a.storm = !a.storm;
    else if (k === 'KeyM') a.audio.toggleMute();
    else if (k === 'KeyH') { this.hidden = !this.hidden; document.body.classList.toggle('noui', this.hidden); }
    else if (k === 'KeyF') { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen(); }
    else if (k === 'KeyN') a.nextScene(e.shiftKey ? -1 : 1);
    else if (k === 'KeyL') {
      const ks = Object.keys(LOOKS);
      const i = ks.findIndex((x) => LOOKS[x] === a.renderer.look);
      a.renderer.look = LOOKS[ks[(i + 1) % ks.length]];
    } else if (k === 'KeyC') a.fitCamera();
    else if (k === 'KeyP') a.pendingShot = true;
    else if (k === 'BracketLeft') a.brush = Math.max(1, a.brush - (a.brush > 10 ? 3 : 1));
    else if (k === 'BracketRight') a.brush = Math.min(60, a.brush + (a.brush >= 10 ? 3 : 1));
    else if (k === 'Minus') a.speed = a.speed < 1 ? 1 : 0.35;
    else if (k === 'Delete' || k === 'Backspace') a.loadScene('sandbox');
    else if (k === 'Enter') a.loadScene(a.scene.id);
    else return;
    this.sync();
  }

  frame(dt: number) {
    const a = this.app;
    // brush cursor
    const p = a.pointerWorld;
    const showCursor = p && !a.attract && ['brush', 'erase', 'heat', 'cool', 'spark', 'wind', 'blast'].includes(a.tool);
    if (showCursor && p) {
      const r = (a.tool === 'blast' ? Math.max(3, a.brush * 0.9) * 2 + 2 : a.brush) * a.cam.zoom / a.dpr;
      const sx = (p.x - a.cam.x) * a.cam.zoom / a.dpr, sy = (p.y - a.cam.y) * a.cam.zoom / a.dpr;
      this.cursor.style.cssText = `display:block;width:${r * 2}px;height:${r * 2}px;transform:translate(${sx - r}px,${sy - r}px)`;
    } else this.cursor.style.display = 'none';
    // caption fade
    if (this.captionT > 0) { this.captionT -= dt; if (this.captionT <= 0) this.caption.classList.remove('show'); }
    // HUD at ~4 Hz
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.25;
      const s = a.sim;
      const cells = s.W * s.H;
      const ups = cells * s.settings.passes * a.stepsPerSec;
      this.hud.innerHTML =
        `<div><b>${a.fps.toFixed(0)}</b> fps</div>` +
        `<div><b>${fmt(cells)}</b> cells</div>` +
        `<div><b>${fmt(ups)}</b> cell updates/s</div>` +
        `<div><b>${fmt(s.particleCount)}</b> flying particles</div>` +
        `<div><b>${a.renderer.cascades}</b> light cascades</div>`;
    }
  }

  // ---------------------------------------------------------------- files
  async saveWorld() {
    const s = this.app.sim;
    const cells = await s.readCells();
    const header = new Uint32Array([0x43484c42, 1, s.W, s.H]);
    const blob = new Blob([header, cells]);
    const gz = blob.stream().pipeThrough(new CompressionStream('gzip'));
    const out = await new Response(gz).blob();
    this.download(out, `chemlab-${this.app.scene.id}-${Date.now()}.chemlab`);
  }
  loadWorld() {
    const inp = el('input') as HTMLInputElement;
    inp.type = 'file';
    inp.accept = '.chemlab';
    inp.onchange = () => { const f = inp.files?.[0]; if (f) this.readWorldFile(f); };
    inp.click();
  }
  private async readWorldFile(f: File) {
    try {
      const ds = f.stream().pipeThrough(new DecompressionStream('gzip'));
      const buf = await new Response(ds).arrayBuffer();
      const h = new Uint32Array(buf, 0, 4);
      if (h[0] !== 0x43484c42) throw new Error('not a chemLab file');
      const key = Object.keys(SIZES).find((k) => SIZES[k][0] === h[2] && SIZES[k][1] === h[3]);
      if (!key) throw new Error('unsupported world size');
      if (key !== this.app.sizeKey) this.app.setSize(key);
      this.app.exitAttract();
      this.app.sim.load(new Uint32Array(buf.slice(16)));
      this.setHint(`Loaded <b>${f.name}</b>`);
    } catch (e) {
      this.setHint(`Could not load file: ${(e as Error).message}`);
    }
  }
  saveScreenshot() {
    this.app.canvas.toBlob((b) => b && this.download(b, `chemlab-${Date.now()}.png`), 'image/png');
  }
  private download(b: Blob, name: string) {
    const u = URL.createObjectURL(b);
    const aEl = el('a') as HTMLAnchorElement;
    aEl.href = u;
    aEl.download = name;
    aEl.click();
    setTimeout(() => URL.revokeObjectURL(u), 2000);
  }
}

export { ELEMENTS };
