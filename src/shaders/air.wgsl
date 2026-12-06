// Coarse compressible air (1 air cell = 4x4 world cells). A damped acoustic model:
// pressure pushes velocity, velocity divergence changes pressure, so explosions launch real
// shockwaves that reflect off walls. Velocity is in world cells / frame.
// p1 = wind brush (x, y, radius, strength), p3 = (dirx, diry, substep dt, 0), p2.z = cpu events, p2.w = first substep

@group(0) @binding(0) var<uniform> U: Sim;
@group(0) @binding(1) var<storage, read> cells: array<vec2u>;
@group(0) @binding(2) var<storage, read> P: array<Props, 64>;
@group(0) @binding(3) var<storage, read> velSrc: array<vec2f>;
@group(0) @binding(4) var<storage, read> presSrc: array<f32>;
@group(0) @binding(5) var<storage, read_write> velDst: array<vec2f>;
@group(0) @binding(6) var<storage, read_write> presDst: array<f32>;
@group(0) @binding(7) var<storage, read> events: array<Event, 512>;
@group(0) @binding(8) var<storage, read> ctr: array<u32, 80>;
@group(0) @binding(9) var<storage, read> cpuev: array<vec4f, 16>;

const KP: f32 = 0.55;
const KD: f32 = 0.5;

fn ai(x: i32, y: i32) -> u32 {
  return u32(clamp(y, 0, i32(U.AH) - 1)) * U.AW + u32(clamp(x, 0, i32(U.AW) - 1));
}

fn solidity(ax: i32, ay: i32) -> vec2f {
  // x = solid samples (0..4), y = mean temperature of open samples
  var solid = 0.0;
  var ts = 0.0;
  var tn = 0.0;
  for (var sy = 0; sy < 2; sy++) {
    for (var sx = 0; sx < 2; sx++) {
      let x = ax * 4 + 1 + sx * 2;
      let y = ay * 4 + 1 + sy * 2;
      if (x >= i32(U.W) || y >= i32(U.H)) { solid += 1.0; continue; }
      let c = cells[u32(y) * U.W + u32(x)];
      let k = P[c_elem(c.x)].kind;
      if (k == K_STATIC || k == K_POWDER || k == K_LIQUID) { solid += 1.0; } else { ts += bitcast<f32>(c.y); tn += 1.0; }
    }
  }
  return vec2f(solid, select(U.ambient, ts / max(tn, 1.0), tn > 0.0));
}

fn sampleVel(p: vec2f) -> vec2f {
  let q = p - 0.5;
  let i = vec2i(floor(q));
  let f = q - floor(q);
  let a = velSrc[ai(i.x, i.y)];
  let b = velSrc[ai(i.x + 1, i.y)];
  let c = velSrc[ai(i.x, i.y + 1)];
  let d = velSrc[ai(i.x + 1, i.y + 1)];
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

@compute @workgroup_size(16, 16)
fn vel(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= U.AW || gid.y >= U.AH) { return; }
  let x = i32(gid.x);
  let y = i32(gid.y);
  let i = gid.y * U.AW + gid.x;
  let sol = solidity(x, y);
  if (sol.x >= 3.0) { velDst[i] = vec2f(0.0); return; }
  let dt = U.p3.z;
  let v0 = velSrc[i];
  var v = sampleVel(vec2f(f32(x) + 0.5, f32(y) + 0.5) - v0 * (dt / f32(AIR_SCALE)));
  let pl = presSrc[ai(x - 1, y)];
  let pr = presSrc[ai(x + 1, y)];
  let pu = presSrc[ai(x, y - 1)];
  let pd = presSrc[ai(x, y + 1)];
  v -= vec2f(pr - pl, pd - pu) * 0.5 * KP;
  // buoyancy: hot air rises
  v.y -= clamp((sol.y - U.ambient) * 0.00045, -0.03, 0.35) * dt;
  // wind tool
  let wb = U.p1;
  if (wb.w > 0.0) {
    let d = length(vec2f(f32(x) + 0.5, f32(y) + 0.5) * f32(AIR_SCALE) - wb.xy);
    if (d < wb.z) { v += U.p3.xy * wb.w * (1.0 - d / wb.z) * dt; }
  }
  // ambient breeze
  v.x += (U.p0.x - v.x) * 0.002;
  v *= 0.992;
  let l = length(v);
  if (l > 14.0) { v *= 14.0 / l; }
  velDst[i] = v;
}

@compute @workgroup_size(16, 16)
fn pres(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= U.AW || gid.y >= U.AH) { return; }
  let x = i32(gid.x);
  let y = i32(gid.y);
  let i = gid.y * U.AW + gid.x;
  let vl = velDst[ai(x - 1, y)].x;
  let vr = velDst[ai(x + 1, y)].x;
  let vu = velDst[ai(x, y - 1)].y;
  let vd = velDst[ai(x, y + 1)].y;
  let div = (vr - vl + vd - vu) * 0.5;
  var p = presSrc[i] * 0.975 - div * KD;
  if (U.p2.w == 1u) {
    let here = (vec2f(f32(x), f32(y)) + 0.5) * f32(AIR_SCALE);
    let prev = 1u - U.parity;
    let n = min(ctr[EV_BASE + prev], MAX_EVENTS);
    for (var k = 0u; k < n; k++) {
      let ev = events[prev * MAX_EVENTS + k];
      let r = ev.power * 3.0 + 6.0;
      let d = length(here - ev.pos);
      if (d < r) { p += ev.power * 0.9 * (1.0 - d / r); }
    }
    for (var k = 0u; k < U.p2.z; k++) {
      let ev = cpuev[k];
      let r = ev.z * 3.0 + 6.0;
      let d = length(here - ev.xy);
      if (d < r) { p += ev.z * 0.9 * (1.0 - d / r); }
    }
  }
  presDst[i] = clamp(p, -60.0, 60.0);
}
