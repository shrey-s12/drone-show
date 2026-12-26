/* Drone show: turns a photo into a night-time drone light show.
   Plain JavaScript on one canvas. Nothing is ever uploaded. */
(() => {
'use strict';

const DEFAULT_NAME = 'Shrey Singhal';
const LOOP = 27;                       // seconds in one full show
const NOSE = 1;                        // nose detail: 1 = same spacing as the face (looks most natural), 2 = twice as fine
const CLOTH = 0.72;                    // drone spacing along the shirt's seams and folds (lower = finer)
const DRONES = 2400;                   // face detail: higher = more, smaller-spaced drones

// ---------------------------------------------------------------- small helpers
const $ = id => document.getElementById(id);
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const smoother = x => { x = clamp(x, 0, 1); return x * x * x * (x * (6 * x - 15) + 10); };
const smoothstep = x => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
const between = (a, b) => a + Math.random() * (b - a);
const lum = (r, g, b) => (0.299 * r + 0.587 * g + 0.114 * b) / 255;
// Repeatable random numbers, so a resize doesn't reshuffle the skyline or the drones.
function seeded(a) {
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function percentile(values, p) {
  if (!values.length) return 0;
  const s = Float32Array.from(values).sort();
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
}
// localStorage can be blocked by the browser, so never let it break the show.
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* not remembered */ } }
};
function hueSat(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  if (!d) return [0, 0];
  const h = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, d / mx];
}

// ================================================================ 1. READING THE PHOTO
const PW = 360;                        // working width of the photo copy

// Copy (part of) the photo to a small canvas and read its pixels.
function readPixels(img, sx, sy, sw, sh) {
  const w = PW, h = Math.max(20, Math.round(PW * sh / sw));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
  return { w, h, d: g.getImageData(0, 0, w, h).data };
}

// Label connected pieces of a mask. Returns the pieces with their size and bounding box.
function pieces(mask, w, h) {
  const label = new Int32Array(w * h), stack = [], list = [];
  for (let s = 0; s < w * h; s++) {
    if (!mask[s] || label[s]) continue;
    const p = { id: list.length + 1, area: 0, x0: w, x1: 0, y0: h, y1: 0 };
    list.push(p);
    label[s] = p.id; stack.push(s);
    while (stack.length) {
      const i = stack.pop(), x = i % w, y = (i / w) | 0;
      p.area++;
      if (x < p.x0) p.x0 = x; if (x > p.x1) p.x1 = x;
      if (y < p.y0) p.y0 = y; if (y > p.y1) p.y1 = y;
      if (x > 0 && mask[i - 1] && !label[i - 1]) { label[i - 1] = p.id; stack.push(i - 1); }
      if (x < w - 1 && mask[i + 1] && !label[i + 1]) { label[i + 1] = p.id; stack.push(i + 1); }
      if (y > 0 && mask[i - w] && !label[i - w]) { label[i - w] = p.id; stack.push(i - w); }
      if (y < h - 1 && mask[i + w] && !label[i + w]) { label[i + w] = p.id; stack.push(i + w); }
    }
  }
  return { label, list };
}

// How far each pixel's colour is from the background's typical colours.
function learnBackground({ w, h, d }) {
  const samples = [];
  const take = (x, y) => { const i = (y * w + x) * 4; if (d[i + 3] >= 128) samples.push([d[i], d[i + 1], d[i + 2]]); };
  for (let y = 0; y < 3; y++) for (let x = 0; x < w; x++) take(x, y);
  for (let y = 3; y < h * 0.62; y++) for (let k = 0; k < 3; k++) { take(k, y); take(w - 1 - k, y); }
  const dist = new Float32Array(w * h).fill(999);
  if (samples.length < 20) return { dist, tol: 24 };

  // k-means, started from colours spread evenly from dark to bright
  const sorted = samples.slice().sort((a, b) => lum(...a) - lum(...b));
  let centres = [0.125, 0.375, 0.625, 0.875].map(q => sorted[Math.floor(q * sorted.length)].slice()), counts;
  const nearest = (r, g, b, list) => {
    let best = Infinity, bi = 0;
    for (let k = 0; k < list.length; k++) {
      const c = list[k], v = (r - c[0]) ** 2 + (g - c[1]) ** 2 + (b - c[2]) ** 2;
      if (v < best) { best = v; bi = k; }
    }
    return [Math.sqrt(best), bi];
  };
  for (let it = 0; it < 10; it++) {
    const sum = centres.map(() => [0, 0, 0]);
    counts = centres.map(() => 0);
    for (const s of samples) {
      const k = nearest(s[0], s[1], s[2], centres)[1];
      counts[k]++; sum[k][0] += s[0]; sum[k][1] += s[1]; sum[k][2] += s[2];
    }
    centres = centres.map((c, k) => counts[k] ? sum[k].map(v => v / counts[k]) : c);
  }
  centres = centres.filter((c, k) => counts[k] >= samples.length * 0.1);
  const spread = percentile(samples.map(s => nearest(s[0], s[1], s[2], centres)[0]), 0.85);
  for (let i = 0; i < w * h; i++) dist[i] = nearest(d[i * 4], d[i * 4 + 1], d[i * 4 + 2], centres)[0];
  return { dist, tol: clamp(spread * 1.6 + 16, 24, 72) };
}

// Flood in from the borders through background-coloured pixels; what's left is the person.
function cutOut(px, bg, oval) {
  const { w, h, d } = px, back = new Uint8Array(w * h), stack = [];
  const visit = (x, y) => {
    const i = y * w + x;
    if (back[i]) return;
    if (d[i * 4 + 3] >= 128) {
      if (bg.dist[i] >= bg.tol) return;
      if (((x - oval.cx) / oval.rx) ** 2 + ((y - oval.cy) / oval.ry) ** 2 < 1) return;
    }
    back[i] = 1; stack.push(i);
  };
  for (let x = 0; x < w; x++) { visit(x, 0); visit(x, h - 1); }
  for (let y = 0; y < h; y++) { visit(0, y); visit(w - 1, y); }
  while (stack.length) {
    const i = stack.pop(), x = i % w, y = (i / w) | 0;
    if (x > 0) visit(x - 1, y); if (x < w - 1) visit(x + 1, y);
    if (y > 0) visit(x, y - 1); if (y < h - 1) visit(x, y + 1);
  }
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) mask[i] = back[i] || d[i * 4 + 3] < 128 ? 0 : 1;
  const { label, list } = pieces(mask, w, h);
  const big = list.reduce((a, b) => b.area > a.area ? b : a, { area: 0, id: -1 });
  for (let i = 0; i < w * h; i++) mask[i] = label[i] === big.id ? 1 : 0;
  const part = big.area / (w * h);
  return { mask, ok: part >= 0.05 && part <= 0.92 };
}

