// Core cellular automaton: Margolus 2x2 blocks. Each thread exclusively owns one block for
// the whole pass, so reactions, heat exchange and movement are race-free and done in place.
// The block grid shifts by (1,1) every other pass so information crosses block borders.

@group(0) @binding(0) var<uniform> U: Sim;
@group(0) @binding(1) var<storage, read_write> cells: array<vec2u>;
@group(0) @binding(2) var<storage, read> P: array<Props, 64>;
@group(0) @binding(3) var<storage, read> RX: array<vec4u>;
@group(0) @binding(4) var<storage, read_write> elec: array<u32>;
@group(0) @binding(5) var<storage, read> airv: array<vec2f>;
@group(0) @binding(6) var<storage, read_write> parts: array<Particle>;
@group(0) @binding(7) var<storage, read_write> ctr: array<atomic<u32>, 80>;
@group(0) @binding(8) var<storage, read_write> events: array<Event, 512>;
@group(0) @binding(9) var<storage, read_write> flash: array<f32>;

var<workgroup> wstat: array<atomic<u32>, 32>;

var<private> cw: array<u32, 4>;
var<private> ct: array<f32, 4>;
var<private> ce: array<u32, 4>;
var<private> valid: array<bool, 4>;
var<private> moved: array<bool, 4>;
var<private> wx: array<i32, 4>;
var<private> wy: array<i32, 4>;
var<private> rng: u32;
var<private> lstat: array<u32, 16>;
var<private> mir: bool;

fn rp() -> f32 { rng = pcg(rng); return f32(rng >> 8u) * (1.0 / 16777216.0); }
fn rpu() -> u32 { rng = pcg(rng); return rng; }

fn el(i: u32) -> u32 { if (!valid[i]) { return E_BOUND; } return c_elem(cw[i]); }
fn kindOf(e: u32) -> u32 { return P[e].kind; }
fn dens(e: u32) -> f32 { return P[e].density; }
fn stat(k: u32) { lstat[k] += 1u; }

fn spawnTemp(e: u32, T: f32) -> f32 {
  let t0 = P[e].temp0;
  if (t0 > 25.0) { return max(T, t0); }
  if (t0 < 15.0) { return min(T, t0); }
  return T;
}

// Replace local cell i with a fresh cell of element e (keeps temperature, adjusted by temp0).
fn spawn(i: u32, e: u32) {
  if (e == 0u) { cw[i] = 0u; return; }
  let p = P[e];
  var life = 0u;
  var fl = 0u;
  if (p.lifeMax > 0u) { life = p.lifeMin + rpu() % (p.lifeMax - p.lifeMin + 1u); }
  if (e == E_EMBER) { fl = FL_BURNING; life = p.fuel; }
  if (p.kind == K_LIQUID && rp() < 0.5) { fl |= FL_DIR; }
  cw[i] = mk_word(e, rpu(), life, fl);
  ct[i] = spawnTemp(e, ct[i]);
}

fn worldPos(i: u32) -> vec2f { return vec2f(f32(wx[i]) + 0.5, f32(wy[i]) + 0.5); }

fn emitParticleAged(pos: vec2f, vel: vec2f, word: u32, temp: f32, age: f32) -> bool {
  let idx = atomicAdd(&ctr[PC_BASE + U.p2.x], 1u);
  if (idx >= U.maxParticles) { return false; }
  parts[idx] = Particle(pos, vel, word, temp, age, 0.0);
  return true;
}
fn emitParticle(pos: vec2f, vel: vec2f, word: u32, temp: f32) -> bool { return emitParticleAged(pos, vel, word, temp, 0.0); }

fn detonate(i: u32) {
  let e = el(i);
  let pw = P[e].explode;
  // big charges always make a blast; grains of powder mostly just flash into fire and heat
  // their neighbours, so a pile goes off as a rolling chain rather than thousands of blasts
  if (pw >= 8.0 || rp() < 0.12) {
    let slot = atomicAdd(&ctr[EV_BASE + U.parity], 1u);
    if (slot < MAX_EVENTS) {
      events[U.parity * MAX_EVENTS + slot] = Event(worldPos(i), pw, e);
    }
  }
  cw[i] = 0u;
  spawn(i, E_FIRE);
  ct[i] = 1600.0 + pw * 60.0;
  stat(S_BOOM);
}

