// Composites materials, GI and the backdrop into an HDR image at screen resolution.

struct CU {
  v0: vec4f,   // camera origin x, y (world px), zoom (screen px per cell), time
  v1: vec4f,   // world W, H, view mode, exposure
  v2: vec4f,   // screen W, H, backdrop mode, sky flash
  skyTop: vec4f,   // rgb, ambient light
  skyHor: vec4f,   // rgb, star amount
  sun: vec4f,      // dir x, y, enabled
  sunCol: vec4f,
}

@group(0) @binding(0) var<uniform> C: CU;
@group(0) @binding(1) var albedo: texture_2d<f32>;
@group(0) @binding(2) var emis: texture_2d<f32>;
@group(0) @binding(3) var irr: texture_2d<f32>;
@group(0) @binding(4) var misc: texture_2d<f32>;
@group(0) @binding(5) var samp: sampler;

struct VO { @builtin(position) pos: vec4f, @location(0) uv: vec2f }

@vertex
fn vs(@builtin(vertex_index) i: u32) -> VO {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: VO;
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}

fn h21(p: vec2f) -> f32 {
  var q = fract(p * vec2f(123.34, 456.21));
  q += dot(q, q + 45.32);
  return fract(q.x * q.y);
}

fn vn(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2f(1.0, 0.0)), u.x), mix(h21(i + vec2f(0.0, 1.0)), h21(i + vec2f(1.0, 1.0)), u.x), u.y);
}

fn backdrop(wp: vec2f, light: vec3f, in_px: vec2f) -> vec3f {
  let world = C.v1.xy;
  let mode = C.v2.z;
  let t = C.v0.w;
  if (mode < 0.5) {
    // night sky
    let h = clamp(wp.y / world.y, 0.0, 1.0);
    var col = mix(C.skyTop.rgb, C.skyHor.rgb, pow(h, 1.4));
    let sp = in_px / 2.0;
    let cell = floor(sp);
    let r = h21(cell);
    if (r > 0.9965) {
      let f = fract(sp) - 0.5;
      let tw = 0.55 + 0.45 * sin(t * (1.0 + r * 3.0) + r * 50.0);
      let core = exp(-dot(f, f) * 18.0);
      col += vec3f(0.85, 0.9, 1.0) * C.skyHor.w * tw * (1.0 - h * 0.7) * core * (r - 0.9965) * 500.0;
    }
    col += vec3f(0.6, 0.65, 1.0) * C.v2.w * 0.25 * (1.0 - h);
    if (C.sun.z > 0.5) {
      // disc placed along the light direction from the view centre, in screen space
      let nd = normalize(C.sun.xy);
      let sc = C.v2.xy * vec2f(0.5 + nd.x * 0.38, 0.5 + nd.y * 0.46);
      let d = length(in_px - sc) / (C.v2.y * 0.028);
      let disc = smoothstep(1.0, 0.92, d);
      let halo = exp(-d * 0.55) * 0.12 + exp(-d * 0.12) * 0.03;
      col += C.sunCol.rgb * (disc * 0.9 + halo);
    }
    return col + light * 0.05;
  } else if (mode < 1.5) {
    // cave rock wall, lit by the scene
    let n = vn(wp * 0.07) * 0.55 + vn(wp * 0.21) * 0.3 + vn(wp * 0.9) * 0.15;
    let rock = mix(vec3f(0.09, 0.08, 0.075), vec3f(0.3, 0.25, 0.21), n);
    return rock * light * 0.6 + vec3f(0.003, 0.003, 0.005);
  } else {
    // laboratory tiles
    let g = fract(wp / 24.0);
    let line = max(smoothstep(0.96, 1.0, g.x), smoothstep(0.96, 1.0, g.y));
    let n = vn(wp * 0.3) * 0.08;
    let tile = mix(vec3f(0.11, 0.12, 0.13) + n, vec3f(0.05, 0.05, 0.06), line);
    return tile * light * 0.6 + vec3f(0.004, 0.004, 0.006);
  }
}

@fragment
fn fs(in: VO) -> @location(0) vec4f {
  let world = C.v1.xy;
  let wp = C.v0.xy + in.pos.xy / C.v0.z;
  let t = C.v0.w;
  if (wp.x < 0.0 || wp.y < 0.0 || wp.x >= world.x || wp.y >= world.y) {
    return vec4f(0.0, 0.0, 0.0, 1.0);
  }
  var wq = wp;
  let hc = vec2i(clamp(floor(wp + vec2f(0.0, 2.0)), vec2f(0.0), world - 1.0));
  let haze = textureLoad(misc, hc, 0).r;
  if (haze > 0.01) {
    wq += vec2f(sin(wp.y * 0.45 + t * 9.0) + 0.5 * sin(wp.y * 1.3 - t * 13.0), cos(wp.x * 0.37 + t * 7.0)) * haze * 1.1;
    wq = clamp(wq, vec2f(0.0), world - 0.01);
  }
  let cell = vec2i(floor(wq));
  let a = textureLoad(albedo, cell, 0);
  let e = textureLoad(emis, cell, 0).rgb;
  if (C.v1.z == 1.0) {
    return vec4f(e * C.v1.w, 1.0);
  }
  let uv = wq / world;
  var li = textureSampleLevel(irr, samp, uv, 0.0).rgb;
  let opq = textureLoad(emis, cell, 0).a;
  if (opq > 0.3) {
    // Solids only receive light on their skin; scatter nearby open-air light into them with a soft
    // depth falloff using the irradiance mip pyramid.
    let l1 = textureSampleLevel(irr, samp, uv, 1.0).rgb * 1.5;
    let l2 = textureSampleLevel(irr, samp, uv, 2.0).rgb * 1.3;
    let l3 = textureSampleLevel(irr, samp, uv, 3.0).rgb * 1.1;
    let l4 = textureSampleLevel(irr, samp, uv, 4.0).rgb * 0.95;
    let l5 = textureSampleLevel(irr, samp, uv, 5.0).rgb * 0.8;
    let l6 = textureSampleLevel(irr, samp, uv, 6.0).rgb * 0.62;
    let l7 = textureSampleLevel(irr, samp, uv, 7.0).rgb * 0.45;
    let l5b = max(l5, max(l6, l7));
    li = max(li, max(max(l1, l2), max(max(l3, l4), l5b)));
  }
  li += vec3f(C.skyTop.w);
  if (C.v1.z == 2.0) { return vec4f(li, 1.0); }
  if (C.v1.z == 3.0) { return vec4f(textureSampleLevel(irr, samp, uv, 3.0).rgb, 1.0); }
  if (C.v1.z == 4.0) { return vec4f(a.rgb, 1.0); }
  if (C.v1.z == 5.0) { return vec4f(vec3f(opq), 1.0); }
  let bg = backdrop(wq, li, in.pos.xy);
  // slight per-cell bevel so piles read as grains
  let col = mix(bg, a.rgb * li, clamp(a.a, 0.0, 1.0)) + e;
  return vec4f(col * C.v1.w, 1.0);
}
