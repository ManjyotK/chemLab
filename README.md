# chemLab

A living chemistry sandbox that runs entirely on your GPU. Paint with 40 elements and watch
them burn, melt, boil, freeze, corrode, conduct and explode. Every glowing thing (fire, lava,
lightning, neon, molten iron) is a real light source with soft shadows, explosions send actual
pressure waves through the air, and the simulation is turned into sound as it happens.

![Lightning over the forest](docs/hero-storm.png)

| | |
|---|---|
| ![Volcano](docs/volcano.png) | ![Thermite](docs/thermite.png) |
| ![Power grid](docs/power-grid.png) | ![Sandbox](docs/sandbox.png) |

## Run it

```bash
npm install
npm run build        # bundles src/ into dist/chemlab.js
open index.html      # or double-click it
```

There's no server: it runs straight from `file://`. You need a browser with WebGPU: Chrome or Edge
113+, or Safari 26+ (the Safari build is untested). The first screen is an attract mode that cycles
through the showcase scenes. Click anywhere to take over.

`npm run watch` rebuilds on save. `npm run typecheck` runs `tsc`.

## Controls

| Input | Action |
|---|---|
| Left mouse | Use the current tool (paint by default). Hold **Shift** to replace instead of filling only empty space |
| Right mouse | Erase |
| Wheel / pinch | Zoom at the cursor · **Alt+wheel** brush size |
| Middle drag, **WASD** / arrows | Pan · **C** re-centres |
| **1–0** | Sand, water, fire, wood, oil, acid, lava, gunpowder, steel, plant |
| **B E Q Z X V J K** | Brush, eraser, heat, freeze, spark, lightning, blast, wind |
| **[ ]** | Brush size |
| **Space** / **.** | Pause / single step |
| **T** | Thermal camera |
| **L** | Cycle lighting (night, storm, dusk, day, cave, lab) |
| **R** / **G** | Rain / thunderstorm |
| **N** / **Shift+N** | Next / previous scene · **Enter** reset · **Delete** clear |
| **-** | Slow motion |
| **M** · **H** · **F** · **P** | Mute · hide UI · fullscreen · screenshot |
| **⌘S** / **⌘O** | Save / load a world (`.chemlab`, gzip), or drop a file on the window |

World size can be switched in the panel: S (256k cells), M (655k), L (1.6M), XL (4.1M).

## Scenes

- **Thunderstorm:** a forest, a pond and a lightning rod wired into the water. Strikes ignite trees and the current spreads through the pond.
- **Volcano:** a magma chamber erupts and lava fountains out over a burning forest.
- **Thermite:** a 2900° burn eats through a steel plate and drops molten iron into a water tank.
- **Power Grid:** a battery drives a neon sign. Electrolysis fills a glass dome with hydrogen until a flame finds it, then a switch closes on a C-4 charge.
- **Ember Cave:** torch-lit tunnels with an oil seep, gunpowder veins and a lava pocket. One ember starts it.
- **Fire & Ice:** a liquid-nitrogen tank and a lava fall on a frozen night.
- **Empty Lab:** a blank bench.

## How it works

Everything is WebGPU compute: TypeScript sets up and orchestrates, WGSL does the work.

### Simulation (`src/sim.ts`, `src/shaders/*.wgsl`)

Each cell is two `u32`s: element, colour seed, life/fuel and flags in one, temperature as an `f32` in the other.

- **Cellular automaton (`sim.wgsl` → `step`).** This uses a Margolus 2×2 block CA: each thread owns one block for a whole pass, and the block grid shifts by one cell every pass. That makes movement, reactions and heat exchange race-free and in place, without ping-pong buffers. Each block goes through these stages in order:
  - per-cell rules: decay, phase changes, combustion, electricity effects;
  - special behaviours: torches, cloners, seeds growing into trees, clouds raining;
  - six pairwise interactions: heat conduction weighted by heat capacity, a table-driven reaction lookup, burning and sparks;
  - density-driven movement for powders, liquids and gases, including wind from the air simulation.
- **Liquid flow (`flow`).** Each liquid cell keeps a persistent flow direction. Extra row-segment passes let liquid that is resting on something run up to 8 cells per pass, so pools level out instead of random-walking.
- **Data-driven chemistry (`src/elements.ts`).** Element properties are packed into a GPU buffer: density, conductivity, heat capacity, transition temperatures, ignition, fuel, explosive power, hardness, electrical conductivity and render mode. The rules are compiled into a 64×64 reaction table with probabilities, alternate outcomes and sound categories. Acid and void rules are generated from properties.
- **Electricity (`elec.wgsl`).** A Wireworld-style excitable medium (ready → head → refractory tail) on conductive cells, run several times per frame. Batteries pulse. Water conducts noisily, salt water conducts well, sparks heat conductors, split water into hydrogen and set off charges.
- **Air (`air.wgsl`).** A damped compressible acoustic model at quarter resolution. Pressure pushes velocity and velocity divergence changes pressure, so blasts launch shockwaves that reflect off walls. Hot air rises, gases drift with the wind, and strong gusts tear loose powders and liquids into flying particles.
- **Particles (`particles.wgsl`).** Up to 262k free particles fly ballistically through the air field. When they land they claim an empty cell with `atomicCompareExchange`. Liquids splash. Particles are drawn as motion streaks.
- **Explosions (`explode.wgsl`).** One workgroup per event. Events come from the CA (detonating charges, capped at 256 per frame), lightning and tools. Each blast heats, vaporises and flings debris and sparks, and chain-ignites nearby explosives.
- **Lightning (`bolt.wgsl`).** One thread walks a jagged path to the target and down until it strikes something. The other threads grow branches. The strike deposits heat, current and a small blast.