// ---------------------------------------------------------------- per-cell update
fn unary(i: u32) {
  if (!valid[i]) { return; }
  var w = cw[i];
  let e = c_elem(w);
  var T = ct[i];
  if (e == E_EMPTY) {
    T += (U.ambient - T) * 0.01;
    if (wy[i] == 0 && U.rain > 0.0 && rp() < U.rain) {
      if (U.ambient < 0.0) { spawn(i, E_SNOW); } else { spawn(i, E_WATER); }
      ct[i] = U.ambient;
      return;
    }
    ct[i] = T;
    return;
  }
  let p = P[e];
  let es = ce[i];
  if (p.kind == K_GAS && e != E_FIRE) { T += (U.ambient - T) * 0.004; }

  // electricity flowing through this cell
  if (es == 1u) {
    stat(S_ZAP);
    if (e == E_WATER || e == E_SALTWATER) {
      T += 3.0;
      if (rp() < 0.0012) { spawn(i, E_HYDROGEN); ct[i] = T; return; }
    } else if (e == E_METAL || e == E_MOLTEN_METAL || e == E_ACID) {
      T += 0.5;
    }
  }

  // limited-lifetime elements
  if (p.lifeMax > 0u && rp() < p.lifeRate) {
    let l = c_life(w);
    if (l <= 1u) {
      if (e == E_FIRE) {
        if (rp() < 0.1) { spawn(i, E_SMOKE); ct[i] = T * 0.4; } else { cw[i] = 0u; ct[i] = T * 0.5; }
      } else {
        spawn(i, p.decayInto);
      }
      return;
    }
    w = set_life(w, l - 1u);
  }
  if (e == E_FIRE) { T = max(T, 350.0 + f32(c_life(w)) * 10.0); }
  if (e == E_TORCH) { T = max(T, 800.0); }

  // phase transitions
  if (T > p.highT && rp() < p.highP) {
    cw[i] = w; ct[i] = T;
    let into = p.highInto;
    spawn(i, into);
    if (P[into].kind == K_GAS) { stat(S_HISS); }
    return;
  }
  if (T < p.lowT && rp() < p.lowP) {
    cw[i] = w; ct[i] = T;
    spawn(i, p.lowInto);
    if (p.lowInto == E_ICE) { stat(S_FREEZE); }
    return;
  }

  // combustion
  var f = c_flags(w);
  if (p.igniteT > 0.0 && (f & FL_BURNING) == 0u && T > p.igniteT) {
    if (p.explode > 0.0) { cw[i] = w; ct[i] = T; detonate(i); return; }
    if (rp() < 0.3) { f |= FL_BURNING; w = set_flags(w, f); w = set_life(w, p.fuel); }
  }
  if ((f & FL_BURNING) != 0u) {
    T = mix(T, p.burnTemp, 0.2);
    stat(S_CRACKLE);
    if (rp() < p.burnRate) {
      let l = c_life(w);
      if (l == 0u) {
        cw[i] = w; ct[i] = T;
        spawn(i, p.burnInto);
        return;
      }
      w = set_life(w, l - 1u);
    }
  }
  cw[i] = w;
  ct[i] = T;
}

fn isBurning(i: u32) -> bool { return (c_flags(cw[i]) & FL_BURNING) != 0u; }