function findFace({ w, h, d }, mask, around) {
  let n = 0, colour = 0, top = h, bottom = 0;
  const all = [];
  for (let i = 0; i < w * h; i++) if (mask[i]) {
    const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2], y = (i / w) | 0;
    n++; colour += Math.max(r, g, b) - Math.min(r, g, b); all.push(lum(r, g, b));
    if (y < top) top = y; if (y > bottom) bottom = y;
  }
  const grey = n > 0 && colour / n < 16;
  let cand = new Uint8Array(w * h);
  if (grey) {
    // Black-and-white photo: skin is simply the brighter part of the upper body.
    const cut = percentile(all, 0.62), limit = top + (bottom - top) * 0.7;
    for (let i = 0; i < w * h; i++)
      if (mask[i] && ((i / w) | 0) < limit && lum(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]) > cut) cand[i] = 1;
  } else {
    const bright = [];
    for (let i = 0; i < w * h; i++) if (mask[i]) {
      const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2];
      const Y = 0.299 * r + 0.587 * g + 0.114 * b;
      const Cb = 128 - 0.1687 * r - 0.3313 * g + 0.5 * b, Cr = 128 + 0.5 * r - 0.4187 * g - 0.0813 * b;
      if (Y > 30 && Cr > 136 && Cr < 178 && Cb > 80 && Cb < 132 && r > b) {
        cand[i] = 1;
        if (!around || ((i % w - around.cx) / around.rx) ** 2 + (((i / w | 0) - around.cy) / around.ry) ** 2 < 1) bright.push(Y);
      }
    }
    const cut = percentile(bright, 0.9) * 0.55;       // drops brown hair
    for (let i = 0; i < w * h; i++) if (cand[i] && lum(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]) * 255 <= cut) cand[i] = 0;
  }
  let label, best = null, bestScore = 0;
  const judge = mask2 => {
    const found = pieces(mask2, w, h);
    for (const p of found.list) {
      if (p.area < Math.max(30, w * h * 0.0004)) continue;
      const bw = p.x1 - p.x0 + 1, bh = p.y1 - p.y0 + 1, aspect = bh / bw, fill = p.area / (bw * bh);
      let s = Math.sqrt(p.area) * (aspect >= 0.7 && aspect <= 3 ? 1 : 0.35) * (fill > 0.4 ? 1 : fill > 0.25 ? 0.6 : 0.3);
      if (p.x0 === 0 || p.y0 === 0 || p.x1 === w - 1 || p.y1 === h - 1) s *= 0.12;
      if (p.area > w * h * 0.25) s *= 0.1;
      s *= 1 - 0.8 * Math.abs((p.x0 + p.x1) / 2 / w - 0.5) * 2;                          // central
      s *= 1 - 0.75 * clamp((p.y0 - top) / Math.max(1, bottom - top), 0, 1);             // near the top
      if (grey) {
        // Without colour, a shirt or wall can look like skin. A face has dark eyes in its upper half and hair or an edge around it.
        if (aspect < 0.9 || aspect > 2.6) s *= 0.3;
        let eyes = 0;
        for (const side of [0.3, 0.7]) {
          let low = 1, sum = 0, c = 0;
          const fw = Math.min(bw, bh / 1.1);
          for (let y = Math.round(p.y0 + fw * 0.2); y < p.y0 + fw * 0.75 && y < h; y++) for (let x = Math.round(p.x0 + bw * (side - 0.17)); x < p.x0 + bw * (side + 0.17); x++) {
            const l = lum(d[(y * w + x) * 4], d[(y * w + x) * 4 + 1], d[(y * w + x) * 4 + 2]);
            if (l < low) low = l; sum += l; c++;
          }
          if (c && low < sum / c * 0.5) eyes++;
        }
        s *= [0.1, 0.4, 1][eyes];
      }
      if (s > bestScore) { bestScore = s; best = p; label = found.label; }
    }
  };
  judge(cand);
  if (grey) {
    // Also try separate brightness bands, so a face darker than the clothes or the wall can still stand out.
    const levels = [0, 1, 2, 3, 4, 5, 6, 7, 8].map(k => percentile(all, 0.985) * k / 8);
    for (let a = 1; a < 7; a++) for (let b = a + 2; b <= Math.min(8, a + 4); b++) {
      cand = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) if (mask[i]) { const l = lum(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]); if (l > levels[a] && (l <= levels[b] || b === 8)) cand[i] = 1; }
      judge(cand);
    }
  }
  let x, y, fw;
  if (best) {
    // Measure only the top 45% of the blob, before it widens into neck, shoulders or a hand.
    const rows = [], mids = [], end = best.y0 + (best.y1 - best.y0 + 1) * 0.45;
    for (let yy = best.y0; yy <= end; yy++) {
      let a = -1, b = -1;
      for (let xx = best.x0; xx <= best.x1; xx++) if (label[yy * w + xx] === best.id) { if (a < 0) a = xx; b = xx; }
      if (a >= 0) { rows.push(b - a + 1); mids.push((a + b) / 2); }
    }
    fw = Math.max(8, percentile(rows, 0.7));
    x = mids.reduce((a, b) => a + b, 0) / mids.length;
    if (around) {
      // Hair at the temples can make the forehead look narrow, so also check the width down at the cheeks.
      const wide = [], mid = [];
      for (let yy = Math.round(best.y0 + fw * 0.4); yy < Math.min(h, best.y0 + fw * 1.05); yy++) {
        let a = -1, b = -1;
        for (let xx = Math.max(0, Math.round(x - fw * 0.75)); xx <= Math.min(w - 1, x + fw * 0.75); xx++) if (label[yy * w + xx] === best.id) { if (a < 0) a = xx; b = xx; }
        if (a >= 0) { wide.push(b - a + 1); mid.push((a + b) / 2); }
      }
      const cheeks = percentile(wide, 0.7);
      if (cheeks > fw) { fw = Math.min(cheeks, fw * 1.35); x = percentile(mid, 0.5); }
    }
    y = best.y0 - 0.08 * fw;
  } else {
    fw = w * 0.3; x = w / 2; y = Math.min(top + h * 0.08, h * 0.4);     // nothing found: assume a normal portrait
  }
  // Bright clothes can pass as skin and spoil the brightness cut, so measure again using the face's own brightness.
  if (best && !around && !grey) {
    const again = findFace({ w, h, d }, mask, { cx: x, cy: y + fw * 0.66, rx: fw / 2, ry: fw * 0.66 });
    if (again.found && Math.abs(again.cx - x) < fw * 0.5 && again.w > fw * 0.7 && again.w < fw * 1.8) return again;
  }
  const fh = fw * 1.32;
  return { cx: x, cy: y + fh / 2, rx: fw / 2 * 1.06, ry: fh / 2 * 1.06, w: fw, h: fh, x0: x - fw / 2, y0: y, grey, found: !!best };
}

// Did the colour-based cut-out bite into the person? The face and the chest below it should be nearly whole.
function looksDamaged({ w, h }, mask, face) {
  let all = 0, kept = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const ex = (x - face.cx) / face.rx, ey = (y - face.cy) / face.ry;
    if (ex * ex + ey * ey < 0.8 || (ey > 0 && Math.abs(ex) < 0.5)) { all++; kept += mask[y * w + x]; }
  }
  return kept < all * 0.9;
}

// Backup cut-out for busy backgrounds that share colours with the person. "Person" spreads out from the face,
// hair and chest, "background" spreads in from the borders; crossing an edge is slow, so they meet at the outline.
function cutByEdges(px, face) {
  let best = null;
  for (let round = 0; round < 3; round++) best = spreadOnce(px, face, best && best.mask);   // each round knows the colours better
  return best;
}
function spreadOnce({ w, h, d }, face, before) {
  const n = w * h, cost = new Float64Array(n).fill(Infinity), owner = new Uint8Array(n);
  const diff = (i, j) => Math.hypot(d[i * 4] - d[j * 4], d[i * 4 + 1] - d[j * 4 + 1], d[i * 4 + 2] - d[j * 4 + 2]);
  const buckets = [];
  const push = (i, c, who) => {
    if (c >= cost[i]) return;
    cost[i] = c; owner[i] = who;
    const b = Math.floor(c); (buckets[b] || (buckets[b] = [])).push(i, c);
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, ex = (x - face.cx) / face.rx, ey = (y - face.cy) / face.ry;
    const faceSeed = ex * ex + ey * ey < 0.45, chest = ey > 0 && Math.abs(ex) < (ey > 2 ? 0.9 : 0.4);
    // Hair (or a hat): above the forehead, and clearly unlike the background straight above it
    const hair = ey < 0 && ey > -1.35 && Math.abs(ex) < 0.6 && diff(i, w + x) > 70;
    if (d[i * 4 + 3] < 128) push(i, 0, 1);
    else if (faceSeed || chest || hair) push(i, 0, 2);
    else if (y < 3 || (y < h * 0.62 && (x < 3 || x >= w - 3))) push(i, 0, 1);
  }
  // Furniture at the sides below the shoulders: walk down each side edge, marking background until clothing colours appear.
  if (before) {
    const cloth = new Float32Array(512), code = i => (d[i * 4] >> 5) * 64 + (d[i * 4 + 1] >> 5) * 8 + (d[i * 4 + 2] >> 5);
    let all = 0;
    for (let y = Math.max(0, Math.round(face.cy + face.ry * 1.6)); y < h; y++) for (let x = 0; x < w; x++)
      if (before[y * w + x] && Math.abs(x - face.cx) < face.rx * 1.6) { cloth[code(y * w + x)]++; all++; }
    for (const x of [1, w - 2]) for (let y = Math.round(h * 0.62); all && y < h; y++) {
      if (cloth[code(y * w + x)] / all > 0.004) break;
      push(y * w + x, 0, 1);
    }
  }
  // Which colours belong to the person, and which to the background? (coarse colour counts, from the seeds or the last round)
  const count = [null, new Float32Array(1000), new Float32Array(1000)], total = [0, 0, 0];
  const bin = (r, g, b) => (r + 1) * 100 + (g + 1) * 10 + b + 1;
  for (let i = 0; i < n; i++) {
    const who = before ? (before[i] ? 2 : 1) : owner[i];
    if (!who || d[i * 4 + 3] < 128) continue;
    const a = d[i * 4] >> 5, b = d[i * 4 + 1] >> 5, c = d[i * 4 + 2] >> 5;
    total[who]++;
    count[who][bin(a, b, c)] += 1;
    for (const [u, v, t] of [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]]) count[who][bin(a + u, b + v, c + t)] += 0.2;
  }
  const personLike = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const k = bin(d[i * 4] >> 5, d[i * 4 + 1] >> 5, d[i * 4 + 2] >> 5);
    const p = count[2][k] / (total[2] || 1), q = count[1][k] / (total[1] || 1);
    personLike[i] = (p + 1e-4) / (p + q + 2e-4);
  }
  for (let b = 0; b < buckets.length; b++) {
    const q = buckets[b];
    if (!q) continue;
    for (let k = 0; k < q.length; k += 2) {
      const i = q[k], c = q[k + 1];
      if (c > cost[i]) continue;
      const x = i % w, y = (i / w) | 0, go = j => { const e = diff(i, j); push(j, c + 0.15 + e * e * 0.02 + 1.5 * (owner[i] === 2 ? 1 - personLike[j] : personLike[j]), owner[i]); };
      if (x > 0) go(i - 1); if (x < w - 1) go(i + 1);
      if (y > 0) go(i - w); if (y < h - 1) go(i + w);
    }
    buckets[b] = null;
  }
  // Smooth the outline a little: each pixel follows the majority around it.
  const mask = new Uint8Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let a = 0, c = 0;
    for (let v = Math.max(0, y - 2); v <= Math.min(h - 1, y + 2); v++) for (let u = Math.max(0, x - 2); u <= Math.min(w - 1, x + 2); u++) { a += owner[v * w + u] === 2 ? 1 : 0; c++; }
    mask[y * w + x] = a * 2 > c ? 1 : 0;
  }
  const { label, list } = pieces(mask, w, h);
  const big = list.reduce((a, b) => b.area > a.area ? b : a, { area: 0, id: -1 });
  for (let i = 0; i < n; i++) mask[i] = label[i] === big.id ? 1 : 0;
  return { mask, ok: big.area >= n * 0.05 && big.area <= n * 0.92 };
}

