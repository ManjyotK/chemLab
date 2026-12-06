// Bloom (dual-filter downsample / tent upsample) and the final tonemap.

struct BU { v0: vec4f }   // src texel size x, y, upsample radius, karis (1 on first pass)
struct FU { v0: vec4f, v1: vec4f }   // bloom strength, exposure, time, grain | vignette, saturation, 0, 0

@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var<uniform> B: BU;

struct VO { @builtin(position) pos: vec4f, @location(0) uv: vec2f }

@vertex
fn vs(@builtin(vertex_index) i: u32) -> VO {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: VO;
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}

fn s(uv: vec2f) -> vec3f { return textureSampleLevel(src, samp, uv, 0.0).rgb; }
fn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn karis(c: vec3f) -> f32 { return 1.0 / (1.0 + luma(c)); }

@fragment
fn down(in: VO) -> @location(0) vec4f {
  let t = B.v0.xy;
  let uv = in.uv;
  let a = s(uv + t * vec2f(-2.0, -2.0)); let b = s(uv + t * vec2f(0.0, -2.0)); let c = s(uv + t * vec2f(2.0, -2.0));
  let d = s(uv + t * vec2f(-2.0, 0.0));  let e = s(uv);                        let f = s(uv + t * vec2f(2.0, 0.0));
  let g = s(uv + t * vec2f(-2.0, 2.0));  let h = s(uv + t * vec2f(0.0, 2.0));  let i = s(uv + t * vec2f(2.0, 2.0));
  let j = s(uv + t * vec2f(-1.0, -1.0)); let k = s(uv + t * vec2f(1.0, -1.0));
  let l = s(uv + t * vec2f(-1.0, 1.0));  let m = s(uv + t * vec2f(1.0, 1.0));
  var o: vec3f;
  if (B.v0.w > 0.5) {
    let g0 = (a + b + d + e) * 0.25; let g1 = (b + c + e + f) * 0.25;
    let g2 = (d + e + g + h) * 0.25; let g3 = (e + f + h + i) * 0.25;
    let g4 = (j + k + l + m) * 0.25;
    let w0 = karis(g0); let w1 = karis(g1); let w2 = karis(g2); let w3 = karis(g3); let w4 = karis(g4);
    o = (g0 * w0 * 0.125 + g1 * w1 * 0.125 + g2 * w2 * 0.125 + g3 * w3 * 0.125 + g4 * w4 * 0.5) /
        (w0 * 0.125 + w1 * 0.125 + w2 * 0.125 + w3 * 0.125 + w4 * 0.5);
  } else {
    o = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  }
  return vec4f(max(o, vec3f(0.0)), 1.0);
}

@fragment
fn up(in: VO) -> @location(0) vec4f {
  let t = B.v0.xy * B.v0.z;
  let uv = in.uv;
  var o = s(uv) * 4.0;
  o += (s(uv + vec2f(-t.x, 0.0)) + s(uv + vec2f(t.x, 0.0)) + s(uv + vec2f(0.0, -t.y)) + s(uv + vec2f(0.0, t.y))) * 2.0;
  o += s(uv + vec2f(-t.x, -t.y)) + s(uv + vec2f(t.x, -t.y)) + s(uv + vec2f(-t.x, t.y)) + s(uv + vec2f(t.x, t.y));
  return vec4f(o / 16.0, 1.0);
}

@group(0) @binding(3) var bloomTex: texture_2d<f32>;
@group(0) @binding(4) var<uniform> F: FU;

fn aces(x: vec3f) -> vec3f {
  let m1 = mat3x3f(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
  let m2 = mat3x3f(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
  let v = m1 * x;
  let a = v * (v + 0.0245786) - 0.000090537;
  let b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return clamp(m2 * (a / b), vec3f(0.0), vec3f(1.0));
}

fn toSrgb(c: vec3f) -> vec3f {
  return select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308));
}

@fragment
fn finalFs(in: VO) -> @location(0) vec4f {
  let hdr = textureSampleLevel(src, samp, in.uv, 0.0).rgb;
  let bl = textureSampleLevel(bloomTex, samp, in.uv, 0.0).rgb;
  var c = mix(hdr, bl, F.v0.x) * F.v0.y;
  c = aces(c);
  let l = luma(c);
  c = mix(vec3f(l), c, F.v1.y);
  let q = in.uv - 0.5;
  c *= 1.0 - F.v1.x * dot(q, q) * 1.6;
  var outc = toSrgb(max(c, vec3f(0.0)));
  let n = fract(sin(dot(in.pos.xy + F.v0.z * 61.7, vec2f(12.9898, 78.233))) * 43758.5453);
  outc += (n - 0.5) * F.v0.w;
  return vec4f(outc, 1.0);
}