// ---------------------------------------------------------------- special behaviours
fn special(i: u32) {
  if (!valid[i]) { return; }
  let e = c_elem(cw[i]);
  let up = i ^ 2u;          // vertical neighbour within the block
  let side = i ^ 1u;        // horizontal neighbour
  let isBottom = i >= 2u;
  if (e == E_TORCH) {
    if (isBottom && el(up) == E_EMPTY && rp() < 0.5) { spawn(up, E_FIRE); }
    if (el(side) == E_EMPTY && rp() < 0.05) { spawn(side, E_FIRE); }
    return;
  }
  if (e == E_CLONE) {
    let tgt = c_life(cw[i]);
    if (tgt == 0u) {
      for (var k = 0u; k < 4u; k++) {
        let o = el(k);
        if (k != i && o != E_EMPTY && o != E_CLONE && o != E_WALL && o != E_VOID && o != E_BOUND) {
          cw[i] = set_life(cw[i], o);
          break;
        }
      }
    } else {
      for (var k = 0u; k < 4u; k++) {
        if (k != i && el(k) == E_EMPTY && rp() < 0.06) { spawn(k, tgt); }
      }
    }
    return;
  }
  if (e == E_SEED) {
    if (!isBottom) {
      let below = el(up);
      if ((below == E_DIRT || below == E_SAND || below == E_PLANT) && rp() < 0.03) {
        cw[i] = mk_word(E_STEM, rpu(), 30u + rpu() % 70u, 0u);
      }
    }
    return;
  }
  if (e == E_STEM) {
    let life = c_life(cw[i]);
    if (isBottom) {
      let a = el(up);
      if (a == E_EMPTY) {
        if (rp() < 0.12) {
          if (life <= 1u) {
            cw[up] = mk_word(E_PLANT, rpu(), 7u, 0u); ct[up] = ct[i];
            cw[i] = mk_word(E_WOOD, rpu(), 0u, 0u);
          } else {
            cw[up] = mk_word(E_STEM, rpu(), life - 1u, 0u); ct[up] = ct[i];
            cw[i] = mk_word(E_WOOD, rpu(), 0u, 0u);
            // branch sideways-up
            let diag = up ^ 1u;
            if (life > 12u && life < 60u && el(diag) == E_EMPTY && rp() < 0.06) {
              cw[diag] = mk_word(E_STEM, rpu(), life / 3u, 0u); ct[diag] = ct[i];
            }
          }
          stat(S_GROW);
        }
      } else if (a != E_STEM && rp() < 0.02) {
        cw[i] = mk_word(E_PLANT, rpu(), 6u, 0u);
      }
    }
    return;
  }
  if (e == E_PLANT) {
    let gen = c_life(cw[i]);
    if (gen > 0u && !isBurning(i)) {
      for (var k = 0u; k < 4u; k++) {
        if (k != i && el(k) == E_EMPTY && rp() < 0.05) {
          cw[k] = mk_word(E_PLANT, rpu(), gen - 1u, 0u); ct[k] = ct[i];
        }
      }
      if (rp() < 0.1) { cw[i] = set_life(cw[i], 0u); }
    }
    return;
  }
  if (e == E_CLOUD) {
    if (!isBottom && el(up) == E_EMPTY && rp() < 0.0012) {
      if (ct[i] < 0.0 || U.ambient < 0.0) { spawn(up, E_SNOW); } else { spawn(up, E_WATER); ct[up] = U.ambient; }
    }
    return;
  }
  if (e == E_WOOD && isBurning(i)) {
    if (!isBottom && el(up) == E_EMPTY && rp() < 0.003) { spawn(up, E_EMBER); }
    return;
  }
}

// ---------------------------------------------------------------- pair interactions
fn heatx(a: u32, b: u32, wgt: f32) {
  let ea = el(a);
  let eb = el(b);
  let k = min(P[ea].conduct, P[eb].conduct) * wgt;
  if (k <= 0.0) { return; }
  let ca = P[ea].heatcap;
  let cb = P[eb].heatcap;
  let q = k * (ct[a] - ct[b]);
  ct[a] -= q * cb / (ca + cb);
  ct[b] += q * ca / (ca + cb);
}

fn burnPair(a: u32, b: u32) {
  // a is burning
  let eb = el(b);
  if (eb == E_EMPTY) {
    let above = (b ^ 2u) == a && b < 2u;
    var pf = 0.06;
    if (above) { pf = 0.3; }
    if (rp() < pf) { spawn(b, E_FIRE); ct[b] = max(ct[b], P[el(a)].burnTemp); }
  } else if (eb == E_WATER || eb == E_SALTWATER || eb == E_SNOW || eb == E_FROST || eb == E_CRYO) {
    if (rp() < 0.3) {
      cw[a] = set_flags(cw[a], c_flags(cw[a]) & ~FL_BURNING);
      ct[a] = min(ct[a], 120.0);
      if (rp() < 0.5) { spawn(b, E_STEAM); }
      stat(S_SIZZLE);
    }
  }
}