function separate(photoPx) {
  // Very dark photo: work on a brightened copy, or skin and edges would be too faint to find
  let px = photoPx;
  const light = [];
  for (let i = 0; i < px.d.length; i += 4) if (px.d[i + 3] >= 128) light.push(lum(px.d[i], px.d[i + 1], px.d[i + 2]));
  const p90 = percentile(light, 0.9);
  if (p90 < 0.45) {
    const d = new Uint8ClampedArray(px.d), k = 0.75 / Math.max(0.05, p90);
    for (let i = 0; i < d.length; i++) if (i % 4 !== 3) d[i] *= k;
    px = { w: px.w, h: px.h, d };
  }
  const { w, h } = px, bg = learnBackground(px);
  let cut = cutOut(px, bg, { cx: w * 0.5, cy: h * 0.42, rx: w * 0.13, ry: h * 0.18 });
  const everything = new Uint8Array(w * h).fill(1);
  const plainFace = findFace(px, everything);           // the face as seen without any cut-out
  if (plainFace.found && (!cut.ok || looksDamaged(px, cut.mask, plainFace))) {
    const byEdges = cutByEdges(px, plainFace);
    if (byEdges.ok && !looksDamaged(px, byEdges.mask, plainFace)) return { mask: byEdges.mask, face: findFace(px, byEdges.mask) };
  }
  const face = findFace(px, cut.ok ? cut.mask : everything);
  if (cut.ok) cut = cutOut(px, bg, { cx: face.cx, cy: face.cy, rx: face.rx * 1.2, ry: face.ry * 1.2 });
  let mask = cut.mask;
  if (!cut.ok) {
    // Can't tell person from background: use a head-and-shoulders shape instead.
    const sy = face.cy + face.ry * 2.6;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const head = ((x - face.cx) / (face.rx * 1.35)) ** 2 + ((y - face.cy + face.ry * 0.12) / (face.ry * 1.35)) ** 2 < 1;
      const body = ((x - face.cx) / (face.rx * 2.9)) ** 2 + ((y - sy) / (face.ry * 1.6)) ** 2 < 1 || (y > sy && Math.abs(x - face.cx) < face.rx * 2.9);
      mask[y * w + x] = head || body ? 1 : 0;
    }
  }
  return { mask, face };
}

function readPhoto(img) {
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  let px = readPixels(img, 0, 0, iw, ih);
  let { mask, face } = separate(px);

  // Small person in a big photo: crop in around the face and look again.
  if (face.found && face.h < px.h * 0.24 && face.w < px.w * 0.26) {
    const k = iw / px.w, fw = face.w * k, fh = face.h * k;
    const x0 = clamp(face.cx * k - fw * 1.8, 0, iw), y0 = clamp(face.y0 * k - fh * 0.75, 0, ih);
    const x1 = clamp(face.cx * k + fw * 1.8, 0, iw), y1 = clamp(y0 + fh * 3.3, 0, ih);
    px = readPixels(img, x0, y0, x1 - x0, y1 - y0);
    ({ mask, face } = separate(px));
  }
  const { w, h, d } = px, n = w * h;
  const inFace = (x, y) => ((x - face.cx) / face.rx) ** 2 + ((y - face.cy) / face.ry) ** 2 < 1;

  // Exposure: stretch contrast, then a gamma that makes the face nicely bright.
  const L = new Float32Array(n), rgb = new Float32Array(n * 3), inside = [], faceVals = [];
  for (let i = 0; i < n; i++) { L[i] = lum(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]); if (mask[i]) inside.push(L[i]); }
  const lo = percentile(inside, 0.02), hi = Math.max(lo + 0.02, percentile(inside, 0.985));
  const stretch = v => clamp((v - lo) / (hi - lo), 0, 1);
  for (let i = 0; i < n; i++) if (mask[i] && inFace(i % w, (i / w) | 0)) faceVals.push(stretch(L[i]));
  const gamma = clamp(Math.log(0.66) / Math.log(clamp(percentile(faceVals, 0.6), 0.02, 0.98)), 0.25, 4);
  for (let i = 0; i < n; i++) {
    const nl = Math.pow(stretch(L[i]), gamma), k = nl / Math.max(L[i], 0.004);
    for (let c = 0; c < 3; c++) rgb[i * 3 + c] = Math.min(255, d[i * 4 + c] * k);
    L[i] = lum(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]);
  }

  // Skin map: everything close to the face's average colour.
  let r = 0, g = 0, b = 0, m = 0;
  for (let i = 0; i < n; i++) {
    const x = i % w, y = (i / w) | 0;
    if (mask[i] && ((x - face.cx) / face.rx) ** 2 + ((y - face.cy) / face.ry) ** 2 < 0.25) { r += rgb[i * 3]; g += rgb[i * 3 + 1]; b += rgb[i * 3 + 2]; m++; }
  }
  m = m || 1; r /= m; g /= m; b /= m;
  const faceBright = lum(r, g, b), FACE_L = Math.max(0.3, faceBright);

  const bust = new Uint8Array(n), skin = new Uint8Array(n), oval = new Uint8Array(n), shade = new Uint8Array(n);
  let skinArea = 0, headTop = h;
  for (let i = 0; i < n; i++) {
    const x = i % w, y = (i / w) | 0, dx = (x - face.cx) / (w / 2);
    if (!mask[i] || y >= h * 0.985 - h * 0.06 * dx * dx) continue;     // rounded bottom instead of a straight line
    bust[i] = 1;
    if (y < headTop && Math.abs(x - face.cx) < face.rx) headTop = y;
    if (inFace(x, y)) oval[i] = 1;
    if (Math.hypot(rgb[i * 3] - r, rgb[i * 3 + 1] - g, rgb[i * 3 + 2] - b) < 62 && L[i] > 0.6 * faceBright) skin[i] = 1;
    // Shaded skin under the chin: neither skin fill nor line-art, just a clean shadow that shows the jaw
    const k = faceBright / Math.max(L[i], 0.02), ey = (y - face.cy) / face.ry;
    if (!skin[i] && !face.grey && ey > 0.3 && ey < 2.2 && Math.abs(x - face.cx) < face.rx * 1.1 && L[i] > 0.12 && L[i] < faceBright &&
      Math.hypot(rgb[i * 3] * k - r, rgb[i * 3 + 1] * k - g, rgb[i * 3 + 2] * k - b) < 62) shade[i] = 1;
    if (oval[i] || skin[i]) skinArea++;
  }

  // Integral image, for fast local averages.
  const integral = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) for (let x = 0, row = 0; x < w; x++) {
    row += L[y * w + x];
    integral[(y + 1) * (w + 1) + x + 1] = integral[y * (w + 1) + x + 1] + row;
  }
  const localAvg = (x, y) => {
    const x0 = clamp(x - 8, 0, w), x1 = clamp(x + 9, 0, w), y0 = clamp(y - 8, 0, h), y1 = clamp(y + 9, 0, h), s = w + 1;
    return (integral[y1 * s + x1] - integral[y0 * s + x1] - integral[y1 * s + x0] + integral[y0 * s + x0]) / ((x1 - x0) * (y1 - y0));
  };
  return { w, h, rgb, L, mask, bust, skin, oval, face, FACE_L, skinArea: Math.max(200, skinArea), headTop, localAvg, skinRGB: [r, g, b],
    edge: traceEdge(mask, bust, w, h), shade, lines: findLines(L, bust, skin, oval, shade, w, h),
    clothTop: face.cy + face.ry * 1.02, seams: findSeams(L, bust, skin, oval, shade, w, h, face.cy + face.ry * 1.02) };
}

// Walk along the person's outline, giving smooth chains of points with an inward direction.
function traceEdge(mask, bust, w, h) {
  const isEdge = new Uint8Array(w * h), chains = [];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    if (bust[i] && (!mask[i - 1] || !mask[i + 1] || !mask[i - w] || !mask[i + w])) isEdge[i] = 1;
  }
  const next = i => {
    for (const o of [1, w, -1, -w, w + 1, w - 1, -w + 1, -w - 1]) if (isEdge[i + o]) return i + o;
    return -1;
  };
  for (let s = 0; s < w * h; s++) {
    if (!isEdge[s]) continue;
    const walk = [];
    for (let i = s; i >= 0; i = next(i)) { isEdge[i] = 0; walk.push(i); }
    const other = [];                                   // the start may be mid-line, so walk the other way too
    for (let i = next(s); i >= 0; i = next(i)) { isEdge[i] = 0; other.push(i); }
    const line = other.reverse().concat(walk);
    if (line.length < 4) continue;
    chains.push(line.map((_, k) => {
      let x = 0, y = 0, c = 0;
      for (let j = Math.max(0, k - 3); j <= Math.min(line.length - 1, k + 3); j++) { x += line[j] % w; y += (line[j] / w) | 0; c++; }
      const ox = line[k] % w, oy = (line[k] / w) | 0;
      let nx = 0, ny = 0;
      for (let v = -4; v <= 4; v++) for (let u = -4; u <= 4; u++) {
        const xx = ox + u, yy = oy + v;
        if (xx >= 0 && yy >= 0 && xx < w && yy < h && mask[yy * w + xx]) { nx += u; ny += v; }
      }
      const len = Math.hypot(nx, ny) || 1;
      return { x: x / c, y: y / c, nx: nx / len, ny: ny / len };
    }));
  }
  return chains;
}

// The strongest brightness edges in hair and clothes, strongest first.
function findLines(L, bust, skin, oval, shade, w, h) {
  const blur = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    let s = 0;
    for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) s += L[(y + v) * w + x + u];
    blur[y * w + x] = s / 9;
  }
  const spots = [];
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const i = y * w + x;
    if (!bust[i] || skin[i] || oval[i] || shade[i]) continue;
    spots.push({ x, y, g: Math.hypot(blur[i + 1] - blur[i - 1], blur[i + w] - blur[i - w]) });
  }
  const cut = percentile(spots.map(s => s.g), 0.62);
  return spots.filter(s => s.g >= cut && s.g > 0).sort((a, b) => b.g - a.g);
}

