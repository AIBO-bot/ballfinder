'use strict';
// Ball tracking and landing prediction from a down-the-line video.
// Port of lab/flight.py, lab/track.py and lab/fit.py.
// World frame: origin at the ball, X right of the camera's view line, Y along it, Z up.
window.BFVideo = (() => {
  // ---------------- flight physics ----------------
  const MASS = 0.04593, RADIUS = 0.021335, AREA = Math.PI * RADIUS * RADIUS, RHO = 1.2, G = 9.81;
  const SPIN_TAU = 20, RPM = 2 * Math.PI / 60, KD = 0.5 * RHO * AREA / MASS;

  function simulate(speed, elev, azim, bs, ss, o = {}) {
    const dt = o.dt || 0.005, tMax = o.tMax || 12, wind = o.wind || [0, 0, 0];
    const cdS = o.cdScale || 1, clS = o.clScale || 1;
    const e = elev * Math.PI / 180, a = azim * Math.PI / 180;
    let v = [speed * Math.cos(e) * Math.sin(a), speed * Math.cos(e) * Math.cos(a), speed * Math.sin(e)];
    const vn = Math.hypot(v[0], v[1], v[2]) || 1;
    let rx = v[1] / vn, ry = -v[0] / vn;
    const rn = Math.hypot(rx, ry) || 1; rx /= rn; ry /= rn;
    const w0 = [bs * RPM * rx, bs * RPM * ry, -ss * RPM];
    const acc = (t, vx0, vy0, vz0) => {
      const dec = Math.exp(-t / SPIN_TAU), wx = w0[0] * dec, wy = w0[1] * dec, wz = w0[2] * dec;
      const vx = vx0 - wind[0], vy = vy0 - wind[1], vz = vz0 - wind[2];
      const sp = Math.hypot(vx, vy, vz), om = Math.hypot(wx, wy, wz);
      const s = RADIUS * om / Math.max(sp, 1e-6);
      const cd = (0.22 + 0.25 * s) * cdS, cl = (s > 0 ? 0.46 * Math.pow(s, 0.4) : 0) * clS;
      let ax = -KD * cd * sp * vx, ay = -KD * cd * sp * vy, az = -G - KD * cd * sp * vz;
      if (om > 0 && sp > 0) {
        const lx = wy * vz - wz * vy, ly = wz * vx - wx * vz, lz = wx * vy - wy * vx, ln = Math.hypot(lx, ly, lz);
        if (ln > 0) { const f = KD * cl * sp * sp / ln; ax += f * lx; ay += f * ly; az += f * lz; }
      }
      return [ax, ay, az];
    };
    let p = [0, 0, 0], t = 0;
    const ts = [0], ps = [[0, 0, 0]];
    while (t < tMax) {
      const k1v = acc(t, ...v), k1p = v;
      const v2 = v.map((x, i) => x + dt / 2 * k1v[i]); const k2v = acc(t + dt / 2, ...v2), k2p = v2;
      const v3 = v.map((x, i) => x + dt / 2 * k2v[i]); const k3v = acc(t + dt / 2, ...v3), k3p = v3;
      const v4 = v.map((x, i) => x + dt * k3v[i]); const k4v = acc(t + dt, ...v4), k4p = v4;
      const pn = p.map((x, i) => x + dt / 6 * (k1p[i] + 2 * k2p[i] + 2 * k3p[i] + k4p[i]));
      v = v.map((x, i) => x + dt / 6 * (k1v[i] + 2 * k2v[i] + 2 * k3v[i] + k4v[i]));
      t += dt;
      if (pn[2] < 0 && t > 0.2) {
        const f = p[2] / (p[2] - pn[2]);
        ts.push(t - dt + f * dt); ps.push(p.map((x, i) => x + f * (pn[i] - x)));
        break;
      }
      p = pn; ts.push(t); ps.push(p);
    }
    return { ts, ps };
  }
  function landing(sim) {
    const l = sim.ps[sim.ps.length - 1];
    let apex = 0; for (const q of sim.ps) apex = Math.max(apex, q[2]);
    return { carry: Math.hypot(l[0], l[1]), lateral: l[0], forward: l[1], apex, time: sim.ts[sim.ts.length - 1] };
  }
  function interpAt(sim, t) {
    const { ts, ps } = sim;
    if (t <= 0) return [0, 0, RADIUS];
    let lo = 0, hi = ts.length - 1;
    if (t >= ts[hi]) { const q = ps[hi]; return [q[0], q[1], q[2] + RADIUS]; }
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (ts[m] <= t) lo = m; else hi = m; }
    const f = (t - ts[lo]) / (ts[hi] - ts[lo]), a = ps[lo], b = ps[hi];
    return [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1]), a[2] + f * (b[2] - a[2]) + RADIUS];
  }

  // ---------------- camera ----------------
  function makeCamera(w, h, hfov, pitch, pos = [0, 0, 0]) {
    const f = (w / 2) / Math.tan(hfov * Math.PI / 360), p = pitch * Math.PI / 180;
    return {
      w, h, f, cx: w / 2, cy: h / 2, pos, pitch,
      right: [1, 0, 0], fwd: [0, Math.cos(p), Math.sin(p)], down: [0, Math.sin(p), -Math.cos(p)],
    };
  }
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  function project(cam, P) {
    const d = [P[0] - cam.pos[0], P[1] - cam.pos[1], P[2] - cam.pos[2]];
    const x = dot(d, cam.right), y = dot(d, cam.down), z = dot(d, cam.fwd);
    return [cam.cx + cam.f * x / z, cam.cy + cam.f * y / z, z];
  }
  function cameraFromAddress(addr, w, h, hfov, pitch) {
    const cam = makeCamera(w, h, hfov, pitch);
    const z = cam.f * RADIUS / addr.r;
    const xc = (addr.u - cam.cx) * z / cam.f, yc = (addr.v - cam.cy) * z / cam.f;
    const off = [0, 1, 2].map(i => xc * cam.right[i] + yc * cam.down[i] + z * cam.fwd[i]);
    cam.pos = [-off[0], -off[1], RADIUS - off[2]];
    return cam;
  }

  // ---------------- small linear algebra ----------------
  function solve(A, b) {           // Gaussian elimination with partial pivoting
    const n = b.length, M = A.map((r, i) => [...r, b[i]]);
    for (let c = 0; c < n; c++) {
      let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      [M[c], M[p]] = [M[p], M[c]];
      if (Math.abs(M[c][c]) < 1e-300) return null;
      for (let r = 0; r < n; r++) if (r !== c) {
        const k = M[r][c] / M[c][c];
        if (k) for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j];
      }
    }
    return M.map((r, i) => r[n] / r[i]);
  }
  function inverse(A) {
    const n = A.length, cols = [];
    for (let j = 0; j < n; j++) { const e = Array(n).fill(0); e[j] = 1; const c = solve(A, e); if (!c) return null; cols.push(c); }
    return A.map((_, i) => cols.map(c => c[i]));
  }
  function cholesky(A) {
    const n = A.length, L = A.map(() => Array(n).fill(0));
    for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
      let s = A[i][j]; for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k];
      L[i][j] = i === j ? Math.sqrt(Math.max(s, 1e-12)) : s / L[j][j];
    }
    return L;
  }
  let seed = 12345;
  const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const randn = () => { let u = 0, v = 0; while (u === 0) u = rand(); v = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  const median = a => { const s = Float64Array.from(a).sort(); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0; };

  // ---------------- image helpers ----------------
  // m: {data: Uint8Array whiteness, w, h}
  function blurWindow(src, x0, y0, ww, hh, sigma) {
    const r = Math.ceil(3 * sigma), k = [];
    let ks = 0; for (let i = -r; i <= r; i++) { const g = Math.exp(-i * i / (2 * sigma * sigma)); k.push(g); ks += g; }
    for (let i = 0; i < k.length; i++) k[i] /= ks;
    const tmp = new Float32Array(ww * hh), out = new Float32Array(ww * hh);
    for (let y = 0; y < hh; y++) for (let x = 0; x < ww; x++) {
      let s = 0; for (let i = -r; i <= r; i++) { const xx = Math.min(ww - 1, Math.max(0, x + i)); s += k[i + r] * src[y * ww + xx]; }
      tmp[y * ww + x] = s;
    }
    for (let y = 0; y < hh; y++) for (let x = 0; x < ww; x++) {
      let s = 0; for (let i = -r; i <= r; i++) { const yy = Math.min(hh - 1, Math.max(0, y + i)); s += k[i + r] * tmp[yy * ww + x]; }
      out[y * ww + x] = s;
    }
    return out;
  }

  function findAddressBall(m, hint, search) {
    const x0 = Math.max(0, Math.round(hint[0] - search)), y0 = Math.max(0, Math.round(hint[1] - search));
    const x1 = Math.min(m.w, Math.round(hint[0] + search)), y1 = Math.min(m.h, Math.round(hint[1] + search));
    const ww = x1 - x0, hh = y1 - y0, raw = new Float32Array(ww * hh);
    for (let y = 0; y < hh; y++) for (let x = 0; x < ww; x++) raw[y * ww + x] = m.data[(y + y0) * m.w + x + x0];
    const sm = blurWindow(raw, 0, 0, ww, hh, 1.0);
    let pk = 0; for (let i = 1; i < sm.length; i++) if (sm[i] > sm[pk]) pk = i;
    const bgv = median(sm), top = sm[pk], thr = (bgv + top) / 2;
    // flood fill the component containing the peak
    const comp = new Uint8Array(ww * hh), stack = [pk]; comp[pk] = 1;
    while (stack.length) {
      const i = stack.pop(), x = i % ww, y = (i / ww) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= ww || yy >= hh) continue;
        const j = yy * ww + xx; if (!comp[j] && sm[j] > thr) { comp[j] = 1; stack.push(j); }
      }
    }
    let sw = 0, su = 0, sv = 0, n = 0; const vals = [];
    for (let i = 0; i < comp.length; i++) if (comp[i]) {
      const wgt = Math.max(0, raw[i] - bgv); sw += wgt; su += wgt * (i % ww); sv += wgt * ((i / ww) | 0); n++; vals.push(raw[i]);
    }
    if (!sw || n < 3) return null;
    const u = x0 + su / sw + 0.5, v = y0 + sv / sw + 0.5;
    const rr = Math.floor(Math.sqrt(n / Math.PI)) + 4;
    let excess = 0;
    for (let y = 0; y < hh; y++) for (let x = 0; x < ww; x++) {
      if ((x + 0.5 + x0 - u) ** 2 + (y + 0.5 + y0 - v) ** 2 <= rr * rr) excess += Math.max(0, raw[y * ww + x] - bgv);
    }
    vals.sort((a, b) => a - b);
    const contrast = vals[Math.floor(0.9 * (vals.length - 1))] - bgv;
    if (contrast < 25) return null;
    return { u, v, r: Math.sqrt(excess / (Math.PI * contrast)), level: top, bg: bgv };
  }

  function discMean(m, u, v, r) {
    let s = 0, n = 0;
    for (let y = Math.floor(v - r - 1); y <= Math.ceil(v + r + 1); y++) for (let x = Math.floor(u - r - 1); x <= Math.ceil(u + r + 1); x++) {
      if (x < 0 || y < 0 || x >= m.w || y >= m.h) continue;
      if ((x + 0.5 - u) ** 2 + (y + 0.5 - v) ** 2 <= r * r) { s += m.data[y * m.w + x]; n++; }
    }
    return n ? s / n : 0;
  }

  // ---------------- image-path predictor ----------------
  function rationalFit(t, u, v, full) {
    const rows = [], b = [];
    for (let i = 0; i < t.length; i++) {
      const ti = t[i];
      if (full) {
        rows.push([1, ti, ti * ti, 0, 0, 0, -ti * u[i], -ti * ti * u[i]]); b.push(u[i]);
        rows.push([0, 0, 0, 1, ti, ti * ti, -ti * v[i], -ti * ti * v[i]]); b.push(v[i]);
      } else {
        rows.push([1, ti, 0, 0, -ti * u[i]]); b.push(u[i]);
        rows.push([0, 0, 1, ti, -ti * v[i]]); b.push(v[i]);
      }
    }
    const n = rows[0].length, A = Array.from({ length: n }, () => Array(n).fill(0)), y = Array(n).fill(0);
    rows.forEach((r, k) => { for (let i = 0; i < n; i++) { y[i] += r[i] * b[k]; for (let j = 0; j < n; j++) A[i][j] += r[i] * r[j]; } });
    for (let i = 0; i < n; i++) A[i][i] += 1e-6;
    return solve(A, y);
  }
  function rationalEval(x, t, full) {
    if (full) { const d = 1 + x[6] * t + x[7] * t * t; return [(x[0] + x[1] * t + x[2] * t * t) / d, (x[3] + x[4] * t + x[5] * t * t) / d]; }
    const d = 1 + x[4] * t; return [(x[0] + x[1] * t) / d, (x[2] + x[3] * t) / d];
  }
  // Ti: time of the frame to predict, in 1/60 s units (see track)
  function predictPoint(pts, Ti) {
    let good = pts.filter(p => !p.outlier).slice(-12);
    if (good.length < 2) good = pts.slice(-2);
    const t0 = good[0].T, t = good.map(p => (p.T - t0) / 10), u = good.map(p => p.u), v = good.map(p => p.v);
    const ti = (Ti - t0) / 10, n = t.length;
    if (n >= 3) {
      const step = Math.hypot(u[n - 1] - u[n - 2], v[n - 1] - v[n - 2]) / Math.max(t[n - 1] - t[n - 2], 1e-6);
      const limit = step * (ti - t[n - 1]) * 1.5 + 5;
      let best = null;
      for (const full of (n >= 6 ? [true, false] : [false])) {
        const x = rationalFit(t, u, v, full); if (!x) continue;
        let err = 0; for (let k = 0; k < n; k++) { const [fu, fv] = rationalEval(x, t[k], full); err += (fu - u[k]) ** 2 + (fv - v[k]) ** 2; }
        err = Math.sqrt(err / n);
        const [qu, qv] = rationalEval(x, ti, full);
        if (!isFinite(qu + qv) || Math.hypot(qu - u[n - 1], qv - v[n - 1]) > limit) continue;
        if (!best || err < best[0] - 0.05) best = [err, qu, qv];
      }
      if (best) return [best[1], best[2]];
    }
    const k = (ti - t[n - 1]) / (t[n - 1] - t[n - 2]);
    return [u[n - 1] + k * (u[n - 1] - u[n - 2]), v[n - 1] + k * (v[n - 1] - v[n - 2])];
  }

  // ---------------- tracking ----------------
  // getFrame(i) -> Promise<{data, w, h}> whiteness image of frame i
  // fps: frame rate; frameTime(i): optional real time of frame i in seconds (live camera frames can be dropped)
  async function track({ getFrame, nFrames, startFrame, hint, onProgress, fps = 60, frameTime = null }) {
    const T = i => frameTime ? frameTime(i) * 60 : i * 60 / fps;   // time in 1/60 s units, the rate the numbers below were tuned at
    const first = await getFrame(startFrame);
    const sc0 = first.w / 1920;
    const addr = findAddressBall(first, hint, Math.round(80 * Math.max(1, sc0)));
    if (!addr) throw new Error('noball');
    const sc = Math.max(1, addr.r / 7.5);
    const base = discMean(first, addr.u, addr.v, Math.max(1, addr.r * 0.6));
    const isGone = m => discMean(m, addr.u, addr.v, Math.max(1, addr.r * 0.6)) < addr.bg + 0.45 * (base - addr.bg);
    // impact: coarse scan, then frame by frame
    let gone = null, prev = startFrame;
    for (let i = startFrame + 6; i < nFrames; i += 6) {
      onProgress && onProgress('impact', (i - startFrame) / (nFrames - startFrame));
      if (isGone(await getFrame(i))) {
        for (let j = prev + 1; j <= i; j++) if (isGone(await getFrame(j))) { gone = j; break; }
        break;
      }
      prev = i;
    }
    if (gone == null) throw new Error('noimpact');
    if (gone - startFrame < 12) throw new Error('tooearly');

    const hist = new Map();
    for (let j = gone - 12; j < gone; j++) hist.set(j, await getFrame(j));
    const pts = [];
    let misses = 0;
    const maxI = Math.min(nFrames - 1, gone + Math.round(3 * fps));
    for (let i = gone; i <= maxI; i++) {
      onProgress && onProgress('track', (i - gone) / (maxI - gone));
      const m = await getFrame(i);
      hist.set(i, m);
      hist.delete(i - 13);
      const b4 = hist.get(i - 4), b8 = hist.get(i - 8), b12 = hist.get(i - 12);
      let pu, pv, rad, step = 0;
      const Ti = T(i);
      if (!pts.length) { const g = Math.max(1, Ti - T(gone - 1)); pu = addr.u; pv = addr.v - 60 * sc * g; rad = 140 * sc * g; }
      else if (pts.length === 1) { const g = Math.max(1, Ti - pts[0].T); pu = pts[0].u; pv = pts[0].v - 70 * sc * g; rad = 110 * sc * g; }
      else {
        [pu, pv] = predictPoint(pts, Ti);
        const a = pts[pts.length - 1], b = pts[pts.length - 2], gap = Math.max(0.5, a.T - b.T);
        step = Math.hypot(a.u - b.u, a.v - b.v) / gap;
        const frac = pts.length < 4 ? 0.5 : 0.25;
        rad = 8 * sc + frac * step * Math.max(1, Ti - a.T) + 5 * misses * sc;
      }
      const x0 = Math.max(0, Math.round(pu - rad)), x1 = Math.min(m.w, Math.round(pu + rad));
      const y0 = Math.max(0, Math.round(pv - rad)), y1 = Math.min(m.h, Math.round(pv + rad));
      if (x1 - x0 < 5 || y1 - y0 < 5) break;
      const ww = x1 - x0, hh = y1 - y0, R = new Float32Array(ww * hh);
      for (let y = 0; y < hh; y++) {
        const o = (y + y0) * m.w + x0;
        for (let x = 0; x < ww; x++) {
          const k = o + x;
          R[y * ww + x] = m.data[k] - Math.max(b4.data[k], b8.data[k], b12.data[k]);
        }
      }
      const Rs = blurWindow(R, 0, 0, ww, hh, 0.9);
      const md = median(Rs), dev = new Float32Array(Rs.length);
      for (let k = 0; k < Rs.length; k++) dev[k] = Math.abs(Rs[k] - md);
      const noise = Math.max(1, 1.4826 * median(dev));
      let best = null;
      for (let y = 0; y < hh; y++) for (let x = 0; x < ww; x++) {
        const val = Rs[y * ww + x];
        if (val <= 4 * noise) continue;
        let isMax = true;
        for (let dy = -2; dy <= 2 && isMax; dy++) for (let dx = -2; dx <= 2; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= ww || yy >= hh) continue;
          if (Rs[yy * ww + xx] > val) { isMax = false; break; }
        }
        if (!isMax) continue;
        const u = x0 + x + 0.5, v = y0 + y + 0.5, snr = val / noise;
        if (pts.length < 2) {
          const ref = pts.length ? pts[pts.length - 1].v : addr.v + 2 * sc;
          if (v > ref - 2 * sc) continue;
        }
        const d = Math.hypot(u - pu, v - pv) / rad;
        const score = snr * (1.2 - d);
        if (!best || score > best[0]) best = [score, x, y, snr];
      }
      if (!best) {
        misses++;
        if (misses > (pts.length < 3 ? 2 : 8)) {
          if (pts.length < 3) { pts.length = 0; misses = 0; if (i - gone > 30) break; continue; }
          break;
        }
        continue;
      }
      const [, cx, cy, snr] = best;
      const k = pts.length < 6 ? Math.max(2, Math.round(3 * sc)) : 2;
      let s = 0, su = 0, sv = 0;
      for (let y = Math.max(0, cy - k); y <= Math.min(hh - 1, cy + k); y++) for (let x = Math.max(0, cx - k); x <= Math.min(ww - 1, cx + k); x++) {
        const w = Math.max(0, R[y * ww + x]); s += w; su += w * x; sv += w * y;
      }
      const pt = { frame: i, T: Ti, u: x0 + su / (s || 1) + 0.5, v: y0 + sv / (s || 1) + 0.5, snr };
      if (pts.length >= 4) {
        const [qu, qv] = predictPoint(pts, Ti);
        if (Math.hypot(pt.u - qu, pt.v - qv) > 8 * sc + 0.3 * step * Math.max(1, Ti - pts[pts.length - 1].T)) pt.outlier = true;
      }
      pts.push(pt);
      misses = 0;
    }
    return { address: addr, gone, points: pts };
  }

  // ---------------- fitting ----------------
  const PRIOR_BS = [3500, 2500], PRIOR_SS = [0, 2000];

  function lm(fun, x0, lo, hi, scale, fs = 3, maxIter = 60) {
    const n = x0.length, clamp = x => x.map((v, i) => Math.min(hi[i], Math.max(lo[i], v)));
    const robust = r => {               // soft_l1 via IRLS
      let cost = 0; const w = r.map(v => { const z = (v / fs) ** 2; cost += fs * fs * (Math.sqrt(1 + z) - 1); return 1 / Math.sqrt(Math.sqrt(1 + z)); });
      return { cost, w };
    };
    let x = clamp(x0), r = fun(x), { cost, w } = robust(r), lam = 1e-2, J = null;
    for (let it = 0; it < maxIter; it++) {
      J = [];
      for (let j = 0; j < n; j++) {
        const h = 1e-4 * scale[j], xp = x.slice(); xp[j] = x[j] + h;
        if (xp[j] > hi[j]) xp[j] = x[j] - h;
        const rp = fun(xp), dh = xp[j] - x[j];
        J.push(rp.map((v, k) => (v - r[k]) / dh * scale[j]));     // column j, scaled
      }
      const m = r.length, A = Array.from({ length: n }, () => Array(n).fill(0)), g = Array(n).fill(0);
      for (let k = 0; k < m; k++) {
        const wk = w[k] * w[k];
        for (let i = 0; i < n; i++) { g[i] += J[i][k] * wk * r[k]; for (let j = 0; j < n; j++) A[i][j] += J[i][k] * wk * J[j][k]; }
      }
      let improved = false;
      for (let tries = 0; tries < 8; tries++) {
        const Ad = A.map((row, i) => row.map((v, j) => v + (i === j ? lam * (A[i][i] + 1e-9) : 0)));
        const d = solve(Ad, g.map(v => -v));
        if (!d) { lam *= 10; continue; }
        const xn = clamp(x.map((v, i) => v + d[i] * scale[i]));
        const rn = fun(xn), rb = robust(rn);
        if (rb.cost < cost) {
          const rel = (cost - rb.cost) / Math.max(cost, 1e-9);
          x = xn; r = rn; cost = rb.cost; w = rb.w; lam = Math.max(1e-7, lam / 3); improved = true;
          if (rel < 1e-7) it = maxIter;
          break;
        }
        lam *= 4;
      }
      if (!improved) break;
    }
    // final weighted J^T J in scaled coords, then unscale
    const m = r.length, A = Array.from({ length: n }, () => Array(n).fill(0));
    for (let k = 0; k < m; k++) { const wk = w[k] * w[k]; for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) A[i][j] += J[i][k] * wk * J[j][k]; }
    return { x, cost, r, JTJ: A, m };
  }

  function estimate(tr, { w, h, fps, hfov, pitch, samples = 150 }) {
    const sc = w / 1920;
    const cam = cameraFromAddress(tr.address, w, h, hfov, pitch);
    const pts = tr.points.filter(p => !p.outlier);
    if (pts.length < 6) throw new Error('shorttrack');
    const rel = pts.map(p => p.time != null ? p.time : (p.frame - tr.gone) / fps);   // live mode gives real capture times
    const sig = pts.map(p => (0.5 + 2 / p.snr) * sc);
    const tEnd = Math.max(...rel) + 3 / fps;
    const resid = x => {
      const sim = simulate(x[0], x[1], x[2], x[3], x[4], { dt: 0.004, tMax: tEnd + x[5] + 0.01 });
      const out = [];
      for (let k = 0; k < pts.length; k++) {
        const [u, v] = project(cam, interpAt(sim, rel[k] + x[5]));
        out.push((u - pts[k].u) / sig[k], (v - pts[k].v) / sig[k]);
      }
      out.push((x[3] - PRIOR_BS[0]) / PRIOR_BS[1], (x[4] - PRIOR_SS[0]) / PRIOR_SS[1]);
      return out;
    };
    const lo = [10, -5, -35, 300, -5000, -1.5 / fps], hi = [95, 50, 35, 11000, 5000, 2.5 / fps];
    const scale = [10, 3, 2, 1000, 1000, 0.005];
    let best = null;
    for (const sp of [40, 55, 70]) for (const el of [9, 16, 25]) {
      const r = lm(resid, [sp, el, 0, 3500, 0, 0.5 / fps], lo, hi, scale);
      if (!best || r.cost < best.cost) best = r;
    }
    const x = best.x, n = 6;
    const chi2 = 2 * best.cost / Math.max(1, best.m - n);
    const inv = inverse(best.JTJ.map((row, i) => row.map((v, j) => v + (i === j ? 1e-9 : 0)))) || best.JTJ.map((row, i) => row.map((_, j) => (i === j ? 1 : 0)));
    const cov = inv.map((row, i) => row.map((v, j) => v * scale[i] * scale[j] * Math.max(1, chi2)));
    const full = simulate(x[0], x[1], x[2], x[3], x[4]);
    const land = landing(full);
    // landing spread: fit uncertainty + course wind + ball differences
    const L = cholesky(cov.slice(0, 5).map(r => r.slice(0, 5)));
    seed = 12345;
    const xs = [], ys = [];
    for (let k = 0; k < samples; k++) {
      const z = [randn(), randn(), randn(), randn(), randn()];
      const q = x.slice(0, 5).map((v, i) => v + L[i].reduce((s, l, j) => s + l * z[j], 0));
      q[0] = Math.max(5, q[0]); q[3] = Math.max(100, q[3]);
      const s = simulate(q[0], q[1], q[2], q[3], q[4], { dt: 0.01, wind: [3 * randn(), 3 * randn(), 0], cdScale: 1 + 0.05 * randn(), clScale: 1 + 0.1 * randn() });
      const l = s.ps[s.ps.length - 1]; xs.push(l[0]); ys.push(l[1]);
    }
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = ys.reduce((a, b) => a + b, 0) / ys.length;
    let cxx = 0, cxy = 0, cyy = 0;
    for (let k = 0; k < xs.length; k++) { const dx = xs[k] - mx, dy = ys[k] - my; cxx += dx * dx; cxy += dx * dy; cyy += dy * dy; }
    const nn = xs.length - 1;
    return {
      params: { speed: x[0], elev: x[1], azim: x[2], backspin: x[3], sidespin: x[4], tau: x[5] },
      landing: land, spreadMean: [mx, my], spreadCov: [[cxx / nn, cxy / nn], [cxy / nn, cyy / nn]],
      chi2, nPoints: pts.length, trackTime: Math.max(...rel), cam, path: full,
    };
  }

  return { simulate, landing, project, interpAt, makeCamera, cameraFromAddress, track, estimate, findAddressBall, discMean, RADIUS };
})();