fn sparkPair(a: u32, b: u32) {
  // a carries a spark (head)
  let eb = el(b);
  let pb = P[eb];
  if (pb.explode > 0.0 && pb.igniteT > 0.0) { ct[b] = max(ct[b], pb.igniteT + 50.0); }
  else if (pb.igniteT > 0.0) { ct[b] += 40.0; }
}

fn pair(a: u32, b: u32, wgt: f32) {
  if (!valid[a] || !valid[b]) { return; }
  let ea = el(a);
  let eb = el(b);
  heatx(a, b, wgt);
  if (ea == E_EMPTY && eb == E_EMPTY) {
    // convection: hot air rises (b below a when vertical pair)
    if (b == a + 2u && ct[b] > ct[a] + 1.0 && rp() < 0.6) {
      let t = ct[a]; ct[a] = ct[b]; ct[b] = t;
    }
    return;
  }
  let r = RX[ea * 64u + eb];
  let pr = bitcast<f32>(r.y);
  if (pr > 0.0 && rp() < pr) {
    var ra = r.x & 0xffu;
    var rb = (r.x >> 8u) & 0xffu;
    let ap = bitcast<f32>(r.z);
    if (ap > 0.0 && rp() < ap) { ra = (r.x >> 16u) & 0xffu; rb = r.x >> 24u; }
    if (ra != 255u && ra != ea) { spawn(a, ra); }
    if (rb != 255u && rb != eb) { spawn(b, rb); }
    let snd = r.w & 0xffu;
    if (snd != 0u) { stat(snd); }
    let heat = f32(i32(r.w >> 16u) - 32768);
    ct[a] += heat; ct[b] += heat;
    return;
  }
  if (isBurning(a)) { burnPair(a, b); } else if (isBurning(b)) { burnPair(b, a); }
  if (ce[a] == 1u) { sparkPair(a, b); }
  if (ce[b] == 1u) { sparkPair(b, a); }
}

// ---------------------------------------------------------------- movement
fn swapc(a: u32, b: u32) {
  let w = cw[a]; cw[a] = cw[b]; cw[b] = w;
  let t = ct[a]; ct[a] = ct[b]; ct[b] = t;
  moved[a] = true; moved[b] = true;
}

fn fluidish(k: u32) -> bool { return k == K_EMPTY || k == K_GAS || k == K_LIQUID; }