// Seams, collar, buttons, pocket and folds of the clothes, as thin connected lines (most noticeable first).
// Each edge is judged against the fabric around it, so soft folds in a plain shirt are found too.
function findSeams(L, bust, skin, oval, shade, w, h, topY) {
  const n = w * h, soft = new Float32Array(n), g = new Float32Array(n), gx = new Float32Array(n), gy = new Float32Array(n), ok = new Uint8Array(n);
  const y0 = Math.max(4, Math.round(topY));
  for (let y = Math.max(1, y0 - 3); y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    let sum = 0;
    for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) sum += L[(y + v) * w + x + u] * (2 - Math.abs(u)) * (2 - Math.abs(v));
    soft[y * w + x] = sum / 16;
  }
  for (let y = y0; y < h - 3; y++) for (let x = 3; x < w - 3; x++) {
    const i = y * w + x;
    if (!bust[i] || skin[i] || oval[i] || shade[i]) continue;
    if (!bust[i - 3] || !bust[i + 3] || !bust[i - 3 * w]) continue;        // the outline is already drawn
    ok[i] = 1;
    gx[i] = soft[i + 1] - soft[i - 1]; gy[i] = soft[i + w] - soft[i - w];
    g[i] = Math.hypot(gx[i], gy[i]);
  }
  // Average edge strength nearby, for judging each spot against its surroundings
  const sum = new Float64Array((w + 1) * (h + 1)), cnt = new Float64Array((w + 1) * (h + 1)), s = w + 1;
  for (let y = 0; y < h; y++) for (let x = 0, a = 0, c = 0; x < w; x++) {
    a += g[y * w + x]; c += ok[y * w + x];
    sum[(y + 1) * s + x + 1] = sum[y * s + x + 1] + a; cnt[(y + 1) * s + x + 1] = cnt[y * s + x + 1] + c;
  }
  const line = new Uint8Array(n), power = new Float32Array(n);
  for (let y = y0; y < h - 3; y++) for (let x = 3; x < w - 3; x++) {
    const i = y * w + x;
    if (!ok[i] || g[i] < 0.0045) continue;
    const a = clamp(x - 14, 0, w), b = clamp(x + 15, 0, w), c = clamp(y - 14, 0, h), d = clamp(y + 15, 0, h);
    const box = q => q[d * s + b] - q[c * s + b] - q[d * s + a] + q[c * s + a];
    power[i] = g[i] / (box(sum) / Math.max(1, box(cnt)) + 0.006);
    // Keep only the crest of each edge, so lines are one step thin
    const ax = Math.round(gx[i] / g[i]), ay = Math.round(gy[i] / g[i]);
    if (power[i] > 0.85 && g[i] >= g[i + ax + ay * w] && g[i] > g[i - ax - ay * w]) line[i] = 1;
  }
  // Join neighbouring spots into chains and keep the ones long enough to be a real seam or fold
  const next = i => { for (const o of [1, -1, w, -w, w + 1, w - 1, 1 - w, -1 - w]) if (line[i + o]) return i + o; return -1; };
  const chains = [];
  for (let i0 = 0; i0 < n; i0++) {
    if (!line[i0]) continue;
    const walk = [], back = [];
    for (let i = i0; i >= 0; i = next(i)) { line[i] = 0; walk.push(i); }
    for (let i = next(i0); i >= 0; i = next(i)) { line[i] = 0; back.push(i); }
    const all = back.reverse().concat(walk);
    if (all.length < 9) continue;
    const strength = all.reduce((q, i) => q + power[i], 0) / all.length;
    chains.push({ score: strength * Math.sqrt(all.length), pts: all.map((_, k) => {
      let x = 0, y = 0, c = 0;
      for (let j = Math.max(0, k - 2); j <= Math.min(all.length - 1, k + 2); j++) { x += all[j] % w; y += (all[j] / w) | 0; c++; }
      return [x / c, y / c];
    }) });
  }
  return chains.sort((a, b) => b.score - a.score).map(c => c.pts);
}

// ================================================================ 2. THE DRONE FONT
// Each letter is drawn as pen strokes in a box 4 wide and 6 tall.
const O_ = [[1,0],[3,0],[4,1],[4,5],[3,6],[1,6],[0,5],[0,1],[1,0]], P_ = [[0,6],[0,0],[3,0],[4,1],[4,2],[3,3],[0,3]];
const FONT = {
  A: [[[0,6],[2,0],[4,6]],[[.7,4],[3.3,4]]], B: [[[0,6],[0,0],[3,0],[4,1],[4,2],[3,3],[0,3]],[[3,3],[4,4],[4,5],[3,6],[0,6]]],
  C: [[[4,1],[3,0],[1,0],[0,1],[0,5],[1,6],[3,6],[4,5]]], D: [[[0,0],[0,6],[2.5,6],[4,4.5],[4,1.5],[2.5,0],[0,0]]],
  E: [[[4,0],[0,0],[0,6],[4,6]],[[0,3],[3,3]]], F: [[[4,0],[0,0],[0,6]],[[0,3],[3,3]]],
  G: [[[4,1],[3,0],[1,0],[0,1],[0,5],[1,6],[3,6],[4,5],[4,3.5],[2.5,3.5]]], H: [[[0,0],[0,6]],[[4,0],[4,6]],[[0,3],[4,3]]],
  I: [[[1,0],[3,0]],[[2,0],[2,6]],[[1,6],[3,6]]], J: [[[4,0],[4,5],[3,6],[1,6],[0,5]]],
  K: [[[0,0],[0,6]],[[4,0],[0,3.5]],[[1.3,2.6],[4,6]]], L: [[[0,0],[0,6],[4,6]]], M: [[[0,6],[0,0],[2,3],[4,0],[4,6]]],
  N: [[[0,6],[0,0],[4,6],[4,0]]], O: [O_], P: [P_], Q: [O_, [[2.5,4.5],[4,6]]], R: [P_, [[2,3],[4,6]]],
  S: [[[4,1],[3,0],[1,0],[0,1],[0,2],[1,3],[3,3],[4,4],[4,5],[3,6],[1,6],[0,5]]], T: [[[0,0],[4,0]],[[2,0],[2,6]]],
  U: [[[0,0],[0,5],[1,6],[3,6],[4,5],[4,0]]], V: [[[0,0],[2,6],[4,0]]], W: [[[0,0],[1,6],[2,3],[3,6],[4,0]]],
  X: [[[0,0],[4,6]],[[4,0],[0,6]]], Y: [[[0,0],[2,3],[4,0]],[[2,3],[2,6]]], Z: [[[0,0],[4,0],[0,6],[4,6]]],
  0: [O_], 1: [[[1,1],[2,0],[2,6]],[[1,6],[3,6]]], 2: [[[0,1],[1,0],[3,0],[4,1],[4,2],[0,6],[4,6]]],
  3: [[[0,1],[1,0],[3,0],[4,1],[4,2],[3,3],[1.5,3]],[[3,3],[4,4],[4,5],[3,6],[1,6],[0,5]]], 4: [[[3,6],[3,0],[0,4],[4,4]]],
  5: [[[4,0],[0,0],[0,3],[3,3],[4,4],[4,5],[3,6],[0,6]]],
  6: [[[4,.5],[3,0],[1,0],[0,1],[0,5],[1,6],[3,6],[4,5],[4,4],[3,3],[0,3]]], 7: [[[0,0],[4,0],[1.5,6]]],
  8: [[[1,3],[0,2],[0,1],[1,0],[3,0],[4,1],[4,2],[3,3],[1,3],[0,4],[0,5],[1,6],[3,6],[4,5],[4,4],[3,3]]],
  9: [[[4,3],[1,3],[0,2],[0,1],[1,0],[3,0],[4,1],[4,5],[3,6],[1,6]]], '-': [[[1,3],[3,3]]],
  '!': [[[2,0],[2,4.2]],[[2,6],[2,6]]], '.': [[[2,6],[2,6]]], '♥': [[[2,6],[0,3],[0,1],[1,0],[2,1],[3,0],[4,1],[4,3],[2,6]]]
};
const cleanName = s => String(s || '').trim().toUpperCase().slice(0, 24);

