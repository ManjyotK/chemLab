// Free-flying particles: cells knocked out of the grid by blasts and wind fly ballistically,
// then claim an empty cell with an atomic compare-exchange when they land.

@group(0) @binding(0) var<uniform> U: Sim;
@group(0) @binding(1) var<storage, read_write> cells: array<atomic<u32>>;
@group(0) @binding(2) var<storage, read> P: array<Props, 64>;
@group(0) @binding(3) var<storage, read> src: array<Particle>;
@group(0) @binding(4) var<storage, read_write> dst: array<Particle>;
@group(0) @binding(5) var<storage, read_write> ctr: array<atomic<u32>, 80>;
@group(0) @binding(6) var<storage, read> airv: array<vec2f>;
@group(0) @binding(7) var<storage, read_write> pbuf: array<atomic<u32>>;

var<private> ghost: bool;
fn occupied(x: i32, y: i32) -> bool {
  if (x < 0 || x >= i32(U.W) || y >= i32(U.H)) { return true; }
  if (y < 0) { return false; }
  let w = atomicLoad(&cells[(u32(y) * U.W + u32(x)) * 2u]);
  if (w == 0u) { return false; }
  let k = P[c_elem(w)].kind;
  if (ghost && k == K_LIQUID) { return false; }
  return k != K_GAS;
}

fn tryClaim(x: i32, y: i32, word: u32, temp: f32) -> bool {
  if (x < 0 || x >= i32(U.W) || y < 0 || y >= i32(U.H)) { return false; }
  let i = (u32(y) * U.W + u32(x)) * 2u;
  let cur = atomicLoad(&cells[i]);
  if (cur != 0u && P[c_elem(cur)].kind != K_GAS) { return false; }
  let r = atomicCompareExchangeWeak(&cells[i], cur, word);
  if (r.exchanged) { atomicStore(&cells[i + 1u], bitcast<u32>(temp)); return true; }
  return false;
}

fn airAt(p: vec2f) -> vec2f {
  let a = clamp(p / f32(AIR_SCALE), vec2f(0.0), vec2f(f32(U.AW) - 1.0, f32(U.AH) - 1.0));
  return airv[u32(a.y) * U.AW + u32(a.x)];
}

fn append(p: Particle) {
  let idx = atomicAdd(&ctr[PC_BASE + U.p2.x], 1u);
  if (idx < U.maxParticles) { dst[idx] = p; }
}

@compute @workgroup_size(256)
fn update(@builtin(global_invocation_id) gid: vec3u) {
  let n = min(atomicLoad(&ctr[PC_BASE + U.p2.y]), U.maxParticles);
  if (gid.x >= n) { return; }
  var p = src[gid.x];
  let e = c_elem(p.word);
  let pr = P[e];
  var rng = hash2(gid.x, U.seed);
  p.age += 1.0;
  ghost = p.age < 0.0;
  let isGas = pr.kind == K_GAS;
  // fire sparks burn out in flight
  if (isGas) {
    let l = c_life(p.word);
    if (l <= 2u) { return; }
    p.word = set_life(p.word, l - 2u);
  }
  var drag = 0.02;
  var grav = U.gravity;
  if (isGas) { drag = 0.06; grav *= -0.15; }
  if (e == E_EMBER || e == E_ASH || e == E_SNOW) { drag = 0.08; grav *= 0.4; }
  p.vel += (airAt(p.pos) - p.vel) * drag;
  p.vel.y += grav;
  let sp = length(p.vel);
  if (sp > 24.0) { p.vel *= 24.0 / sp; }

  let steps = clamp(u32(ceil(max(abs(p.vel.x), abs(p.vel.y)))), 1u, 24u);
  let dv = p.vel / f32(steps);
  var pos = p.pos;
  var hit = false;
  var hitPos = pos;
  for (var s = 0u; s < steps; s++) {
    let np = pos + dv;
    let c = vec2i(floor(np));
    if (occupied(c.x, c.y)) { hit = true; hitPos = np; break; }
    pos = np;
  }
  p.pos = pos;
  if (hit) {
    // liquids splash: bounce once off what they hit
    if (pr.kind == K_LIQUID && sp > 5.0 && p.pad < 1.0 && !ghost) {
      let c = vec2i(floor(hitPos));
      let fromSide = vec2i(floor(pos)).x != c.x;
      if (fromSide) { p.vel.x = -p.vel.x * 0.35; } else { p.vel.y = -abs(p.vel.y) * 0.3; }
      p.vel.x += (rnd(&rng) - 0.5) * sp * 0.4;
      p.pad = 1.0;
      atomicAdd(&ctr[ST_BASE + S_SPLASH * 2u], 1u);
      atomicAdd(&ctr[ST_BASE + S_SPLASH * 2u + 1u], u32(max(p.pos.x / 16.0, 0.0)));
      append(p);
      return;
    }
    if (isGas) { return; }
  }
  let settle = (hit && !ghost) || p.age > 900.0;
  if (settle) {
    let c = vec2i(floor(p.pos));
    if (tryClaim(c.x, c.y, p.word, p.temp)) { return; }
    if (tryClaim(c.x, c.y - 1, p.word, p.temp)) { return; }
    if (tryClaim(c.x + select(-1, 1, rnd(&rng) < 0.5), c.y - 1, p.word, p.temp)) { return; }
    if (p.age > 1400.0) { return; }
    p.vel = vec2f((rnd(&rng) - 0.5) * 1.5, -1.0);
  }
  if (p.pos.y > f32(U.H) + 4.0) { return; }
  append(p);
}

@compute @workgroup_size(256)
fn splat(@builtin(global_invocation_id) gid: vec3u) {
  let n = min(atomicLoad(&ctr[PC_BASE + U.p2.x]), U.maxParticles);
  if (gid.x >= n) { return; }
  let p = dst[gid.x];
  let sp = length(p.vel);
  let len = u32(clamp(sp * 0.7, 1.0, 7.0));
  let dir = p.vel / max(sp, 1e-3);
  let e = c_elem(p.word);
  let tq = u32(clamp(p.temp + 300.0, 0.0, 65535.0));
  for (var k = 0u; k < len; k++) {
    let q = p.pos - dir * f32(k);
    let c = vec2i(floor(q));
    if (c.x < 0 || c.y < 0 || c.x >= i32(U.W) || c.y >= i32(U.H)) { continue; }
    let bright = 255u - min(k * 255u / len, 230u);
    atomicMax(&pbuf[u32(c.y) * U.W + u32(c.x)], (tq << 16u) | (bright << 8u) | e);
  }
}