fn movement(av: vec2f) {
  // wind pushes gases
  let spd = length(av);
  if (spd > 0.05) {
    for (var i = 0u; i < 4u; i++) {
      if (moved[i] || !valid[i]) { continue; }
      let e = el(i);
      if (kindOf(e) != K_GAS) { continue; }
      let hj = i ^ 1u;
      let dirx = select(-1.0, 1.0, (hj & 1u) == 1u);
      let kj = kindOf(el(hj));
      if (!moved[hj] && av.x * dirx > 0.0 && (kj == K_EMPTY || kj == K_GAS) && rp() < min(abs(av.x) * 0.6, 0.95)) { swapc(i, hj); continue; }
      let vj = i ^ 2u;
      let diry = select(-1.0, 1.0, vj >= 2u);
      let kv = kindOf(el(vj));
      if (!moved[vj] && av.y * diry > 0.0 && (kv == K_EMPTY || kv == K_GAS) && rp() < min(abs(av.y) * 0.6, 0.95)) { swapc(i, vj); }
    }
  }
  // strong air blasts loose powders and liquids into flying particles
  if (spd > 2.5) {
    for (var i = 0u; i < 4u; i++) {
      if (moved[i] || !valid[i]) { continue; }
      let k = kindOf(el(i));
      if (k != K_POWDER && k != K_LIQUID) { continue; }
      var j = i ^ 1u;
      if (abs(av.y) > abs(av.x)) { j = i ^ 2u; }
      if (kindOf(el(j)) != K_EMPTY) { continue; }
      if (rp() < (spd - 2.5) * 0.12) {
        var v = av;
        if (mir) { v.x = -v.x; }
        let jit = vec2f(rp() - 0.5, rp() - 0.5) * spd * 0.3;
        if (emitParticle(worldPos(i), v * 0.9 + jit, cw[i], ct[i])) { cw[i] = 0u; moved[i] = true; }
      }
    }
  }

  // vertical: gravity / buoyancy
  for (var col = 0u; col < 2u; col++) {
    let t = col;
    let b = col + 2u;
    if (moved[t] || moved[b]) { continue; }
    let et = el(t);
    let eb = el(b);
    let kt = kindOf(et);
    let kb = kindOf(eb);
    if (kt == K_STATIC || kb == K_STATIC) { continue; }
    if (dens(et) <= dens(eb)) { continue; }
    var p = 1.0;
    if (kt == K_POWDER || kt == K_LIQUID) {
      p = P[et].fall;
      if (kb == K_LIQUID) { p *= 0.35; if (kt == K_LIQUID) { p *= 0.5; } }
      if (kb == K_POWDER) { p *= 0.5; }
    } else {
      p = P[eb].fall;
      if (kt == K_GAS) { p *= 0.4; }
    }
    if (rp() < p) {
      swapc(t, b);
      if (kt == K_POWDER) { stat(S_POUR); } else if (kt == K_LIQUID) { stat(S_FLOW); }
    }
  }

  // diagonal sliding (powders, liquids) and diagonal rising (gases)
  for (var side = 0u; side < 2u; side++) {
    let t = side;
    let d = 3u - side;
    let s = 1u - side;
    let under = t + 2u;
    if (!moved[t] && !moved[d]) {
      let et = el(t);
      let kt = kindOf(et);
      if (kt == K_POWDER || kt == K_LIQUID) {
        let ed = el(d);
        let kd = kindOf(ed);
        let eu = el(under);
        let es = el(s);
        if (kd != K_STATIC && kd != K_POWDER && dens(et) > dens(ed) && (dens(eu) >= dens(et) || kindOf(eu) == K_STATIC) && kindOf(es) != K_STATIC && dens(es) < dens(et)) {
          var p = 1.0;
          if (kt == K_POWDER) { p = P[et].spread; if (kd == K_LIQUID) { p *= 0.3; } }
          if (rp() < p) { swapc(t, d); if (kt == K_POWDER) { stat(S_POUR); } }
        }
      }
    }
    let g = side + 2u;
    let u = 1u - side;
    if (!moved[g] && !moved[u]) {
      let eg = el(g);
      if (kindOf(eg) == K_GAS) {
        let eu = el(u);
        let ku = kindOf(eu);
        let ea = el(side);
        if ((ku == K_EMPTY || ku == K_GAS) && dens(eu) > dens(eg) && (dens(ea) <= dens(eg) || kindOf(ea) == K_STATIC || kindOf(ea) == K_POWDER || kindOf(ea) == K_LIQUID)) {
          if (rp() < P[eg].spread) { swapc(g, u); }
        }
      }
    }
  }

  // horizontal spreading: liquids flow, gases diffuse
  for (var row = 0u; row < 2u; row++) {
    let a = row * 2u;
    let b = a + 1u;
    if (moved[a] || moved[b]) { continue; }
    let ea = el(a);
    let eb = el(b);
    let ka = kindOf(ea);
    let kb = kindOf(eb);
    let la = ka == K_LIQUID;
    let lb = kb == K_LIQUID;
    if (la || lb) {
      // Liquids keep a flow direction so pools level out instead of random-walking; a liquid
      // whose way is blocked (by a solid or more liquid) turns around.
      var done = false;
      for (var k = 0u; k < 2u; k++) {
        let l = a + k;
        if (kindOf(el(l)) != K_LIQUID || done) { continue; }
        let o = l ^ 1u;
        let towardRightWorld = ((l & 1u) == 0u) != mir;
        let wantRight = (c_flags(cw[l]) & FL_DIR) != 0u;
        if (towardRightWorld != wantRight) { continue; }
        let ko = kindOf(el(o));
        if (ko == K_EMPTY || ko == K_GAS) {
          if (rp() < P[el(l)].spread) { swapc(a, b); stat(S_FLOW); done = true; }
        } else if (ko == K_LIQUID && dens(el(o)) < dens(el(l))) {
          if (rp() < 0.08) { swapc(a, b); done = true; }
        } else if (rp() < 0.5) {
          cw[l] = cw[l] ^ (FL_DIR << 24u);
        }
      }
      continue;
    }
    if (ka == K_STATIC || kb == K_STATIC || ka == K_POWDER || kb == K_POWDER) { continue; }
    if (ka == K_GAS || kb == K_GAS) {
      let g = select(b, a, ka == K_GAS);
      var p = P[el(g)].spread;
      if (ka == K_GAS && kb == K_GAS) { p *= 0.3; }
      if (rp() < p) { swapc(a, b); }
    }
  }
}

