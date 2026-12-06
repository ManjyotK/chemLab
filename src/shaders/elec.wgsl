// Electricity: a Wireworld-style excitable medium living on conductive cells.
// 0 = ready, 1 = spark head, 2..5 = refractory tail. Runs several times per frame.

@group(0) @binding(0) var<uniform> U: Sim;
@group(0) @binding(1) var<storage, read> cells: array<vec2u>;
@group(0) @binding(2) var<storage, read> P: array<Props, 64>;
@group(0) @binding(3) var<storage, read> src: array<u32>;
@group(0) @binding(4) var<storage, read_write> dst: array<u32>;

@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= U.W || gid.y >= U.H) { return; }
  let idx = gid.y * U.W + gid.x;
  let e = c_elem(cells[idx].x);
  let p = P[e];
  if (p.elec <= 0.0) { dst[idx] = 0u; return; }
  let s = src[idx];
  var o = 0u;
  if (s == 1u) {
    o = 2u;
  } else if (s >= 2u) {
    o = s + 1u;
    if (o > 5u) { o = 0u; }
  } else {
    if (e == E_BATTERY) {
      if (U.p2.y % 6u == 0u) { o = 1u; }
    } else {
      var n = 0u;
      for (var dy = -1; dy <= 1; dy++) {
        for (var dx = -1; dx <= 1; dx++) {
          if (dx == 0 && dy == 0) { continue; }
          let x = i32(gid.x) + dx;
          let y = i32(gid.y) + dy;
          if (x < 0 || y < 0 || x >= i32(U.W) || y >= i32(U.H)) { continue; }
          if (src[u32(y) * U.W + u32(x)] == 1u) { n++; }
        }
      }
      if (n > 0u) {
        var r = hash2(idx, U.seed);
        let pr = 1.0 - pow(1.0 - p.elec, f32(n));
        if (rnd(&r) < pr) { o = 1u; }
      }
    }
  }
  dst[idx] = o;
}
