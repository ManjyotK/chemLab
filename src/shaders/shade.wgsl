// Converts the cell grid into material textures: albedo (+coverage), emission (+light opacity)
// and misc (heat haze, kind). Emission feeds the radiance-cascade GI.
// U.p0 = (viewMode, skyFlash, 0, 0)

@group(0) @binding(0) var<uniform> U: Sim;
@group(0) @binding(1) var<storage, read> cells: array<vec2u>;
@group(0) @binding(2) var<storage, read> P: array<Props, 64>;
@group(0) @binding(3) var<storage, read> elec: array<u32>;
@group(0) @binding(4) var<storage, read_write> flash: array<f32>;
@group(0) @binding(5) var<storage, read> pbuf: array<u32>;
@group(0) @binding(6) var albedoOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(7) var emisOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(8) var miscOut: texture_storage_2d<rgba8unorm, write>;

fn vhash(p: vec2f) -> f32 {
  let h = pcg(u32(i32(floor(p.x)) + 32768) * 1973u + u32(i32(floor(p.y)) + 32768) * 9277u);
  return f32(h & 0xffffu) / 65535.0;
}
fn vnoise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(vhash(i), vhash(i + vec2f(1.0, 0.0)), u.x), mix(vhash(i + vec2f(0.0, 1.0)), vhash(i + vec2f(1.0, 1.0)), u.x), u.y);
}

fn blackbody(T: f32) -> vec3f {
  let t = T - 480.0;
  if (t <= 0.0) { return vec3f(0.0); }
  let r = min(t / 350.0, 1.0);
  let g = pow(clamp((t - 250.0) / 900.0, 0.0, 1.0), 1.4);
  let b = pow(clamp((t - 900.0) / 1500.0, 0.0, 1.0), 1.6);
  let inten = min(pow(t / 600.0, 1.6) * 0.7, 14.0);
  return vec3f(r, g * 0.85, b * 0.8) * inten;
}

fn fireCol(t: f32) -> vec3f {
  let c = mix(vec3f(0.85, 0.08, 0.01), vec3f(1.0, 0.42, 0.06), smoothstep(0.08, 0.45, t));
  let c2 = mix(c, vec3f(1.0, 0.85, 0.45), smoothstep(0.55, 1.0, t));
  return c2 * (0.35 + 3.2 * t * t);
}

fn thermal(T: f32) -> vec3f {
  let t = clamp((T + 50.0) / 1650.0, 0.0, 1.0);
  let c0 = vec3f(0.02, 0.02, 0.12);
  let c1 = vec3f(0.2, 0.05, 0.6);
  let c2 = vec3f(0.85, 0.1, 0.45);
  let c3 = vec3f(1.0, 0.55, 0.05);
  let c4 = vec3f(1.0, 1.0, 0.8);
  if (T < 0.0) { return mix(vec3f(0.3, 0.9, 1.0), c0, clamp((T + 200.0) / 200.0, 0.0, 1.0)); }
  if (t < 0.25) { return mix(c0, c1, t * 4.0); }
  if (t < 0.5) { return mix(c1, c2, (t - 0.25) * 4.0); }
  if (t < 0.75) { return mix(c2, c3, (t - 0.5) * 4.0); }
  return mix(c3, c4, (t - 0.75) * 4.0);
}