@compute @workgroup_size(8, 8)
fn step(@builtin(global_invocation_id) gid: vec3u, @builtin(local_invocation_index) lid: u32) {
  if (lid < 32u) { atomicStore(&wstat[lid], 0u); }
  workgroupBarrier();

  let x0 = i32(gid.x) * 2 - i32(U.ox);
  let y0 = i32(gid.y) * 2 - i32(U.oy);
  let W = i32(U.W);
  let H = i32(U.H);
  let inb = x0 + 1 >= 0 && x0 < W && y0 + 1 >= 0 && y0 < H;
  var bcx = 0.0;
  if (inb) {
    rng = hash2(gid.x * 7919u + gid.y * 104729u, U.seed);
    mir = rp() < 0.5;
    for (var i = 0u; i < 4u; i++) {
      var lc = i & 1u;
      if (mir) { lc = 1u - lc; }
      wx[i] = x0 + i32(lc);
      wy[i] = y0 + i32(i >> 1u);
      valid[i] = wx[i] >= 0 && wx[i] < W && wy[i] >= 0 && wy[i] < H;
      moved[i] = false;
      if (valid[i]) {
        let idx = u32(wy[i] * W + wx[i]);
        let c = cells[idx];
        cw[i] = c.x;
        ct[i] = bitcast<f32>(c.y);
        ce[i] = elec[idx];
      } else {
        cw[i] = E_BOUND; ct[i] = U.ambient; ce[i] = 0u;
      }
    }
    for (var k = 0u; k < 16u; k++) { lstat[k] = 0u; }

    for (var i = 0u; i < 4u; i++) { unary(i); }
    for (var i = 0u; i < 4u; i++) { special(i); }
    pair(0u, 1u, 1.0);
    pair(2u, 3u, 1.0);
    pair(0u, 2u, 1.0);
    pair(1u, 3u, 1.0);
    pair(0u, 3u, 0.5);
    pair(1u, 2u, 0.5);

    let axi = clamp(x0 / i32(AIR_SCALE), 0, i32(U.AW) - 1);
    let ayi = clamp(y0 / i32(AIR_SCALE), 0, i32(U.AH) - 1);
    var av = airv[u32(ayi) * U.AW + u32(axi)];
    if (mir) { av.x = -av.x; }
    movement(av);

    for (var i = 0u; i < 4u; i++) {
      if (valid[i]) {
        let idx = u32(wy[i] * W + wx[i]);
        var T = ct[i];
        if (T != T) { T = U.ambient; }
        cells[idx] = vec2u(cw[i], bitcast<u32>(clamp(T, -273.0, 6000.0)));
      }
    }
    bcx = f32(x0) / 16.0;
    for (var k = 1u; k < 16u; k++) {
      if (lstat[k] > 0u) {
        atomicAdd(&wstat[k * 2u], lstat[k]);
        atomicAdd(&wstat[k * 2u + 1u], lstat[k] * u32(max(bcx, 0.0)));
      }
    }
  }
  workgroupBarrier();
  if (lid < 32u) {
    let v = atomicLoad(&wstat[lid]);
    if (v > 0u) { atomicAdd(&ctr[ST_BASE + lid], v); }
  }
}

