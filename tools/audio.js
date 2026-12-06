(async () => {
  const app = window.__chemlab.app;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  app.audio.unlock();
  const ctx = app.audio.ctx;
  // tap the master output with an analyser to check levels are sane (no NaN, not silent, not clipping)
  const an = ctx.createAnalyser();
  an.fftSize = 2048;
  app.audio['master'].connect(an);
  const buf = new Float32Array(an.fftSize);
  const levels = [];
  for (let i = 0; i < 24; i++) {
    if (i === 6) app.api.blast(500, 400, 12);
    if (i === 12) app.api.bolt(300, 0, 320, 500, 1.2);
    await sleep(250);
    an.getFloatTimeDomainData(buf);
    let peak = 0, sum = 0, nan = 0;
    for (const v of buf) { if (Number.isNaN(v)) nan++; peak = Math.max(peak, Math.abs(v)); sum += v * v; }
    levels.push({ t: i * 0.25, rms: +Math.sqrt(sum / buf.length).toFixed(4), peak: +peak.toFixed(3), nan });
  }
  return { state: ctx.state, rate: ctx.sampleRate, levels };
})()