### Rendering (`src/render.ts`)

1. **Shade.** Cells become albedo, emission + opacity, and heat-haze textures. Emission covers fire colour by age, temperature glow for anything hot, animated lava, electric glow and neon.
2. **Radiance cascades GI (`rc.wgsl`).** This is 2D global illumination after Alexander Sannikov's technique.
   - **Cascade layout:** cascade *c* has probes every 2^c texels, 4^(c+1) directions and interval length ×4. Each cascade is stored direction-first, so merging uses hardware bilinear filtering.
   - **Volumetric:** smoke, steam and water absorb light, and fire emits through its own volume.
   - **Sky:** rays that escape pick up skylight and a sun or moon lobe, which gives real directional shadows.
   - **Light into solids:** an irradiance mip pyramid bleeds light a short way into solid materials.
3. **Composite.** Pixel-crisp materials, smooth light and heat-haze refraction over a lit backdrop (night sky with stars and moon, cave rock or lab tiles).
4. **Post.** Dual-filter bloom with a Karis average, ACES tonemapping, vignette and grain.

### Sound (`src/audio.ts`)

Each frame the CA counts events per category inside workgroup shared memory: crackle, sizzle, fizz, flow, pour, zap, splash, freeze and boom. It also accumulates an x-centroid per category. A tiny readback ring brings these counts to the CPU. They drive procedural Web Audio layers:
- a fire roar plus crackle loop;
- water flow, sand hiss, sizzle and acid fizz;
- an electrical buzz and mains hum;
- one-shot booms and thunder, delayed by strike distance.

Each layer is panned to where the activity is on screen. All of it is synthesised; there are no audio files.

## Performance

Measured on an Apple M2 Pro (19-core GPU) in Chrome at 1600×1000, with frames back to back and waiting for the GPU each frame (`?bench`):

| World | Cells | CA passes / frame | Frame time (median) |
|---|---|---|---|
| M | 1024×640 = 655k | 8 + 8 flow | ~10 ms |
| L | 1600×1000 = 1.6M | 6 + 8 flow | ~13 ms |
| XL | 2560×1600 = 4.1M | 4 + 2 flow | ~17 ms |

The light resolution scales with the world (1×, 2× or 3× downsampled), so GI stays at roughly
3–6 ms.

## Development tools

- `node tools/shot.mjs --q "scene=volcano&frames=300&warp=2" --out shots/v.png` renders a screenshot in headless Chrome over a CDP pipe (no network sockets). It prints page console output and GPU validation errors. Other options:
  - `--shots N --every ms` takes a sequence of shots;
  - `--evalFile tools/interact.js` drives the real input handlers;
  - `--stats` dumps the GPU counters.
- URL flags:
  - `scene=`, `size=S|M|L|XL`, `look=`, `cam=x,y,zoom`, `warp=n` (sim steps per frame), `attract`;
  - `bench=N` (timing), plus `nosim` / `norender` to split the cost;
  - `view=1..5` debug views: thermal, irradiance, irradiance mip, albedo, light opacity.
- `tools/interact.js`, `tools/level.js`, `tools/micro.js`, `tools/profile.js` and `tools/audio.js` are the scripted checks used during development: input tools, liquid levelling, a cell-by-cell CA dump, readback profiling, and audio output levels with NaN checks.

## Files

```
index.html, css/style.css     page + UI styles
src/main.ts                   app loop, fixed timestep, input, scenes, attract mode
src/elements.ts               element + reaction definitions -> GPU tables, WGSL constants
src/sim.ts                    simulation buffers and per-frame dispatch order
src/render.ts                 shade -> radiance cascades -> composite -> bloom -> tonemap
src/scenes.ts, src/grid.ts    procedural showcase scenes and the CPU grid builder
src/ui.ts, src/audio.ts       interface and sonification
src/shaders/                  WGSL: sim, elec, air, particles, explode, bolt, shade, rc, mip, composite, post
tools/                        headless screenshot/bench harness and scripted checks
```

## Known limitations

- The audio mix has only been checked numerically (levels, no NaNs, no clipping after the compressor), not by ear yet.
- Liquids are still a cellular automaton: big columns collapse in terraces over a second or two rather than instantly.
- Lighting is 2D: solids are lit on their surfaces with a soft falloff inside, not by true subsurface transport.
