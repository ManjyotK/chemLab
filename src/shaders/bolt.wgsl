// Lightning: thread 0 walks a jagged path from the start point toward the target and on down
// until it strikes something; other threads grow side branches from that path.
// p0 = (start.xy, target.xy), p1.x = intensity

@group(0) @binding(0) var<uniform> U: Sim;
@group(0) @binding(1) var<storage, read_write> cells: array<vec2u>;
@group(0) @binding(2) var<storage, read> P: array<Props, 64>;
@group(0) @binding(3) var<storage, read_write> elec: array<u32>;
@group(0) @binding(4) var<storage, read_write> flash: array<f32>;
@group(0) @binding(5) var<storage, read_write> events: array<Event, 512>;
@group(0) @binding(6) var<storage, read_write> ctr: array<atomic<u32>, 80>;

const MAXP: u32 = 1536u;
var<workgroup> path: array<vec2f, 1536>;
var<workgroup> plen: u32;

fn passable(x: i32, y: i32) -> i32 {
  // 1 = free, 0 = hit, -1 = out of bounds
  if (x < 0 || x >= i32(U.W) || y >= i32(U.H)) { return -1; }
  if (y < 0) { return 1; }
  let k = P[c_elem(cells[u32(y) * U.W + u32(x)].x)].kind;
  if (k == K_EMPTY || k == K_GAS) { return 1; }
  return 0;
}

fn mark(p: vec2f, v: f32) {
  let x = i32(floor(p.x));
  let y = i32(floor(p.y));
  if (x < 0 || y < 0 || x >= i32(U.W) || y >= i32(U.H)) { return; }
  let i = u32(y) * U.W + u32(x);
  flash[i] = max(flash[i], v);
  let e = c_elem(cells[i].x);
  if (P[e].elec > 0.0) { elec[i] = 1u; }
}

fn rot(v: vec2f, a: f32) -> vec2f { let c = cos(a); let s = sin(a); return vec2f(v.x * c - v.y * s, v.x * s + v.y * c); }

@compute @workgroup_size(32)
fn main(@builtin(local_invocation_index) lid: u32) {
  let inten = U.p1.x;
  if (lid == 0u) {
    var rng = U.seed;
    var pos = U.p0.xy;
    let tgt = U.p0.zw;
    var n = 0u;
    var passed = false;
    var hit = false;
    var dir = vec2f(0.0, 1.0);
    loop {
      if (n >= MAXP - 8u) { break; }
      let toT = tgt - pos;
      var want = vec2f(0.0, 1.0);
      if (!passed && length(toT) > 6.0) { want = normalize(toT); } else { passed = true; }
      dir = normalize(mix(dir, rot(want, (rnd(&rng) - 0.5) * 1.9), 0.75));
      let seg = 2u + rndu(&rng) % 6u;
      for (var j = 0u; j < seg; j++) {
        pos += dir;
        let r = passable(i32(floor(pos.x)), i32(floor(pos.y)));
        if (r == -1) { hit = true; break; }
        path[n] = pos; n++;
        mark(pos, 3.2 * inten);
        if (r == 0) { hit = true; break; }
      }
      if (hit) { break; }
    }
    plen = n;
    if (hit && n > 0u) {
      let c = vec2i(floor(pos));
      for (var dy = -4; dy <= 4; dy++) {
        for (var dx = -4; dx <= 4; dx++) {
          let d = length(vec2f(f32(dx), f32(dy)));
          if (d > 4.5) { continue; }
          let x = c.x + dx;
          let y = c.y + dy;
          if (x < 0 || y < 0 || x >= i32(U.W) || y >= i32(U.H)) { continue; }
          let i = u32(y) * U.W + u32(x);
          let T = bitcast<f32>(cells[i].y) + 1700.0 * inten * (1.0 - d / 5.5);
          cells[i].y = bitcast<u32>(min(T, 5000.0));
          flash[i] = max(flash[i], 4.0 * inten);
          if (P[c_elem(cells[i].x)].elec > 0.0) { elec[i] = 1u; }
        }
      }
      let slot = atomicAdd(&ctr[EV_BASE + U.parity], 1u);
      if (slot < MAX_EVENTS) { events[U.parity * MAX_EVENTS + slot] = Event(pos, 3.5 * inten, 0u); }
    }
  }
  workgroupBarrier();
  let n = plen;
  if (lid == 0u || n < 20u) { return; }
  var rng = hash2(U.seed, lid * 977u);
  if (rnd(&rng) > 0.75) { return; }
  var pos = path[u32(rnd(&rng) * f32(n) * 0.85)];
  var dir = normalize(vec2f(select(-1.0, 1.0, rnd(&rng) < 0.5), 0.6 + rnd(&rng)));
  let len = 15u + rndu(&rng) % 70u;
  for (var j = 0u; j < len; j++) {
    if (j % 4u == 0u) { dir = normalize(rot(dir, (rnd(&rng) - 0.5) * 1.4) + vec2f(0.0, 0.15)); }
    pos += dir;
    let r = passable(i32(floor(pos.x)), i32(floor(pos.y)));
    if (r != 1) { break; }
    mark(pos, 1.6 * inten * (1.0 - f32(j) / f32(len)));
  }
}