@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= U.W || gid.y >= U.H) { return; }
  let idx = gid.y * U.W + gid.x;
  let c = cells[idx];
  var e = c_elem(c.x);
  var seed = c_seed(c.x);
  var life = c_life(c.x);
  var fl = c_flags(c.x);
  var T = bitcast<f32>(c.y);
  let es = elec[idx];
  let fx = f32(gid.x);
  let fy = f32(gid.y);
  let t = U.time;
  var flv = flash[idx];
  if (flv > 0.001) { flash[idx] = flv * 0.8; } else if (flv != 0.0) { flash[idx] = 0.0; }

  var bright = 1.0;
  var isParticle = false;
  if (e == E_EMPTY) {
    let pb = pbuf[idx];
    if (pb != 0u) {
      e = pb & 0xffu;
      bright = f32((pb >> 8u) & 0xffu) / 255.0;
      T = f32(pb >> 16u) - 300.0;
      seed = (gid.x * 31u + gid.y * 17u) & 0xffu;
      life = 60u;
      fl = 0u;
      isParticle = true;
    }
  }

  var alb = vec3f(0.0);
  var vis = 0.0;
  var em = vec3f(0.0);
  var op = 0.0;
  var haze = 0.0;
  var kindc = 0.0;
  if (e != E_EMPTY) {
    let p = P[e];
    let n = f32(seed) / 255.0;
    alb = mix(p.colA.rgb, p.colB.rgb, n);
    vis = p.colA.w;
    op = p.colB.w;
    em = p.emit.rgb;
    kindc = f32(p.kind) / 4.0;
    let rm = bitcast<u32>(p.emit.w);
    if (rm == RM_FIRE) {
      let lt = clamp(f32(life) / 70.0, 0.0, 1.0);
      let flick = 0.75 + 0.5 * vnoise(vec2f(fx * 0.3, fy * 0.3 + t * 6.0));
      em = fireCol(lt) * 3.6 * flick;
      alb = em * 0.05;
      vis = 0.5 + 0.5 * lt;
    } else if (rm == RM_LAVA) {
      let nn = vnoise(vec2f(fx * 0.11 + t * 0.35, fy * 0.11 - t * 0.2)) * 0.6 + vnoise(vec2f(fx * 0.37, fy * 0.37 + t * 0.8)) * 0.4;
      let heat = clamp((T - 800.0) / 700.0, 0.15, 1.3);
      em = p.emit.rgb * (0.35 + 1.1 * nn * nn) * heat + blackbody(T) * 0.25;
      alb = mix(vec3f(0.08, 0.02, 0.01), alb, nn);
    } else if (rm == RM_WATER) {
      let sh = 0.9 + 0.12 * sin(t * 1.7 + fx * 0.21 + fy * 0.13 + n * 6.0);
      alb *= sh;
      if (gid.y > 0u) {
        let above = c_elem(cells[idx - U.W].x);
        if (P[above].kind == K_EMPTY || P[above].kind == K_GAS) { alb = mix(alb, vec3f(0.55, 0.75, 0.95), 0.45); vis = min(vis + 0.15, 1.0); }
      }
    } else if (rm == RM_NEON) {
      if (es >= 1u) { em = vec3f(1.0, 0.12, 0.48) * (7.0 - f32(es) * 0.5) * (0.92 + 0.08 * sin(t * 120.0)); }
      else { em = vec3f(0.25, 0.02, 0.1) * 0.15; }
      alb = mix(alb, vec3f(1.0, 0.6, 0.85), select(0.0, 0.6, es > 0u));
    } else if (rm == RM_EMBER) {
      let flick = 0.6 + 0.6 * vnoise(vec2f(fx * 0.7 + t * 3.0, fy * 0.7));
      em = p.emit.rgb * flick * (f32(life) / 60.0 + 0.3);
    } else if (rm == RM_GLASS) {
      let hl = smoothstep(0.92, 1.0, fract((fx + fy) * 0.045));
      alb += vec3f(hl * 0.4);
      vis += hl * 0.4;
    } else if (rm == RM_METAL) {
      let sheen = 0.82 + 0.3 * smoothstep(0.3, 0.9, sin((fx - fy) * 0.08 + n));
      alb *= sheen;
    } else if (rm == RM_PLANT) {
      alb *= 0.8 + 0.35 * vnoise(vec2f(fx * 0.5, fy * 0.5));
    } else if (rm == RM_ACID) {
      em *= 0.6 + 0.5 * sin(t * 2.5 + n * 6.28 + fx * 0.1);
    } else if (rm == RM_MOLTEN) {
      em = p.emit.rgb * 0.4 + blackbody(T) * 0.6;
    } else if (rm == RM_BATTERY) {
      let stripe = select(0.0, 1.0, (gid.y % 6u) < 2u);
      alb = mix(alb, vec3f(0.85, 0.65, 0.1), stripe * 0.6);
      em = p.emit.rgb * (0.5 + select(0.0, 5.0, es == 1u));
    } else if (rm == RM_TORCH) {
      em = p.emit.rgb * (0.75 + 0.5 * vnoise(vec2f(fx * 0.3, t * 8.0)));
    } else if (rm == RM_CLONE || rm == RM_VOID) {
      em *= 0.6 + 0.6 * sin(t * 3.0 + (fx + fy) * 0.2);
    } else if (rm == RM_CLOUD) {
      let nn = vnoise(vec2f(fx * 0.06 + t * 0.05, fy * 0.08));
      alb *= 0.7 + 0.5 * nn;
      vis *= 0.6 + 0.5 * nn;
    } else if (rm == RM_SMOKE) {
      vis *= clamp(f32(life) / 120.0, 0.2, 1.0);
    } else if (rm == RM_STEAM) {
      vis *= 0.6 + 0.4 * vnoise(vec2f(fx * 0.2, fy * 0.2 - t));
    } else if (rm == RM_ICE) {
      alb += vec3f(smoothstep(0.85, 1.0, n) * 0.3);
    }
    if ((fl & FL_BURNING) != 0u) {
      let flick = vnoise(vec2f(fx * 0.5, fy * 0.5 - t * 7.0));
      em += fireCol(0.35 + 0.5 * flick) * 1.6;
      alb *= 0.5;
    }
    if (p.kind != K_GAS && T > 480.0 && rm != RM_LAVA && rm != RM_MOLTEN) { em += blackbody(T); }
    if (es == 1u && rm != RM_NEON) {
      if (p.kind == K_LIQUID) { em += vec3f(0.35, 0.85, 1.6) * 3.5; } else { em += vec3f(0.55, 0.75, 1.6) * 5.0; }
    } else if (es >= 2u && rm != RM_NEON) {
      em += vec3f(0.25, 0.45, 1.2) * (1.2 / f32(es));
    }
    if (isParticle) {
      alb *= bright;
      em *= bright;
      vis = max(vis, 0.85) * bright;
      if (e == E_FIRE) { em = fireCol(1.0) * 2.5 * bright; vis = bright; }
      op = op * bright;
    }
  }
  if (P[e].kind == K_EMPTY || P[e].kind == K_GAS) {
    haze = clamp((T - 160.0) / 900.0, 0.0, 1.0);
  }
  if (flv > 0.01) {
    em += vec3f(0.72, 0.72, 1.0) * flv * 3.0;
  }
  if (U.p0.x == 1.0) {
    alb = vec3f(0.0);
    em = thermal(T) * select(1.0, 0.25, e == E_EMPTY);
    vis = 1.0;
  }
  textureStore(albedoOut, vec2i(gid.xy), vec4f(alb, vis));
  textureStore(emisOut, vec2i(gid.xy), vec4f(em, op));
  textureStore(miscOut, vec2i(gid.xy), vec4f(haze, kindc, select(0.0, 1.0, es > 0u), 0.0));
}
