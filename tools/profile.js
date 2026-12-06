(async () => {
  const app = window.__chemlab.app;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  app.loadScene('sandbox');
  app.api.paint(300, 300, 60, 'WATER', 1, 300, 500);
  const W = app.sim.W, H = app.sim.H;
  const out = [];
  for (const t of [800, 1600, 3200]) {
    await sleep(t - (out.length ? [800, 1600, 3200][out.length - 1] : 0));
    const c = await app.sim.readCells();
    let minY = H, n = 0, minX = W, maxX = 0, dirR = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const w = c[(y * W + x) * 2];
      if ((w & 255) === 4) { n++; if (y < minY) minY = y; if (x < minX) minX = x; if (x > maxX) maxX = x; if ((w >>> 24) & 4) dirR++; }
    }
    out.push({ frame: app.sim.frame, water: n, top: minY, minX, maxX, dirR });
  }
  return out;
})()
