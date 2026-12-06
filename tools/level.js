(async () => {
  const app = window.__chemlab.app;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  app.loadScene('sandbox');
  app.renderer.look = { ...app.renderer.look, skyLight: [1.2, 1.2, 1.3] };
  app.api.paint(300, 300, 60, 'WATER', 1, 300, 500);
  app.api.paint(700, 350, 40, 'SAND', 1, 700, 450);
  await sleep(3000);
  return app.sim.frame;
})()
