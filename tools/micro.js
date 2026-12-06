(async () => {
  const app = window.__chemlab.app;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  app.loadScene('sandbox');
  app.sim.settings.paused = true;
  await sleep(100);
  const W = app.sim.W, H = app.sim.H;
  let floor = H - 1;
  { const c0 = await app.sim.readCells(); for (let y = 0; y < H; y++) if ((c0[(y * W + 50) * 2] & 255) === 1) { floor = y; break; } }
  // 6 wide x 8 tall block of water standing on the floor at x=100
  app.api.paint(100, floor - 8, 0.5, 'WATER', 1, 100, floor - 1);
  for (let x = 101; x < 106; x++) app.api.paint(x + 0.5, floor - 8, 0.5, 'WATER', 1, x + 0.5, floor - 1);
  await sleep(100);
  const snap = async () => {
    const c = await app.sim.readCells();
    const rows = [];
    for (let y = floor - 12; y < floor + 1; y++) {
      let r = '';
      for (let x = 80; x < 130; x++) { const e = c[(y * W + x) * 2] & 255; r += e === 0 ? '.' : e === 4 ? 'w' : e === 1 ? '#' : String.fromCharCode(64 + e); }
      rows.push(r);
    }
    return rows.join('\n');
  };
  const out = ['t0\n' + await snap()];
  for (let k = 0; k < 6; k++) { app.stepOnce = true; await sleep(60); out.push(`step ${k + 1}\n` + await snap()); }
  return out.join('\n\n');
})()