// Points spaced evenly along a polyline (both ends included).
function alongLine(pts, step) {
  const lens = [0];
  for (let i = 1; i < pts.length; i++) lens.push(lens[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = lens[lens.length - 1];
  if (total < 1e-6) return [pts[0]];
  const n = Math.max(1, Math.round(total / step)), out = [];
  for (let k = 0, s = 1; k <= n; k++) {
    const at = total * k / n;
    while (s < pts.length - 1 && lens[s] < at) s++;
    const f = clamp((at - lens[s - 1]) / (lens[s] - lens[s - 1] || 1), 0, 1);
    out.push([pts[s - 1][0] + (pts[s][0] - pts[s - 1][0]) * f, pts[s - 1][1] + (pts[s][1] - pts[s - 1][1]) * f]);
  }
  return out;
}

// ================================================================ 3. LAYOUT, SKYLINE AND DRONE PLACEMENT
const canvas = $('sky'), ctx = canvas.getContext('2d', { alpha: false });
let W = 0, H = 0, DPR = 1, horizon = 0, skyline = null, skyFill = null;
let photo = null;                      // the photo after readPhoto()
let show = null;                       // the drones after buildShow()
let name = '';

function setSize() {
  W = Math.max(1, innerWidth); H = Math.max(1, innerHeight);
  DPR = Math.min(2, devicePixelRatio || 1);
  canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
  horizon = H * 0.965;
  skyFill = ctx.createLinearGradient(0, 0, 0, horizon);
  skyFill.addColorStop(0, '#010207'); skyFill.addColorStop(1, '#0a0b1a');
  drawSkyline();
}

function drawSkyline() {
  const rand = seeded(7);
  skyline = document.createElement('canvas');
  skyline.width = canvas.width; skyline.height = canvas.height;
  const g = skyline.getContext('2d');
  g.scale(DPR, DPR);
  const glow = g.createLinearGradient(0, H * 0.8, 0, horizon);
  glow.addColorStop(0, 'rgba(70,35,90,0)'); glow.addColorStop(1, 'rgba(90,45,80,0.45)');
  g.fillStyle = glow; g.fillRect(0, H * 0.8, W, horizon - H * 0.8);
  for (let x = 0; x < W;) {
    const bw = (18 + rand() * 55) * clamp(W / 1100, 0.45, 1);
    const bh = H * (0.03 + rand() * rand() * (W > H ? 0.10 : 0.07)), y = horizon - bh;
    g.fillStyle = '#030306';
    g.fillRect(x, y, bw + 0.6, bh + 1);
    if (rand() < 0.12) g.fillRect(x + bw / 2 - 1, y - H * 0.025, 2, H * 0.025);
    for (let wy = y + 4; wy < horizon - 3; wy += 7) for (let wx = x + 3; wx < x + bw - 3; wx += 6) if (rand() < 0.06) {
      g.fillStyle = `rgba(255,${190 + Math.round(rand() * 50)},120,${0.25 + rand() * 0.35})`;
      g.fillRect(wx, wy, 2, 2);
    }
    x += bw;
  }
  g.fillStyle = '#000'; g.fillRect(0, horizon, W, H - horizon);
}

// Average colour of a small patch of the photo, plus what's in it.
function patchAt(p, x, y, rad) {
  x = Math.round(x); y = Math.round(y);
  let r = 0, g = 0, b = 0, n = 0, dark = 0, skin = 0, white = 0;
  for (let v = y - rad; v <= y + rad; v++) for (let u = x - rad; u <= x + rad; u++) {
    if (u < 0 || v < 0 || u >= p.w || v >= p.h) continue;
    const i = v * p.w + u;
    if (!p.mask[i]) continue;
    const pr = p.rgb[i * 3], pg = p.rgb[i * 3 + 1], pb = p.rgb[i * 3 + 2], l = p.L[i];
    r += pr; g += pg; b += pb; n++;
    if (l < p.FACE_L * 0.38) dark++;
    if (p.skin[i]) skin++;
    // Eye white: greyer than the skin but still fairly bright
    const mx = Math.max(pr, pg, pb), sat = mx ? (mx - Math.min(pr, pg, pb)) / mx : 0;
    if (l > p.FACE_L * 0.62 && (p.face.grey ? l > p.FACE_L * 0.95 : sat < p.skinSat * 0.62)) white++;
  }
  if (!n) return null;
  r /= n; g /= n; b /= n;
  return { r, g, b, L: lum(r, g, b), dark: dark / n, skin: skin / n, white: white / n };
}

// Photo colour -> rich, bright drone colour.
function droneColour(c, isLine) {
  let q = [c.r * 1.35 + 30, c.g * 1.35 + 20, c.b * 1.35 + 25];
  const mean = (q[0] + q[1] + q[2]) / 3;
  q = q.map(v => Math.max(0, mean + (v - mean) * 1.45));
  const k = 255 / Math.max(q[0], q[1], q[2], 1);
  const v = Math.min(1, 0.5 + 0.7 * Math.pow(c.L, 0.9));
  return q.map(x => isLine ? Math.min(255, x * k * 0.62 + 255 * 0.3) : x * k * v);
}

// Find the nose: its centre line (midway between the eyes) and the two nostrils (the darkest spots near its base).
function findNose(p) {
  const f = p.face, sides = [-1, 1].map(side => {
    const xs = [];
    for (let y = Math.round(f.y0 + f.h * 0.28); y < f.y0 + f.h * 0.5; y++) for (let x = Math.round(f.cx - f.w * 0.42); x < f.cx + f.w * 0.42; x++) {
      if ((x - f.cx) * side < f.w * 0.08) continue;
      const c = patchAt(p, x, y, 2);
      if (c && c.dark > 0.15 && c.white > 0.15) xs.push(x);
    }
    return xs.length > 5 ? percentile(xs, 0.5) : null;
  });
  const x = sides[0] !== null && sides[1] !== null ? clamp((sides[0] + sides[1]) / 2, f.cx - f.w * 0.08, f.cx + f.w * 0.08) : f.cx;
  const nostrils = [-1, 1].map(side => {
    let best = { x: x + side * f.w * 0.085, y: f.y0 + f.h * 0.62, L: Infinity };
    for (let y = Math.round(f.y0 + f.h * 0.57); y <= f.y0 + f.h * 0.655; y++) for (let d = f.w * 0.05; d <= f.w * 0.14; d++) {
      const c = patchAt(p, x + side * d, y, 1);
      if (c && c.L < best.L) best = { x: x + side * d, y, L: c.L };
    }
    return best;
  });
  const top = f.y0 + f.h * 0.4, base = f.y0 + f.h * 0.67;
  // Narrow at the bridge, wide at the nostrils, rounded off underneath
  const halfAt = v => {
    const t = (v - top) / (base - top);
    if (t < 0 || t > 1) return 0;
    return f.w * (0.075 + 0.125 * smoothstep((t - 0.25) / 0.45)) * (t > 0.85 ? Math.sqrt(Math.max(0, 1 - ((t - 0.85) / 0.15) ** 2 * 0.75)) : 1);
  };
  return { x, top, base, nostrils, inside: (u, v) => Math.abs(u - x) < halfAt(v) };
}

function buildShow() {
  if (!photo) { show = null; return; }
  const p = photo, f = p.face, rand = seeded(42);
  const mx = Math.max(...p.skinRGB);
  p.skinSat = mx ? (mx - Math.min(...p.skinRGB)) / mx : 0;

  // --- where the portrait and the name go
  const textH = name ? Math.min(H * 0.06, W * 0.1) : 0, gap = name ? H * 0.02 : 0;
  const room = horizon - H * (W > H ? 0.14 : 0.11);
  const scale = Math.max(0.05, Math.min(W * 0.9 / p.w, (room - textH - gap) / p.h));
  const pw = p.w * scale, ph = p.h * scale, spare = room - ph - gap - textH;
  const top = Math.max(H * 0.025, W > H ? spare - H * 0.04 : spare * 0.45), left = (W - pw) / 2;

  const sp = Math.max(5, Math.sqrt(p.skinArea * scale * scale / (DRONES * 0.62 * clamp(pw / 900, 0.6, 1))));
  const rad = Math.max(1, Math.round(sp / scale * 0.4)), R = Math.max(1.4, sp * 0.2);

  // --- spatial hash: quickly answers "is there already a drone within this distance?"
  const grid = new Map(), drones = [];
  const key = (a, b) => a * 100003 + b;
  const near = (x, y, dist) => {
    const n = Math.ceil(dist / sp), gx = Math.floor(x / sp), gy = Math.floor(y / sp);
    for (let a = gx - n; a <= gx + n; a++) for (let b = gy - n; b <= gy + n; b++) {
      const cell = grid.get(key(a, b));
      if (cell) for (const o of cell) if ((o.x - x) ** 2 + (o.y - y) ** 2 < dist * dist) return true;
    }
    return false;
  };
  const add = (x, y, rgb, extra) => {
    const o = Object.assign({ x, y, rgb, R, hidden: false, eye: false, sway: 0, side: 0, fade: 1 }, extra);
    const k = key(Math.floor(x / sp), Math.floor(y / sp));
    if (grid.has(k)) grid.get(k).push(o); else grid.set(k, [o]);
    drones.push(o);
    return o;
  };
  // Things every portrait drone needs: the fade at the bottom, and how much it sways if it is hair.
  const portraitExtras = (u, v, c, isFace) => {
    const out = { fade: 0.12 + 0.88 * smoothstep((p.h * 0.985 - v) / (p.h * 0.2)) };
    const ex = (u - f.cx) / f.rx, ey = (v - f.cy) / f.ry;
    if (!isFace && c.L < 0.35 && c.skin < 0.5 && Math.abs(ex) < 2.2 && ey < 2.2) {
      out.sway = clamp((v - p.headTop) / (f.h * 1.5), 0, 1) * smoothstep((Math.hypot(ex, ey) - 1) / 0.5);
      out.side = Math.sign(ex);
    }
    return out;
  };

  // 1) Silhouette: evenly spaced along the outline
  for (const chain of p.edge) {
    let since = Infinity, prev = null;
    for (const e of chain) {
      if (prev) since += Math.hypot(e.x - prev.x, e.y - prev.y) * scale;
      prev = e;
      if (since < sp * 0.92) continue;
      const x = left + e.x * scale, y = top + e.y * scale;
      if (near(x, y, sp * 0.92)) continue;
      const c = patchAt(p, e.x + e.nx * 2.2 * rad, e.y + e.ny * 2.2 * rad, rad) || patchAt(p, e.x, e.y, rad);
      if (!c) continue;
      add(x, y, droneColour(c, c.skin <= 0.5), portraitExtras(e.x, e.y, c, false));
      since = 0;
    }
  }

  // 2) Skin: a clean hex grid, leaving gaps for eyes, brows, nostrils and smile
  const gaps = [], shape = findNose(p);
  // Skin colour for shaded spots: part photo, part average skin, then dimmed (dark photo colours alone look muddy)
  const tone = droneColour({ r: p.skinRGB[0], g: p.skinRGB[1], b: p.skinRGB[2], L: p.FACE_L }, false);
  const shaded = (c, dim) => droneColour(c, false).map((q, i) => (q * 0.3 + tone[i] * 0.7) * dim);
  for (let row = 0, y = top; y < top + ph; row++, y += sp * 0.866) {
    for (let x = left + (row % 2 ? sp / 2 : 0); x < left + pw; x += sp) {
      const u = (x - left) / scale, v = (y - top) / scale, iu = Math.round(u), iv = Math.round(v);
      if (iu < 0 || iv < 0 || iu >= p.w || iv >= p.h || !p.bust[iv * p.w + iu]) continue;
      const c = patchAt(p, u, v, rad), isFace = !!p.oval[iv * p.w + iu];
      if (!c || !(isFace || c.skin > 0.5) || near(x, y, sp * 0.62)) continue;
      const rel = (v - f.y0) / f.h;
      if (isFace) {
        const [hue, sat] = hueSat(c.r, c.g, c.b), lips = (hue < 15 || hue > 335) && sat > 0.3;
        // The line between the lips is thin, so look for it with a finer patch: this draws the smile
        const fine = p.L[iv * p.w + iu], mouthLine = lips && rel > 0.6 && fine < 0.72 * p.localAvg(iu, iv);
        const gap = mouthLine || c.dark > 0.3 || (c.L < 0.8 * p.localAvg(iu, iv) && !lips) || c.L < p.FACE_L * 0.6;
        const wide = patchAt(p, u, v, rad + 1);
        const eye = rel > 0.12 && rel < 0.5 && wide.dark > 0.04 && wide.white > 0.04;
        if (shape.inside(u, v)) continue;                // the nose is drawn separately, below
        // Shadows beside and under the nose become dimmer skin, not holes
        if (gap && rel > 0.52 && rel < 0.71 && Math.abs(u - shape.x) < f.w * 0.26) { add(x, y, shaded(c, 0.55), portraitExtras(u, v, c, true)); continue; }
        if (gap) { gaps.push({ x, y, u, v, c, eye }); continue; }
        add(x, y, droneColour(c, false), { ...portraitExtras(u, v, c, true), eye });
      } else add(x, y, droneColour(c, false), portraitExtras(u, v, c, false));
    }
  }

  let noseL = 0, noseN = 0;
  for (let v = Math.ceil(shape.top); v < shape.base; v++) for (let u = Math.ceil(shape.x - f.w * 0.2); u < shape.x + f.w * 0.2; u++)
    if (shape.inside(u, v)) { noseL += p.L[v * p.w + u]; noseN++; }
  noseL = Math.max(0.1, noseL / Math.max(1, noseN));
  // Nose: lit like the photo: bright along the bridge and tip, dimmer down the sides
  // and around the wings. Only the two nostrils stay empty, so a shadow can never turn into a big hole.
  // Its grid lines up with the face's own grid, so there is no visible seam around the nose.
  const fine = sp / NOSE, fineR = Math.max(0.75, NOSE === 1 ? R : R * 0.62), fineRad = Math.max(1, Math.round(fine / scale * 0.4));
  const firstRow = Math.ceil((shape.top - 1) * scale / (fine * 0.866)), firstCol = Math.floor((shape.x - f.w * 0.21) * scale / fine);
  for (let row = firstRow, y; (y = top + row * fine * 0.866) < top + shape.base * scale; row++) {
    for (let col = firstCol, x; (x = left + (col + (row % 2 ? 0.5 : 0)) * fine) < left + (shape.x + f.w * 0.21) * scale; col++) {
      const u = (x - left) / scale, v = (y - top) / scale;
      if (!shape.inside(u, v) || near(x, y, fine * 0.9)) continue;
      if (shape.nostrils.some(o => ((u - o.x) / (f.w * 0.046)) ** 2 + ((v - o.y) / (f.h * 0.021)) ** 2 < 1)) continue;
      const c = patchAt(p, u, v, fineRad);
      if (!c) continue;
      // Compare with the brightness of the whole nose, so the lit bridge and tip stand out from the shaded sides
      const relief = c.L / noseL, dim = clamp(0.8 + (relief - 1) * 1.5, 0.48, 1), shine = clamp((relief - 1.12) * 1.6, 0, 0.55);
      add(x, y, shaded(c, dim).map(q => q + (255 - q) * shine), { ...portraitExtras(u, v, c, true), R: fineR * (0.85 + 0.25 * dim) });
    }
  }

  // Dark eye spots get a hidden drone that only lights up as the eyelid during a blink.
  for (const s of [-1, 1]) {
    const eyes = drones.filter(o => o.eye).concat(gaps.filter(o => o.eye)).filter(o => (o.x - left) / scale > f.cx === s > 0);
    if (!eyes.length) continue;
    const y0 = Math.min(...eyes.map(e => e.y)), y1 = Math.max(...eyes.map(e => e.y));
    for (const o of gaps) {
      if (o.y < y0 - 1 || o.y > y1 + 1 || !eyes.some(e => Math.hypot(e.x - o.x, e.y - o.y) < sp * 1.6)) continue;
      if (!near(o.x, o.y, sp * 0.62)) add(o.x, o.y, [0, 0, 0], { hidden: true, eye: true });
    }
  }

  // 3) Clothes: evenly spaced drones along each seam and fold, then hair along its strongest strands
  for (const pts of p.seams) {
    for (const [u, v] of alongLine(pts, sp * CLOTH / scale)) {
      const x = left + u * scale, y = top + v * scale;
      if (near(x, y, sp * CLOTH * 0.92)) continue;
      const c = patchAt(p, u, v, rad);
      if (c) add(x, y, droneColour(c, true), { ...portraitExtras(u, v, c, false), R: Math.max(1.1, R * 0.85) });
    }
  }
  // Fabric: faint, widely spaced drones between the seams, brighter where the cloth catches light and gone in the folds
  for (let row = 0, y = top + p.clothTop * scale; y < top + ph; row++, y += sp * 1.05) {
    for (let x = left + (row % 2 ? sp * 0.6 : 0); x < left + pw; x += sp * 1.2) {
      const u = (x - left) / scale, v = (y - top) / scale, i = Math.round(v) * p.w + Math.round(u);
      if (!p.bust[i] || p.skin[i] || p.oval[i] || p.shade[i] || near(x, y, sp * 0.8)) continue;
      const c = patchAt(p, u, v, rad);
      if (!c) continue;
      const light = clamp(0.5 + (c.L / Math.max(0.05, p.localAvg(Math.round(u), Math.round(v))) - 1) * 7, 0, 1);
      if (light < 0.12) continue;
      const extra = portraitExtras(u, v, c, false);
      add(x, y, droneColour(c, false), { ...extra, fade: extra.fade * (0.12 + 0.38 * light), R: Math.max(1, R * 0.75) });
    }
  }
  for (const s of p.lines) {
    if (s.y >= p.clothTop) continue;
    const x = left + s.x * scale, y = top + s.y * scale;
    if (near(x, y, sp * 0.98)) continue;
    const c = patchAt(p, s.x, s.y, rad);
    if (c) add(x, y, droneColour(c, true), portraitExtras(s.x, s.y, c, false));
  }
  const portraitCount = drones.length;

  // 4) The name, in single-stroke letters
  if (name) {
    const advance = ch => ch === ' ' ? 3.4 : 5.6;
    let units = -1.6;
    for (const ch of name) units += advance(ch);
    const u = Math.min(textH / 6, W * 0.82 / units), step = 0.78 * u, placed = [];
    let x = (W - units * u) / 2;
    const y = top + ph + gap;
    for (const ch of name) {
      for (const stroke of FONT[ch] || []) for (const [a, b] of alongLine(stroke, 0.78)) {
        const px = x + a * u, py = y + b * u;
        if (placed.some(q => Math.hypot(q[0] - px, q[1] - py) < step * 0.7)) continue;
        placed.push([px, py]);
        // Long names on small screens get smaller dots, so letters stay made of dots
        drones.push({ x: px, y: py, rgb: [255, 196, 140], R: Math.min(R, step * 0.38), hidden: false, eye: false, sway: 0, side: 0, fade: 1, text: true });
      }
      x += advance(ch) * u;
    }
  }

  // --- launch spots behind the skyline, left to right
  const N = drones.length, cols = Math.ceil(N / 10);
  drones.slice().sort((a, b) => a.x - b.x).forEach((o, i) => {
    o.lx = W * 0.06 + Math.floor(i / 10) / cols * W * 0.88;
    o.ly = H * 0.975 + (i % 10) * H * 0.0016;
    o.d = rand() * 0.22;
  });

  // --- globe: pair each drone with the sphere point in the matching place
  const sphere = [];
  for (let i = 0; i < N; i++) {
    const y = -1 + (2 * i + 1) / N, r = Math.sqrt(1 - y * y), a = i * Math.PI * (3 - Math.sqrt(5));
    sphere.push([Math.cos(a) * r, y, Math.sin(a) * r]);
  }
  const byY = drones.slice().sort((a, b) => a.y - b.y), bands = Math.max(1, Math.round(Math.sqrt(N) / 1.4));
  for (let b = 0; b < bands; b++) {
    const i0 = Math.floor(b * N / bands), i1 = Math.floor((b + 1) * N / bands);
    const ds = byY.slice(i0, i1).sort((a, c) => a.x - c.x), ss = sphere.slice(i0, i1).sort((a, c) => a[0] - c[0]);
    ds.forEach((o, i) => { [o.gx, o.gy, o.gz] = ss[i]; });
  }

  // --- ready-made colour strings; drones of one colour sit together so they can be drawn in one go
  const css = c => `rgb(${c.map(v => Math.round(v)).join(',')})`;
  for (const o of drones) {
    o.rgb = o.rgb.map(v => Math.min(255, Math.round(v / 6) * 6));
    o.col = css(o.rgb);
    o.core = css(o.rgb.map(v => v + (255 - v) * 0.7));
  }
  drones.sort((a, b) => a.col < b.col ? -1 : a.col > b.col ? 1 : a.R - b.R);

  const block = ph + gap + textH;
  const skinTone = droneColour({ r: p.skinRGB[0], g: p.skinRGB[1], b: p.skinRGB[2], L: p.FACE_L }, false);
  show = { drones, nose: shape, sp, R, left, top, pw, ph, scale, portraitCount, skinTone,
    cx: W / 2, cy: top + block * 0.47, radius: 0.4 * Math.min(pw, block),
    faceX: left + f.cx * scale, faceY: top + f.cy * scale, faceRX: f.rx * scale, faceRY: f.ry * scale,
    faceBottom: top + (f.y0 + f.h) * scale };
}

// ================================================================ 4. DRAWING THE DRONES
const BLINKS = [1.2, 5.1, 5.45, 9.6, 13.4];
function blinkAt(t) {
  if (t < 8.3 || t > 19.3) return 0;
  const m = t % 15.5;
  for (const b of BLINKS) if (m >= b && m < b + 0.26) return Math.pow(Math.sin(Math.PI * (m - b) / 0.26), 0.7);
  return 0;
}

function drawDrones(g, t) {
  const S = show, TAU = Math.PI * 2;
  const rot = TAU * (smoother((t - 1.5) / 6.5) + smoother((t - 19.6) / 6.5)), cos = Math.cos(rot), sin = Math.sin(rot);
  const go = (t0, t1, d) => smoother(((t - t0) / (t1 - t0) - d) / (1 - d));
  const breath = 1 + 0.007 * Math.sin(TAU * t / 4.8), lift = -0.003 * S.ph * (0.5 + 0.5 * Math.sin(TAU * t / 4.8));
  const blink = blinkAt(t), endFade = 1 - smoother((t - 26) / 1);

  // Neighbours with the same colour and brightness are collected and filled together (much faster).
  let xs = [], ys = [], col = '', core = '', alpha = -1, r = 0;
  const flush = () => {
    if (!xs.length) return;
    g.globalAlpha = alpha;
    for (const [style, rad] of [[col, r], [core, r * 0.58]]) {
      g.fillStyle = style;
      g.beginPath();
      for (let i = 0; i < xs.length; i++) { g.moveTo(xs[i] + rad, ys[i]); g.arc(xs[i], ys[i], rad, 0, TAU); }
      g.fill();
    }
    xs = []; ys = [];
  };

  for (const o of S.drones) {
    // How far along: toGlobe goes 0 -> 1 -> 0, toFace goes 0 -> 1 -> 0
    const toGlobe = t < 13 ? go(1.2, 4, o.d) : 1 - go(22.8, 26.2, o.d);
    const toFace = t < 13 ? go(4.8, 8.3, o.d) : 1 - go(19.3, 22.8, o.d);
    let x = o.lx, y = o.ly, a = 0.5 * smoother((t - o.d * 2.5) / 0.5) * endFade;
    if (toGlobe > 0 && toFace < 1) {
      const rx = o.gx * cos + o.gz * sin, rz = o.gz * cos - o.gx * sin, per = 1.25 * S.radius / (1.6 - rz * 0.5);
      x += (S.cx + rx * per - x) * toGlobe;
      y += (S.cy + o.gy * per - y) * toGlobe;
      a += (0.35 + 0.65 * (rz + 1) / 2 - a) * toGlobe;
    }
    if (toFace > 0) {
      let px = o.x, py = o.y;
      if (!o.text) {
        px = S.faceX + (px - S.faceX) * breath;
        py = S.faceBottom + (py - S.faceBottom) * breath + lift;
        if (o.sway) {
          const w = o.sway;
          px += w * (3.4 * Math.sin(1.1 * t - o.y * 0.011) + Math.sin(2.3 * t + o.y * 0.03)) + w * o.side * 1.1 * Math.sin(0.55 * t - o.y * 0.0055);
          py += w * 0.6 * Math.sin(1.1 * t - o.y * 0.011 + 1.3);
        }
      }
      x += (px - x) * toFace; y += (py - y) * toFace; a += (o.fade - a) * toFace;
    }
    let c1 = o.col, c2 = o.core;
    if (o.hidden) a *= blink;
    if (blink && o.eye) {
      const c = o.hidden ? S.skinTone : o.rgb.map((v, i) => v + (S.skinTone[i] - v) * blink);
      c1 = `rgb(${c.map(Math.round).join(',')})`;
      c2 = `rgb(${c.map(v => Math.round(v + (255 - v) * 0.7)).join(',')})`;
    }
    a = Math.round(a * 32) / 32;
    if (a <= 0) continue;
    if (c1 !== col || a !== alpha || o.R !== r) { flush(); col = c1; core = c2; alpha = a; r = o.R; }
    xs.push(x); ys.push(y);
  }
  flush();
  g.globalAlpha = 1;
}

// ================================================================ 5. FIREWORKS
const PALETTE = [[0, 30], [45, 55], [120, 160], [190, 210], [280, 320], [330, 350]];
const live = { rockets: [], bursts: [] };
let nextLaunch = 0.6;

function makeBurst(x, y) {
  const roll = Math.random(), willow = roll < 0.18, ring = !willow && roll < 0.48;
  const hues = PALETTE[Math.floor(Math.random() * PALETTE.length)], S = Math.min(W, H) * between(0.2, 0.32), sparks = [];
  for (let i = 0, n = Math.round(between(110, 190)); i < n; i++) {
    const a = Math.random() * Math.PI * 2, v = ring ? S : S * (0.25 + 0.75 * Math.sqrt(Math.random()));
    sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, max: willow ? between(2.6, 3.6) : between(1.3, 2.2),
      col: willow ? 'rgb(255,200,120)' : `hsl(${Math.round(between(hues[0], hues[1]))},100%,64%)` });
  }
  return { x, y, willow, sparks, age: 0, drag: willow ? 1.6 : 1.1, tint: sparks[0].col };
}

