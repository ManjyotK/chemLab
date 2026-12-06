// 2D Radiance Cascades global illumination (after A. Sannikov).
// Cascade c: probes every 2^c light texels, 4^(c+1) directions, interval [L0(4^c-1)/3, L0(4^(c+1)-1)/3].
// Stored direction-first: the texture is a grid of 2^(c+1) x 2^(c+1) tiles, one per direction,
// each tile holding every probe for that direction. Upper cascades are merged with hardware
// bilinear filtering inside the matching direction tiles. Volumetric: emission + opacity.

struct RCU {
  v0: vec4f,   // world W, H, light W, H
  v1: vec4f,   // probes W, H (this cascade), probes W, H (upper)
  v2: vec4f,   // upper texture W, H, lightDiv, cascade index
  v3: vec4f,   // cascade count, L0, max lod, ground factor
  sky: vec4f,  // rgb zenith radiance, w = horizon fraction
  v5: vec4f,   // sky flash, sun/moon dir x, y, lobe sharpness
  sun: vec4f,  // sun/moon radiance rgb, 0
}

@group(0) @binding(0) var<uniform> R: RCU;
@group(0) @binding(1) var scene: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var upper: texture_2d<f32>;
@group(0) @binding(4) var outTex: texture_storage_2d<rgba16float, write>;

const TAU: f32 = 6.28318530718;

fn sky(dir: vec2f) -> vec3f {
  let up = clamp(-dir.y, 0.0, 1.0);
  let s = R.sky.rgb * (R.sky.w + (1.0 - R.sky.w) * sqrt(up));
  let fl = R.v5.x;
  let sd = normalize(R.v5.yz);
  let lobe = pow(max(dot(dir, sd), 0.0), R.v5.w);
  return s + R.sun.rgb * lobe + vec3f(0.6, 0.65, 1.0) * fl * (0.3 + up);
}

@compute @workgroup_size(8, 8)
fn cascade(@builtin(global_invocation_id) gid: vec3u) {
  let c = u32(R.v2.w);
  let tiles = 1u << (c + 1u);
  let PW = u32(R.v1.x);
  let PH = u32(R.v1.y);
  if (gid.x >= tiles * PW || gid.y >= tiles * PH) { return; }
  let tile = vec2u(gid.x / PW, gid.y / PH);
  let probe = vec2u(gid.x % PW, gid.y % PH);
  let d = tile.y * tiles + tile.x;
  let nd = tiles * tiles;
  let ang = (f32(d) + 0.5) * TAU / f32(nd);
  let dir = vec2f(cos(ang), sin(ang));
  let spacing = f32(1u << c);
  let ld = R.v2.z;
  let world = R.v0.xy;
  let origin = (vec2f(probe) + 0.5) * spacing * ld;
  let L0 = R.v3.y;
  var a = L0 * (pow(4.0, f32(c)) - 1.0) / 3.0 * ld;
  let b = L0 * (pow(4.0, f32(c) + 1.0) - 1.0) / 3.0 * ld;
  if (c == 0u) { a = 0.55 * ld; }
  let stepLen = max(spacing * ld * select(0.85, 1.1, c >= 3u), 0.75);
  let steps = clamp(u32(ceil((b - a) / stepLen)), 1u, 24u);
  let sl = (b - a) / f32(steps);
  let lod = clamp(log2(max(sl, 1.0)), 0.0, R.v3.z);
  var rad = vec3f(0.0);
  var T = 1.0;
  for (var s = 0u; s < steps; s++) {
    let tt = a + (f32(s) + 0.5) * sl;
    let pw = origin + dir * tt;
    if (pw.y < 0.0 || pw.x < 0.0 || pw.x >= world.x) {
      rad += T * sky(dir);
      T = 0.0;
      break;
    }
    if (pw.y >= world.y) { T = 0.0; break; }
    let smp = textureSampleLevel(scene, samp, pw / world, lod);
    let o = clamp(smp.a, 0.0, 0.999);
    let tr = pow(1.0 - o, sl);
    let w = select(sl, (1.0 - tr) / o, o > 0.0005);
    rad += T * smp.rgb * w;
    T *= tr;
    if (T < 0.004) { T = 0.0; break; }
  }
  if (T > 0.0) {
    if (c + 1u < u32(R.v3.x)) {
      let tilesU = tiles * 2u;
      let PWu = R.v1.z;
      let PHu = R.v1.w;
      let pos = clamp((vec2f(probe) + 0.5) * 0.5, vec2f(0.5), vec2f(PWu, PHu) - 0.5);
      var acc = vec3f(0.0);
      for (var k = 0u; k < 4u; k++) {
        let du = d * 4u + k;
        let tu = vec2f(f32(du % tilesU), f32(du / tilesU));
        let uv = (tu * vec2f(PWu, PHu) + pos) / R.v2.xy;
        acc += textureSampleLevel(upper, samp, uv, 0.0).rgb;
      }
      rad += T * acc * 0.25;
    } else {
      rad += T * sky(dir);
    }
  }
  textureStore(outTex, vec2i(gid.xy), vec4f(rad, 1.0));
}

// Average the 4 directions of cascade 0 into per-texel irradiance.
@compute @workgroup_size(8, 8)
fn resolve(@builtin(global_invocation_id) gid: vec3u) {
  let LW = u32(R.v0.z);
  let LH = u32(R.v0.w);
  if (gid.x >= LW || gid.y >= LH) { return; }
  let p = vec2i(gid.xy);
  let o = vec2i(i32(LW), i32(LH));
  let s = textureLoad(upper, p, 0).rgb + textureLoad(upper, p + vec2i(o.x, 0), 0).rgb +
          textureLoad(upper, p + vec2i(0, o.y), 0).rgb + textureLoad(upper, p + o, 0).rgb;
  // emissive cells light their own neighbourhood (bleeds into adjacent solids via the mip chain)
  let em = textureSampleLevel(scene, samp, (vec2f(p) + 0.5) / vec2f(f32(LW), f32(LH)), 0.0).rgb;
  textureStore(outTex, p, vec4f(s * 0.25 + em * 0.6, 1.0));
}