// ---------------------------------------------------------------- liquid flow
// Extra horizontal-only passes. Each thread owns a 32-cell row segment (segments shift by half
// every other pass) and lets supported liquid run up to FLOW_D cells along its persistent flow
// direction in one go, like the dispersion step of a CPU falling-sand sim. This is what makes
// big pools level out quickly; the CA alone only moves liquid one cell per pass.
const SEG: i32 = 32;
const FLOW_D: i32 = 8;
var<private> fw: array<u32, 32>;
var<private> ft: array<u32, 32>;
var<private> fsup: array<bool, 32>;

fn fkind(w: u32) -> u32 { return P[c_elem(w)].kind; }
fn fopen(w: u32) -> bool { let k = fkind(w); return k == K_EMPTY || k == K_GAS; }

@compute @workgroup_size(64)
fn flow(@builtin(global_invocation_id) gid: vec3u) {
  let segs = i32(U.W) / SEG + 2;
  let si = i32(gid.x) % segs;
  let y = i32(gid.x) / segs;
  if (y >= i32(U.H)) { return; }
  let x0 = si * SEG - i32(U.ox) * (SEG / 2);
  rng = hash2(gid.x, U.seed);
  let rowBase = u32(y) * U.W;
  var anyLiquid = false;
  for (var k = 0; k < SEG; k++) {
    let x = x0 + k;
    if (x < 0 || x >= i32(U.W)) { fw[k] = 0xffffffffu; continue; }
    let c = cells[rowBase + u32(x)];
    fw[k] = c.x; ft[k] = c.y;
    if (fkind(c.x) == K_LIQUID) { anyLiquid = true; }
  }
  if (!anyLiquid) { return; }
  for (var k = 0; k < SEG; k++) {
    let x = x0 + k;
    var sup = true;
    if (fw[k] != 0xffffffffu && y + 1 < i32(U.H)) {
      let kk = fkind(fw[k]);
      if (kk == K_LIQUID || kk == K_EMPTY || kk == K_GAS) { sup = !fopen(cells[rowBase + U.W + u32(x)].x); }
    }
    fsup[k] = sup;
  }
  var changed = false;
  // right-movers, scanning from the right so moved cells never collide
  for (var i = SEG - 2; i >= 0; i--) {
    let w = fw[i];
    if (w == 0xffffffffu || fkind(w) != K_LIQUID || (c_flags(w) & FL_DIR) == 0u || !fsup[i]) { continue; }
    if (rp() > P[c_elem(w)].spread) { continue; }
    var j = i;
    for (var d = 1; d <= FLOW_D; d++) {
      let n = i + d;
      if (n >= SEG || fw[n] == 0xffffffffu || !fopen(fw[n])) { break; }
      j = n;
      if (!fsup[n]) { break; }
    }
    if (j == i) {
      let n = i + 1;
      if (fw[n] != 0xffffffffu && !fopen(fw[n]) && rp() < 0.5) { fw[i] = w ^ (FL_DIR << 24u); changed = true; }
      continue;
    }
    let tw = fw[j]; let tt = ft[j];
    fw[j] = w; ft[j] = ft[i]; fw[i] = tw; ft[i] = tt;
    changed = true;
  }
  // left-movers, scanning from the left
  for (var i = 1; i < SEG; i++) {
    let w = fw[i];
    if (w == 0xffffffffu || fkind(w) != K_LIQUID || (c_flags(w) & FL_DIR) != 0u || !fsup[i]) { continue; }
    if (rp() > P[c_elem(w)].spread) { continue; }
    var j = i;
    for (var d = 1; d <= FLOW_D; d++) {
      let n = i - d;
      if (n < 0 || fw[n] == 0xffffffffu || !fopen(fw[n])) { break; }
      j = n;
      if (!fsup[n]) { break; }
    }
    if (j == i) {
      let n = i - 1;
      if (fw[n] != 0xffffffffu && !fopen(fw[n]) && rp() < 0.5) { fw[i] = w ^ (FL_DIR << 24u); changed = true; }
      continue;
    }
    let tw = fw[j]; let tt = ft[j];
    fw[j] = w; ft[j] = ft[i]; fw[i] = tw; ft[i] = tt;
    changed = true;
  }
  if (!changed) { return; }
  for (var k = 0; k < SEG; k++) {
    let x = x0 + k;
    if (x < 0 || x >= i32(U.W)) { continue; }
    cells[rowBase + u32(x)] = vec2u(fw[k], ft[k]);
  }
}