function moveBurst(b, dt) {
  b.age += dt;
  const k = Math.exp(-b.drag * dt);
  for (const s of b.sparks) {
    s.vx *= k; s.vy = s.vy * k + H * 0.09 * dt;
    s.x += s.vx * dt; s.y += s.vy * dt;
  }
  b.sparks = b.sparks.filter(s => b.age < s.max);
}

function launch() {
  const pad = Math.min(W, H) * 0.1;
  let x, y, best = -Infinity;
  for (let i = 0; i < 30 && best < 0; i++) {
    const cx = between(0.04, 0.96) * W, cy = between(0.08, 0.8) * horizon;
    // How far outside the box around the portrait (positive = clear of it)
    const out = show ? Math.max(show.left - pad - cx, cx - (show.left + show.pw + pad), show.top - pad - cy, cy - (show.top + show.ph + pad)) : 1;
    if (out > best) { best = out; x = cx; y = cy; }
  }
  const time = between(0.9, 1.5);
  live.rockets.push({ x0: x + between(-0.04, 0.04) * W, x, y, time, age: 0 });
  sound.launch(x, time);
}

function updateFireworks(dt, t) {
  nextLaunch -= dt;
  if (nextLaunch <= 0) {
    const busy = show && t >= 6 && t <= 20;
    launch();
    if (busy && Math.random() < 0.3) launch();
    nextLaunch = busy ? between(0.3, 0.8) : between(0.9, 2.2);
  }
  live.rockets = live.rockets.filter(r => {
    r.age += dt;
    if (r.age < r.time) return true;
    const b = makeBurst(r.x, r.y);
    live.bursts.push(b);
    sound.burst(r.x, r.y, b.willow);
    return false;
  });
  for (const b of live.bursts) moveBurst(b, dt);
  live.bursts = live.bursts.filter(b => b.sparks.length || b.age < 0.6);
}

