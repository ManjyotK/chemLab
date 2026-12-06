// Evaluated in the page by tools/shot.mjs --evalFile: drives the real input handlers.
(async () => {
  const app = window.__chemlab.app;
  const c = document.getElementById('view');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const errs = [];
  const ev = (type, x, y, buttons, button = 0) => c.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, buttons, button, pointerId: 7, bubbles: true }));
  const drag = async (pts, button = 0) => {
    const b = button === 2 ? 2 : 1;
    ev('pointerdown', pts[0][0], pts[0][1], b, button);
    for (const [x, y] of pts.slice(1)) { ev('pointermove', x, y, b); await sleep(16); }
    ev('pointerup', pts.at(-1)[0], pts.at(-1)[1], 0, button);
  };
  const line = (x0, y0, x1, y1, n = 20) => Array.from({ length: n + 1 }, (_, i) => [x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n]);
  const key = (code) => { window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true })); window.dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true })); };
  app.loadScene('sandbox');
  await sleep(100);
  // water basin out of glass, then fill it
  app.element = 1 + 14; // GLASS id resolved below
  const id = (n) => [...document.querySelectorAll('.elbtn')].find((b) => b.textContent.trim() === n);
  id('Glass').click(); app.brush = 4;
  await drag(line(500, 500, 500, 820)); await drag(line(500, 820, 900, 820)); await drag(line(900, 820, 900, 500));
  id('Water').click(); app.brush = 24;
  await drag(line(560, 560, 840, 560, 30));
  id('Oil').click(); app.brush = 14;
  await drag(line(560, 520, 840, 520, 30));
  id('Wood').click(); app.brush = 6;
  await drag(line(1000, 820, 1300, 820)); await drag(line(1150, 820, 1150, 600));
  id('Gunpowder').click(); app.brush = 10;
  await drag(line(1200, 780, 1350, 780));
  key('KeyV'); // lightning tool
  await drag([[1150, 590], [1150, 590]]);
  await sleep(500);
  key('KeyJ'); app.brush = 14; // blast
  await drag([[700, 500], [700, 500]]);
  await sleep(300);
  key('KeyK'); // wind
  await drag(line(400, 300, 900, 300, 20));
  key('KeyQ'); app.brush = 20; // heat
  await drag(line(600, 830, 800, 830, 30));
  await sleep(1200);
  return { scene: app.scene.id, tool: app.tool, particles: app.sim.particleCount, frame: app.sim.frame, stats: Array.from(app.sim.lastStats).slice(0, 32) };
})()
