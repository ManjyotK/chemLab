// Explosions: one workgroup per event. Heats, vaporises and flings everything in the blast
// radius into the particle system. Events were produced on the previous frame (or by tools).

@group(0) @binding(0) var<uniform> U: Sim;
@group(0) @binding(1) var<storage, read_write> cells: array<vec2u>;
@group(0) @binding(2) var<storage, read> P: array<Props, 64>;
@group(0) @binding(3) var<storage, read> events: array<Event, 512>;
@group(0) @binding(4) var<storage, read_write> ctr: array<atomic<u32>, 80>;
@group(0) @binding(5) var<storage, read_write> parts: array<Particle>;
@group(0) @binding(6) var<storage, read_write> flash: array<f32>;
@group(0) @binding(7) var<storage, read> cpuev: array<vec4f, 16>;

fn emitParticle(pos: vec2f, vel: vec2f, word: u32, temp: f32) -> bool {
  let idx = atomicAdd(&ctr[PC_BASE + U.p2.x], 1u);
  if (idx >= U.maxParticles) { return false; }
  parts[idx] = Particle(pos, vel, word, temp, 0.0, 0.0);
  return true;
}

@compute @workgroup_size(256)
fn main(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) lid: u32) {
  let slot = wg.x;
  let prev = 1u - U.parity;
  var ev: Event;
  if (slot < MAX_EVENTS) {
    if (slot >= min(atomicLoad(&ctr[EV_BASE + prev]), MAX_EVENTS)) { return; }
    ev = events[prev * MAX_EVENTS + slot];
  } else {
    let c = slot - MAX_EVENTS;
    if (c >= U.p2.z) { return; }
    let v = cpuev[c];
    ev = Event(v.xy, v.z, u32(v.w));
  }
  if (lid == 0u) {
    atomicAdd(&ctr[ST_BASE + S_BOOM * 2u], u32(ev.power * 4.0) + 1u);
    atomicAdd(&ctr[ST_BASE + S_BOOM * 2u + 1u], (u32(ev.power * 4.0) + 1u) * u32(max(ev.pos.x / 16.0, 0.0)));
  }
  let R = clamp(ev.power * 2.0 + 2.0, 3.0, 64.0);
  let Ri = i32(ceil(R));
  let side = u32(2 * Ri + 1);
  let total = side * side;
  let cx = i32(floor(ev.pos.x));
  let cy = i32(floor(ev.pos.y));
  for (var k = lid; k < total; k += 256u) {
    let dx = i32(k % side) - Ri;
    let dy = i32(k / side) - Ri;
    let d = length(vec2f(f32(dx), f32(dy)));
    if (d > R) { continue; }
    let x = cx + dx;
    let y = cy + dy;
    if (x < 0 || y < 0 || x >= i32(U.W) || y >= i32(U.H)) { continue; }
    let idx = u32(y) * U.W + u32(x);
    var rng = hash2(idx, U.seed ^ (slot * 7919u));
    let s = 1.0 - d / R;
    var c = cells[idx];
    let e = c_elem(c.x);
    let p = P[e];
    var T = bitcast<f32>(c.y) + ev.power * select(90.0, 22.0, e == E_EMPTY) * s * s;
    if (s > 0.3) { flash[idx] = max(flash[idx], s * s * min(ev.power, 20.0) * 0.25); }
    if (e == E_EMPTY) {
      if (s > 0.6 && rnd(&rng) < 0.22) {
        cells[idx] = vec2u(mk_word(E_FIRE, rndu(&rng), 20u + rndu(&rng) % 50u, 0u), bitcast<u32>(max(T, 1200.0)));
      } else {
        cells[idx].y = bitcast<u32>(T);
      }
      continue;
    }
    if ((p.flags & F_INDESTRUCT) != 0u) { cells[idx].y = bitcast<u32>(T); continue; }
    if (p.explode > 0.0) { T = max(T, p.igniteT + 150.0); }
    let blast = s * ev.power / 8.0;
    if (blast > p.hardness * 1.1 && rnd(&rng) < 0.92) {
      if (s > 0.75 && p.explode <= 0.0 && rnd(&rng) < 0.45) {
        cells[idx] = vec2u(mk_word(E_FIRE, rndu(&rng), 25u + rndu(&rng) % 45u, 0u), bitcast<u32>(max(T, 1300.0)));
        continue;
      }
      var dir = vec2f(f32(dx), f32(dy));
      if (d < 0.5) { dir = vec2f(rnd(&rng) - 0.5, -1.0); }
      dir = normalize(dir);
      let speed = (ev.power * 0.9 + 3.0) * (0.35 + s) * (0.6 + rnd(&rng) * 0.6);
      var vel = dir * speed + vec2f((rnd(&rng) - 0.5) * 2.0, -1.5 * s);
      var w = c.x;
      if (p.igniteT > 0.0 && p.explode <= 0.0 && T > p.igniteT) { w = set_flags(w, FL_BURNING); w = set_life(w, p.fuel); }
      if (emitParticle(vec2f(f32(x) + 0.5, f32(y) + 0.5), vel, w, T)) {
        cells[idx] = vec2u(0u, bitcast<u32>(T * 0.5));
        // a few hot sparks ride along with the debris
        if (rnd(&rng) < 0.025) {
          emitParticle(vec2f(f32(x) + 0.5, f32(y) + 0.5), vel * 1.4, mk_word(E_FIRE, rndu(&rng), 60u + rndu(&rng) % 120u, 0u), 1200.0);
        }
        continue;
      }
    }
    cells[idx].y = bitcast<u32>(T);
  }
}