function drawFireworks(g, { rockets, bursts }) {
  g.globalCompositeOperation = 'lighter';
  g.lineCap = 'round';
  g.lineWidth = 1.8;
  g.strokeStyle = 'rgba(255,220,180,0.8)';
  for (const r of rockets) {
    const at = u => { const e = 1 - (1 - clamp(u, 0, 1)) ** 2; return [r.x0 + (r.x - r.x0) * e, horizon + (r.y - horizon) * e]; };
    const a = at(r.age / r.time), b = at(r.age / r.time - 0.05);
    g.beginPath(); g.moveTo(b[0], b[1]); g.lineTo(a[0], a[1]); g.stroke();
  }
  for (const b of bursts) {
    if (b.age < 0.6) {
      const rad = 0.32 * Math.min(W, H), f = g.createRadialGradient(b.x, b.y, 0, b.x, b.y, rad);
      f.addColorStop(0, b.tint); f.addColorStop(1, 'rgba(0,0,0,0)');
      g.globalAlpha = 0.22 * (1 - b.age / 0.6);
      g.fillStyle = f; g.fillRect(b.x - rad, b.y - rad, rad * 2, rad * 2);
    }
    for (const s of b.sparks) {
      const u = b.age / s.max;
      if (u >= 1) continue;
      g.globalAlpha = Math.pow(1 - u, 1.5) * (u > 0.6 ? 0.6 + 0.4 * Math.sin(40 * b.age + s.max * 50) : 1);
      g.strokeStyle = s.col;
      g.beginPath(); g.moveTo(s.x - s.vx * 0.07, s.y - s.vy * 0.07); g.lineTo(s.x, s.y); g.stroke();
    }
  }
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'source-over';
}

// While the face is up, a soft patch of night sky keeps stray sparks from showing through it.
function shieldFace(g, t) {
  const a = smoother((t - 6) / 2) * (1 - smoother((t - 19.5) / 2));
  if (a <= 0) return;
  g.save();
  g.translate(show.faceX, show.faceY);
  g.scale(show.faceRX * 1.45, show.faceRY * 1.45);
  const f = g.createRadialGradient(0, 0, 0, 0, 0, 1);
  f.addColorStop(0, 'rgb(4,5,14)'); f.addColorStop(0.7, 'rgb(4,5,14)'); f.addColorStop(1, 'rgba(4,5,14,0)');
  g.globalAlpha = a; g.fillStyle = f;
  g.fillRect(-1, -1, 2, 2);
  g.restore();
}