// ---------------------------------------------------------------- painting / tools
// p0 = segment (x0,y0,x1,y1); p1 = (radius, fill probability, strength, temp)
// p2 = (particle dst, element, tool, replace)
@compute @workgroup_size(8, 8)
fn paint(@builtin(global_invocation_id) gid: vec3u) {
  let a = U.p0.xy;
  let b = U.p0.zw;
  let r = U.p1.x;
  let lo = floor(min(a, b) - vec2f(r + 1.0));
  let x = i32(lo.x) + i32(gid.x);
  let y = i32(lo.y) + i32(gid.y);
  if (x < 0 || y < 0 || x >= i32(U.W) || y >= i32(U.H)) { return; }
  let pt = vec2f(f32(x) + 0.5, f32(y) + 0.5);
  let ab = b - a;
  let h = clamp(dot(pt - a, ab) / max(dot(ab, ab), 1e-4), 0.0, 1.0);
  let d = length(pt - a - ab * h);
  if (d > r) { return; }
  let idx = u32(y) * U.W + u32(x);
  rng = hash2(idx, U.seed);
  let c = cells[idx];
  let cur = c_elem(c.x);
  var T = bitcast<f32>(c.y);
  let tool = U.p2.z;
  let e = U.p2.y;
  if (tool == 0u) {
    if (rp() > U.p1.y) { return; }
    let kn = P[e].kind;
    let kc = P[cur].kind;
    let replace = U.p2.w == 1u;
    if (cur == e) { return; }
    if (!replace) {
      if (kn == K_STATIC) { if (cur == E_WALL || (kc == K_STATIC && cur != E_EMPTY)) { return; } }
      else if (kc != K_EMPTY && kc != K_GAS) { return; }
    }
    var life = 0u;
    var fl = 0u;
    let p = P[e];
    if (p.lifeMax > 0u) { life = p.lifeMin + rpu() % (p.lifeMax - p.lifeMin + 1u); }
    if (e == E_EMBER) { fl = FL_BURNING; life = p.fuel; }
    if (e == E_STEM) { life = 40u + rpu() % 40u; }
    if (P[e].kind == K_LIQUID && rp() < 0.5) { fl |= FL_DIR; }
    cells[idx] = vec2u(mk_word(e, rpu(), life, fl), bitcast<u32>(p.temp0));
    elec[idx] = 0u;
  } else if (tool == 1u) {
    cells[idx] = vec2u(0u, bitcast<u32>(U.ambient));
    elec[idx] = 0u;
  } else if (tool == 2u || tool == 3u) {
    let s = U.p1.z * (1.0 - d / (r + 1.0));
    if (tool == 2u) { T += s; } else { T -= s; }
    cells[idx].y = bitcast<u32>(clamp(T, -273.0, 6000.0));
  } else if (tool == 5u) {
    // launch: fling loose material as particles (p3 = vx, vy, spread)
    let k = P[cur].kind;
    if (cur != E_EMPTY && k != K_GAS && (P[cur].flags & F_INDESTRUCT) == 0u && rp() < U.p1.y) {
      let v = U.p3.xy + vec2f(rp() - 0.5, rp() - 0.5) * U.p3.z;
      if (emitParticleAged(pt, v, c.x, T, -8.0)) { cells[idx] = vec2u(0u, bitcast<u32>(U.ambient)); }
    }
  } else if (tool == 4u) {
    let p = P[cur];
    if (p.elec > 0.0 && rp() < 0.6) { elec[idx] = 1u; }
    if (p.igniteT > 0.0 && rp() < 0.3) { cells[idx].y = bitcast<u32>(max(T, p.igniteT + 60.0)); }
    if (rp() < 0.05) { flash[idx] = max(flash[idx], 1.5); }
  }
}