function render(g, t, fireworks) {
  g.setTransform(DPR, 0, 0, DPR, 0, 0);
  g.fillStyle = skyFill;
  g.fillRect(0, 0, W, H);
  drawFireworks(g, fireworks);
  if (show) { shieldFace(g, t); drawDrones(g, t); }
  g.drawImage(skyline, 0, 0, W, H);
}

// ================================================================ 6. FIRECRACKER SOUND (made live, no sound files)
const sound = (() => {
  let ac = null, master, noise, on = store.get('drone-sound') === '1';
  const ready = () => on && ac && ac.state === 'running';
  function start() {
    if (!ac) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      ac = new AC();
      const comp = ac.createDynamicsCompressor();
      comp.threshold.value = -16; comp.ratio.value = 6;
      master = ac.createGain(); master.gain.value = 0.7;
      master.connect(comp); comp.connect(ac.destination);
      noise = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
      const d = noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    ac.resume().catch(() => {});
  }
  // Everything goes through a left/right panner based on where it happens in the sky.
  function panned(x) {
    if (!ac.createStereoPanner) return master;
    const p = ac.createStereoPanner();
    p.pan.value = clamp(x / W * 2 - 1, -1, 1) * 0.85;
    p.connect(master);
    return p;
  }
  function tone(out, at, len, f0, f1, vol, attack) {
    const o = ac.createOscillator(), v = ac.createGain();
    o.frequency.setValueAtTime(f0, at); o.frequency.exponentialRampToValueAtTime(f1, at + len);
    v.gain.setValueAtTime(0.0001, at); v.gain.exponentialRampToValueAtTime(vol, at + attack);
    v.gain.exponentialRampToValueAtTime(0.0001, at + len);
    o.connect(v); v.connect(out); o.start(at); o.stop(at + len + 0.02);
  }
  function hiss(out, at, len, type, f0, f1, vol, attack) {
    const s = ac.createBufferSource(), q = ac.createBiquadFilter(), v = ac.createGain();
    s.buffer = noise; s.loop = true; q.type = type;
    q.frequency.setValueAtTime(f0, at); q.frequency.exponentialRampToValueAtTime(f1, at + len);
    v.gain.setValueAtTime(0.0001, at); v.gain.exponentialRampToValueAtTime(vol, at + attack);
    v.gain.exponentialRampToValueAtTime(0.0001, at + len);
    s.connect(q); q.connect(v); v.connect(out); s.start(at, Math.random() * 1.9); s.stop(at + len + 0.02);
  }
  return {
    get on() { return on; },
    get state() { return ac ? ac.state : 'none'; },
    set(v) { on = v; store.set('drone-sound', v ? '1' : '0'); if (v) start(); else if (ac) ac.suspend(); },
    wake() { if (on && (!ac || ac.state !== 'running')) start(); },
    launch(x, time) {
      if (!ready()) return;
      const out = panned(x), at = ac.currentTime + 0.01;
      if (Math.random() < 0.55) tone(out, at, time, between(700, 1000), between(1800, 2700), 0.035, 0.08);
      hiss(out, at, time, 'bandpass', 2500, 5000, 0.05, 0.1);
    },
    burst(x, y, willow) {
      if (!ready()) return;
      const far = clamp(1 - y / horizon + between(-0.2, 0.2), 0, 1);      // higher up = farther away
      const at = ac.currentTime + 0.04 + far * 0.18, vol = 1 - far * 0.45, out = panned(x);
      tone(out, at, 0.45, 95, 38, 0.9 * vol, 0.008);
      hiss(out, at, between(1.2, 2), 'lowpass', 1200, 160, 0.5 * vol, 0.01);
      hiss(out, at, 0.12, 'highpass', 1800, 1800, 0.35 * vol, 0.003);
      if (willow || Math.random() < 0.35) {
        const from = at + (willow ? 1.4 : 0.8);
        for (let i = 0, n = Math.round(between(26, 56)); i < n; i++)
          hiss(out, from + Math.random() * 1.1, between(0.012, 0.032), 'highpass', 3500, 3500, between(0.06, 0.2) * vol, 0.002);
      }
    }
  };
})();

// ================================================================ 7. RUNNING THE SHOW
let time = 0, last = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));      // a hidden tab just pauses
  last = now;
  time = (time + dt) % LOOP;
  updateFireworks(dt, time);
  render(ctx, time, live);
}

function rebuild() { setSize(); buildShow(); }

function useImage(img) {
  photo = readPhoto(img);
  buildShow();
  time = 0;
  $('welcome').hidden = true;
  $('bReplay').hidden = $('bSave').hidden = $('bName').hidden = false;
}
function showWelcome() {
  $('welcomeName').value = name;
  $('welcome').hidden = false;
  $('bReplay').hidden = $('bSave').hidden = $('bName').hidden = true;
}
let messageTimer;
function say(text) {
  $('message').textContent = text; $('message').hidden = false;
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => { $('message').hidden = true; }, 6000);
}
function loadPhoto(src, problem) {
  const img = new Image();
  if (!/^(data|blob):/.test(src) && location.protocol !== 'file:') img.crossOrigin = 'anonymous';
  const failed = () => { say(problem); if (!photo) showWelcome(); };
  img.onerror = failed;
  img.onload = () => { try { useImage(img); } catch (e) { console.warn(e); failed(); } };
  img.src = src;
}
function loadFile(file) {
  if (!file) return;
  if (!$('welcome').hidden) setName($('welcomeName').value);
  const reader = new FileReader();
  reader.onload = () => loadPhoto(reader.result, "That file couldn't be opened as a photo. Try a JPEG or PNG.");
  reader.onerror = () => say("That file couldn't be read. Try another photo.");
  reader.readAsDataURL(file);
}
function setName(s) { name = cleanName(s); store.set('drone-name', name); }

function savePicture() {
  if (!show) return;
  // Drawn on a separate canvas with its own fireworks, so the live show isn't touched.
  const c = document.createElement('canvas');
  c.width = canvas.width; c.height = canvas.height;
  const pad = Math.min(W, H) * 0.14, bursts = [];
  for (const deg of [-160, -125, -55, -20, 18, 162]) {
    const a = deg * Math.PI / 180;
    const b = makeBurst(clamp(W / 2 + Math.cos(a) * (show.pw / 2 + pad) * 1.25, W * 0.06, W * 0.94),
      clamp(show.top + show.ph / 2 + Math.sin(a) * (show.ph / 2 + pad) * 1.1, horizon * 0.08, horizon * 0.8));
    for (let i = 0; i < 33; i++) moveBurst(b, 0.55 / 33);
    bursts.push(b);
  }
  render(c.getContext('2d'), 14, { rockets: [], bursts });
  c.toBlob(blob => {
    if (!blob) { say("The picture couldn't be saved. Please try again."); return; }
    const a = document.createElement('a'), url = URL.createObjectURL(blob);
    const file = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
    a.href = url; a.download = (file ? file + '-' : '') + 'drone-show.png';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }, 'image/png');
}

// ================================================================ 8. BUTTONS, KEYS, DRAG AND DROP
const SOUND_ON = 'M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z';
const SOUND_OFF = 'M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z';
function showSoundState() {
  const label = sound.on ? 'Turn sound off' : 'Turn sound on';
  $('soundIcon').setAttribute('d', sound.on ? SOUND_ON : SOUND_OFF);
  $('bSound').title = label + ' (M)';
  $('bSound').setAttribute('aria-label', label);
}
const actions = {
  u: () => $('file').click(),
  n: () => {
    if (!show) return;
    const answer = prompt('Name to write in drones (leave empty for none):', name);
    if (answer !== null) { setName(answer); buildShow(); }
  },
  r: () => { time = 0; },
  s: savePicture,
  m: () => { sound.set(!sound.on); showSoundState(); }
};
for (const [id, k] of [['bPhoto', 'u'], ['bName', 'n'], ['bReplay', 'r'], ['bSave', 's'], ['bSound', 'm']])
  $(id).addEventListener('click', e => { actions[k](); if (e.detail) e.currentTarget.blur(); });
$('choose').addEventListener('click', actions.u);
$('file').addEventListener('change', e => { loadFile(e.target.files[0]); e.target.value = ''; });
canvas.addEventListener('click', () => { if (show) time = 4.8; });

let idleTimer;
function wakeBar() {
  $('bar').classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => $('bar').classList.add('idle'), 2800);
}
addEventListener('pointermove', wakeBar);
addEventListener('pointerdown', wakeBar);
// If sound was on last time, the first click or key press brings it back.
addEventListener('click', () => sound.wake());
addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.target.tagName === 'INPUT') return;
  const act = actions[e.key.toLowerCase()];
  if (act) { e.preventDefault(); wakeBar(); act(); }
  sound.wake();
});
addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('dropping'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
addEventListener('drop', e => { e.preventDefault(); document.body.classList.remove('dropping'); loadFile(e.dataTransfer.files[0]); });
let resizeTimer;
addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(rebuild, 120); });

// ---------------------------------------------------------------- start
const query = new URLSearchParams(location.search), savedName = store.get('drone-name');
name = cleanName(query.has('name') ? query.get('name') : savedName !== null ? savedName : DEFAULT_NAME);
showSoundState();
setSize();
wakeBar();
const first = query.get('photo') || window.PHOTO_SRC;
if (first) loadPhoto(first, "That photo couldn't be opened here. Use the photo button to choose one."); else showWelcome();
requestAnimationFrame(now => { last = now; frame(now); });

// Handy in the browser console, and used for testing: DroneShow.at(14) draws one moment of the show.
window.DroneShow = { at(t) { time = t; }, get time() { return time; }, get show() { return show; }, get photo() { return photo; },
  render: t => render(ctx, t, live), get sound() { return sound.state; }, live };
})();
