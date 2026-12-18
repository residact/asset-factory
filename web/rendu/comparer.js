// Compare un modèle (.glb) à des images de référence (vues de face, de côté, de dessus…) et mesure ces références.
// Portage navigateur (three.js + canvas) de l'ancien comparer.gd : détourage des références, rendus orthographiques
// du modèle (couleur + silhouette), alignement (échelle uniforme, centres des boîtes, essai en miroir), recouvrement
// IoU, écarts de profil en mètres, contours en repère sculta, planche référence | modèle | superposition.
// Repère glTF (docs/THREEJS.md §2) : Y en haut, +Z avant (le nez), mètres.
// Paramètres d'URL : --glb (facultatif), refs=vue=chemin,chemin…, longueur=m. Renvoie window.compare() →
// { resultat: { vues, projection?, colonnes? }, fichiers: { nom.png|nom.jpg : dataURL } }.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const WORK = 400;      // côté de travail des silhouettes (pixels)
const STATIONS = 16;   // nombre de tranches des profils
const PANEL = 300;     // hauteur d'une vignette de la planche
const ATLAS_W = 1024;  // largeur d'une vue dans la planche de projection
const COLONNES = 128;  // colonnes de la silhouette de référence données pour caler la projection

const params = new URLSearchParams(location.search);
const snap = (v, p) => Math.round(v / p) * p; // snappedf : multiple de p le plus proche

// ---------------------------------------------------------------- images

async function chargerImage(chemin) {
  const r = await fetch(chemin);
  if (!r.ok) throw new Error(`image illisible : ${chemin} (${r.status})`);
  const bmp = await createImageBitmap(await r.blob());
  return bmp;
}

/** Redimensionne (lissé) pour tenir dans WORK en gardant le format ; renvoie { canvas, w, h, data }. */
function redimensionner(img) {
  let rw = WORK, rh = Math.max(1, Math.round((WORK * img.height) / img.width));
  if (img.height > img.width) { rh = WORK; rw = Math.max(1, Math.round((WORK * img.width) / img.height)); }
  const c = document.createElement("canvas");
  c.width = rw; c.height = rh;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, rw, rh);
  return { canvas: c, w: rw, h: rh, data: ctx.getImageData(0, 0, rw, rh).data };
}

function canvasDe(data, w, h) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  c.getContext("2d").putImageData(new ImageData(data, w, h), 0, 0);
  return c;
}

// ---------------------------------------------------------------- détourage (segmentation)

const cdist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const hsv = (r, g, b) => { const v = Math.max(r, g, b); const n = Math.min(r, g, b); return [v, v === 0 ? 0 : (v - n) / v]; };

function erode(m, w, h) {
  const o = m.slice();
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    if (m[i] === 1 && (m[i - 1] === 0 || m[i + 1] === 0 || m[i - w] === 0 || m[i + w] === 0)) o[i] = 0;
  }
  return o;
}
function dilate(m, w, h) {
  const o = m.slice();
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    if (m[i] === 0 && (m[i - 1] === 1 || m[i + 1] === 1 || m[i - w] === 1 || m[i + w] === 1)) o[i] = 1;
  }
  return o;
}

/** Garde les composantes d'au moins 1 % de la plus grande (antennes fines comprises si elles touchent). */
function keepBig(m, w, h) {
  const label = new Int32Array(w * h).fill(-1);
  const sizes = [];
  const pile = [];
  for (let start = 0; start < w * h; start++) {
    if (!m[start] || label[start] >= 0) continue;
    const id = sizes.length;
    let count = 0;
    pile.length = 0; pile.push(start); label[start] = id;
    while (pile.length) {
      const i = pile.pop();
      count++;
      const x = i % w, y = (i - x) / w;
      const voisins = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
      for (const n of voisins) if (n >= 0 && m[n] === 1 && label[n] < 0) { label[n] = id; pile.push(n); }
    }
    sizes.push(count);
  }
  const big = Math.max(...sizes, 0);
  const o = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) o[i] = label[i] >= 0 && sizes[label[i]] * 100 >= big ? 1 : 0;
  return o;
}

/**
 * Détourage d'une vue de référence sur fond uni ou texturé (béton, studio) : le fond est la couleur du bord de
 * l'image ; il est rempli depuis les bords, arrêté par les pixels de couleur différente ET par les contours nets
 * (les panneaux clairs proches du fond restent dans l'objet s'ils sont cernés d'un trait).
 */
function segmenter(data, w, h) {
  // Image lissée (boîte 3 × 3) : le grain du fond ne compte plus.
  const col = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let r = 0, g = 0, b = 0, n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && yy >= 0 && xx < w && yy < h) { const i = (yy * w + xx) * 4; r += data[i]; g += data[i + 1]; b += data[i + 2]; n++; }
    }
    const i = (y * w + x) * 3;
    col[i] = r / n / 255; col[i + 1] = g / n / 255; col[i + 2] = b / n / 255;
  }
  const px = (i, k) => col[i * 3 + k];
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) lum[i] = 0.2126 * px(i, 0) + 0.7152 * px(i, 1) + 0.0722 * px(i, 2);
  // Gradient (Sobel) de la luminance lissée.
  const grad = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const gx = (lum[i - w + 1] + 2 * lum[i + 1] + lum[i + w + 1]) - (lum[i - w - 1] + 2 * lum[i - 1] + lum[i + w - 1]);
    const gy = (lum[i + w - 1] + 2 * lum[i + w] + lum[i + w + 1]) - (lum[i - w - 1] + 2 * lum[i - w] + lum[i - w + 1]);
    grad[i] = Math.sqrt(gx * gx + gy * gy);
  }
  const band = Math.max(3, Math.floor(w / 50));
  let mr = 0, mg = 0, mb = 0, count = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++)
    if (x < band || y < band || x >= w - band || y >= h - band) { const i = (y * w + x) * 3; mr += col[i]; mg += col[i + 1]; mb += col[i + 2]; count++; }
  const mean = [mr / count, mg / count, mb / count];
  const dists = [], grads = [];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++)
    if (x < band || y < band || x >= w - band || y >= h - band) {
      const i = y * w + x;
      dists.push(cdist([px(i, 0), px(i, 1), px(i, 2)], mean));
      grads.push(grad[i]);
    }
  dists.sort((a, b) => a - b);
  grads.sort((a, b) => a - b);
  const thr = dists[Math.floor(dists.length * 0.98)] * 1.15 + 0.025;
  const gthr = Math.max(grads[Math.floor(grads.length * 0.99)] * 1.6, 0.12);
  // Barrière : ce qui n'est pas du fond (couleur ou contour), épaissie d'un pixel pour boucher les fentes.
  const wall = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const c = [px(i, 0), px(i, 1), px(i, 2)];
    const [v, s] = hsv(...c);
    const [mv, ms] = hsv(...mean);
    // Ombre portée au sol : plus sombre que le fond mais de même teinte (peu saturée), sans contour net.
    const shadow = c[0] !== undefined && v < mv && v > mv * 0.35 && s < 0.16 && Math.abs(s - ms) < 0.1 && grad[i] < gthr;
    wall[i] = (cdist(c, mean) < thr && grad[i] < gthr) || shadow ? 0 : 1;
  }
  const barriere = dilate(wall, w, h);
  // Remplissage du fond depuis les bords.
  const bg = new Uint8Array(w * h);
  const pile = [];
  for (let x = 0; x < w; x++) { pile.push(x); pile.push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { pile.push(y * w); pile.push(y * w + w - 1); }
  while (pile.length) {
    const i = pile.pop();
    if (bg[i] === 1 || barriere[i] === 1) continue;
    bg[i] = 1;
    const x = i % w, y = (i - x) / w;
    if (x > 0) pile.push(i - 1);
    if (x < w - 1) pile.push(i + 1);
    if (y > 0) pile.push(i - w);
    if (y < h - 1) pile.push(i + w);
  }
  const obj = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) obj[i] = 1 - bg[i];
  // Rend le pixel de la barrière, puis enlève les poussières.
  const e = erode(obj, w, h);
  return keepBig(dilate(e, w, h), w, h);
}

function maskBounds(m, w, h) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++)
    if (m[y * w + x] === 1) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (x1 < 0) return null;
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

function maskPng(m, w, h) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) { const v = m[i] === 1 ? 255 : 0; d[i * 4] = v; d[i * 4 + 1] = v; d[i * 4 + 2] = v; d[i * 4 + 3] = 255; }
  return canvasDe(d, w, h).toDataURL("image/png");
}

// ---------------------------------------------------------------- mesures

function colExtent(m, w, x, rb) {
  let a = -1, b = -2;
  for (let y = rb.y; y < rb.y + rb.h; y++) if (m[y * w + x] === 1) { if (a < 0) a = y; b = y; }
  return { a, b };
}
function rowExtent(m, w, y, rb) {
  let a = -1, b = -2;
  for (let x = rb.x; x < rb.x + rb.w; x++) if (m[y * w + x] === 1) { if (a < 0) a = x; b = x; }
  return { a, b };
}

/** Direction de la caméra (depuis le centre) et vecteur haut de l'image, pour chaque vue (repère glTF). */
function viewAxes(vue) {
  switch (vue) {
    case "face": return { dir: [0, 0, 1], up: [0, 1, 0], axH: "x", axV: "y", ech: "" };
    case "arriere": return { dir: [0, 0, -1], up: [0, 1, 0], axH: "x", axV: "y", ech: "" };
    case "cote_droit": return { dir: [-1, 0, 0], up: [0, 1, 0], axH: "z", axV: "y", ech: "h" };
    case "cote_gauche": case "cote": return { dir: [1, 0, 0], up: [0, 1, 0], axH: "z", axV: "y", ech: "h" };
    case "dessous": return { dir: [0, -1, 0], up: [0, 0, 1], axH: "x", axV: "z", ech: "v" };
    default: return { dir: [0, 1, 0], up: [0, 0, 1], axH: "x", axV: "z", ech: "v" };
  }
}

/** Plan des contours en coordonnées sculta (Z en haut, nez en −Y, arrière en +Y) : côté (y, z), dessus/dessous (x, y), face (x, z). */
function planSculta(axes) {
  if (Math.abs(axes.dir[0]) > 0.5) return "yz";
  if (Math.abs(axes.dir[1]) > 0.5) return "xy";
  return "xz";
}

const areaPoly = (poly) => {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s * 0.5;
};

/** Simplification Douglas-Peucker d'une boucle fermée (tolérance en pixels). */
function simplifier(pts, eps) {
  if (pts.length < 4) return pts;
  const dp = (a, b, out) => {
    // distance du point le plus éloigné du segment [a, b]
    let best = -1, bi = -1;
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    for (let i = a.i + 1; i < b.i; i++) {
      const p = pts[i];
      const d = Math.abs((p[0] - a.x) * dy - (p[1] - a.y) * dx) / len;
      if (d > best) { best = d; bi = i; }
    }
    if (best > eps && bi > 0) { dp({ i: a.i, x: a.x, y: a.y }, { i: bi, x: pts[bi][0], y: pts[bi][1] }, out); dp({ i: bi, x: pts[bi][0], y: pts[bi][1] }, b, out); }
    else out.push(b);
  };
  const out = [];
  // Boucle fermée (premier point = dernier) : on coupe au point le plus éloigné du premier,
  // puis deux Douglas-Peucker — une corde nulle dégénérerait.
  let fi = 0, fd = -1;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]);
    if (d > fd) { fd = d; fi = i; }
  }
  dp({ i: 0, x: pts[0][0], y: pts[0][1] }, { i: fi, x: pts[fi][0], y: pts[fi][1] }, out);
  dp({ i: fi, x: pts[fi][0], y: pts[fi][1] }, { i: pts.length - 1, x: pts[pts.length - 1][0], y: pts[pts.length - 1][1] }, out);
  return out.map((p) => [p.x, p.y]);
}

/**
 * Contours de la silhouette (marching squares + simplification), en mètres, dans le plan sculta de la vue, centrés
 * sur la boîte de la silhouette. Les petites taches (< 2 % de la plus grande) sont ignorées.
 */
function contours(m, w, h, rb, mpp, axes) {
  const plein = (x, y) => (x >= 0 && y >= 0 && x < w && y < h && m[y * w + x] === 1);
  // Marching squares : un segment par case, aux milieux des arêtes crossed.
  const segs = [];
  for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) {
    const a = plein(x, y) ? 8 : 0, b = plein(x + 1, y) ? 4 : 0, c = plein(x + 1, y + 1) ? 2 : 0, d = plein(x, y + 1) ? 1 : 0;
    const idx = a | b | c | d;
    const T = [x + 0.5, y], R = [x + 1, y + 0.5], B = [x + 0.5, y + 1], L = [x, y + 0.5];
    const selon = {
      1: [[L, B]], 2: [[B, R]], 3: [[L, R]], 4: [[T, R]], 6: [[T, B]], 7: [[T, L]], 8: [[T, L]], 9: [[T, B]],
      11: [[T, R]], 12: [[L, R]], 13: [[R, B]], 14: [[L, B]],
      5: [[T, L], [R, B]], 10: [[T, R], [L, B]],
    }[idx];
    if (selon) for (const [p, q2] of selon) segs.push([p, q2]);
  }
  // Chaînage des segments en boucles fermées (les milieux d'arêtes sont partagés par deux cases).
  const cle = (p) => `${p[0]}|${p[1]}`;
  const parCle = new Map();
  segs.forEach((s, i) => {
    for (const p of s) { const k = cle(p); if (!parCle.has(k)) parCle.set(k, []); parCle.get(k).push(i); }
  });
  const utilise = new Uint8Array(segs.length);
  const loops = [];
  for (let i = 0; i < segs.length; i++) {
    if (utilise[i]) continue;
    utilise[i] = 1;
    const loop = [segs[i][0], segs[i][1]];
    // Marche dans les deux directions depuis la graine : un cycle se referme sur lui-même ;
    // une traînée (silhouette coupée par le bord de l'image) est refermée en reliant ses deux bouts.
    const vus = new Set([cle(loop[0]), cle(loop[1])]);
    let ferme = false;
    for (; !ferme;) {
      const fin = loop[loop.length - 1], deb = loop[0];
      const av = (parCle.get(cle(fin)) ?? []).filter((j) => !utilise[j]);
      const ar = (parCle.get(cle(deb)) ?? []).filter((j) => !utilise[j]);
      if (!av.length && !ar.length) break;
      for (const [cote, liste] of [[fin, av], [deb, ar]]) {
        if (ferme || !liste.length) continue;
        const j = liste[0];
        utilise[j] = 1;
        const s = segs[j];
        const p = cle(s[0]) === cle(cote) ? s[1] : s[0];
        const kp = cle(p);
        if (cote === fin) loop.push(p); else loop.unshift(p);
        if (vus.has(kp)) ferme = true; else vus.add(kp);
      }
    }
    if (loop.length > 3) {
      if (!ferme) loop.push(loop[0]); // traînée ouverte : on referme le polygone sur elle-même
      loops.push(loop);
    }
  }
  // Simplification, filtrage des taches, puis passage en repère sculta.
  const plans = [];
  for (const loop of loops) {
    const simp = simplifier(loop, 1.5);
    if (simp.length > 2) plans.push(simp);
  }
  const biggest = Math.max(...plans.map((p) => Math.abs(areaPoly(p))), 1e-9);
  const dir = axes.dir, up = axes.up;
  const right = [-0, 0, 0];
  right[0] = (-dir[1]) * up[2] - (-dir[2]) * up[1];
  right[1] = (-dir[2]) * up[0] - (-dir[0]) * up[2];
  right[2] = (-dir[0]) * up[1] - (-dir[1]) * up[0];
  const rl = Math.hypot(...right) || 1;
  for (let k = 0; k < 3; k++) right[k] /= rl;
  const c = { x: rb.x + rb.w / 2, y: rb.y + rb.h / 2 };
  const plan = planSculta(axes);
  const out = [];
  for (const poly of plans) {
    if (Math.abs(areaPoly(poly)) < 0.02 * biggest) continue;
    const pts = poly.map((p) => {
      const g = [
        right[0] * ((p[0] - c.x) * mpp) + up[0] * ((c.y - p[1]) * mpp),
        right[1] * ((p[0] - c.x) * mpp) + up[1] * ((c.y - p[1]) * mpp),
        right[2] * ((p[0] - c.x) * mpp) + up[2] * ((c.y - p[1]) * mpp),
      ];
      const sc = [g[0], -g[2], g[1]]; // glTF (x, y, z) → sculta (x, −z, y)
      const a = plan === "yz" ? sc[1] : sc[0];
      const b2 = plan === "xy" ? sc[1] : sc[2];
      return [snap(a, 0.01), snap(b2, 0.01)];
    });
    out.push(pts);
  }
  return out;
}

/** Mesures de la référence en mètres : boîte, et profil (étendue perpendiculaire) en tranches le long des deux axes. */
function mesurer(m, w, h, rb, mpp, axes) {
  const cols = [], rows = [];
  for (let k = 0; k < STATIONS; k++) {
    const x = rb.x + Math.floor(((k + 0.5) * rb.w) / STATIONS);
    const ext = colExtent(m, w, x, rb);
    const cx = snap((x - (rb.x + rb.w / 2)) * mpp, 0.01);
    cols.push(ext.b >= ext.a ? [cx, snap((rb.y + rb.h / 2 - ext.a) * mpp, 0.01), snap((rb.y + rb.h / 2 - ext.b) * mpp, 0.01)] : [cx, null, null]);
    const y = rb.y + Math.floor(((k + 0.5) * rb.h) / STATIONS);
    const ey = rowExtent(m, w, y, rb);
    const cy = snap((rb.y + rb.h / 2 - y) * mpp, 0.01);
    rows.push(ey.b >= ey.a ? [cy, snap((ey.a - (rb.x + rb.w / 2)) * mpp, 0.01), snap((ey.b - (rb.x + rb.w / 2)) * mpp, 0.01)] : [cy, null, null]);
  }
  return {
    taille_m: [snap(rb.w * mpp, 0.01), snap(rb.h * mpp, 0.01)],
    axes_image: [axes.axH, axes.axV],
    colonnes: cols,
    rangees: rows,
    plan_sculta: planSculta(axes),
    contours_sculta: contours(m, w, h, rb, mpp, axes),
  };
}

// ---------------------------------------------------------------- comparaison modèle ↔ référence

const coord = (p, axe) => (axe === "x" ? p[0] : axe === "y" ? p[1] : p[2]);

/** Silhouette du modèle ramenée dans le cadre de la référence (échelle s, centres confondus, miroir éventuel). */
function warp(mm, mb, rw, rh, rb, s, flip) {
  const o = new Uint8Array(rw * rh);
  const rc = { x: rb.x + rb.w / 2, y: rb.y + rb.h / 2 };
  const mc = { x: mb.x + mb.w / 2, y: mb.y + mb.h / 2 };
  for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
    let dx = (x + 0.5 - rc.x) / s;
    if (flip) dx = -dx;
    const sx = Math.floor(mc.x + dx), sy = Math.floor(mc.y + (y + 0.5 - rc.y) / s);
    if (sx >= 0 && sy >= 0 && sx < WORK && sy < WORK) o[y * rw + x] = mm[sy * WORK + sx];
  }
  return o;
}

/**
 * Alignement : le modèle est mis à l'échelle de la référence (plus grande dimension de la référence), centres des
 * boîtes confondus ; essai en miroir horizontal. Renvoie IoU, miroir, rapports d'aspect et écarts de profil (m).
 */
function comparer(rm, rw, rh, rb, mm, mb, mpp, axes, wc, right, up) {
  const s = rb.w >= rb.h ? rb.w / mb.w : rb.h / mb.h;
  let best = null;
  for (const flip of [false, true]) {
    const warped = warp(mm, mb, rw, rh, rb, s, flip);
    let inter = 0, uni = 0;
    for (let i = 0; i < rw * rh; i++) {
      const a = rm[i], b = warped[i];
      if (a === 1 && b === 1) inter++;
      if (a === 1 || b === 1) uni++;
    }
    const iou = inter / Math.max(1, uni);
    if (!best || iou > best.iou) best = { iou, miroir: flip, masque: warped };
  }
  const wb = maskBounds(best.masque, rw, rh) ?? { x: 0, y: 0, w: 0, h: 0 };
  const rmpp = mpp / s;
  const ecarts = [];
  const rcx = rb.x + rb.w / 2, rcy = rb.y + rb.h / 2;
  for (let k = 0; k < STATIONS; k++) {
    const x = rb.x + Math.floor(((k + 0.5) * rb.w) / STATIONS);
    const er = colExtent(rm, rw, x, { x: 0, y: 0, w: rw, h: rh });
    const em = colExtent(best.masque, rw, x, { x: 0, y: 0, w: rw, h: rh });
    const hr = Math.max(0, er.b - er.a + 1) * rmpp;
    const hm = Math.max(0, em.b - em.a + 1) * rmpp;
    const off = (x + 0.5 - rcx) * rmpp * (best.miroir ? -1 : 1);
    const pos = coord([wc[0] + right[0] * off, wc[1] + right[1] * off, wc[2] + right[2] * off], axes.axH);
    if (Math.abs(hr - hm) > 0.06 * rb.h * rmpp)
      ecarts.push({ le_long_de: axes.axH, a: snap(pos, 0.01), mesure: axes.axV, reference: snap(hr, 0.01), modele: snap(hm, 0.01) });
    const y = rb.y + Math.floor(((k + 0.5) * rb.h) / STATIONS);
    const fr = rowExtent(rm, rw, y, { x: 0, y: 0, w: rw, h: rh });
    const fm = rowExtent(best.masque, rw, y, { x: 0, y: 0, w: rw, h: rh });
    const lr = Math.max(0, fr.b - fr.a + 1) * rmpp;
    const lm = Math.max(0, fm.b - fm.a + 1) * rmpp;
    const offy = (rcy - (y + 0.5)) * rmpp;
    const posy = coord([wc[0] + up[0] * offy, wc[1] + up[1] * offy, wc[2] + up[2] * offy], axes.axV);
    if (Math.abs(lr - lm) > 0.06 * rb.w * rmpp)
      ecarts.push({ le_long_de: axes.axV, a: snap(posy, 0.01), mesure: axes.axH, reference: snap(lr, 0.01), modele: snap(lm, 0.01) });
  }
  return {
    iou: snap(best.iou, 0.001), miroir: best.miroir,
    aspect_reference: snap(rb.h / rb.w, 0.01), aspect_modele: snap(mb.h / mb.w, 0.01),
    reference_m: [snap(rb.w * rmpp, 0.01), snap(rb.h * rmpp, 0.01)],
    modele_aligne_px: [wb.w, wb.h], ecarts, _s: s,
  };
}

// ---------------------------------------------------------------- planches

const FOND = [23, 19, 20]; // #171314 ≈ (0.09, 0.075, 0.08) × 255

/** Une rangée de la planche : référence | modèle (même cadrage) | superposition (rouge : manque, cyan : en trop). */
function rangee(refImg, rb, colorData, mb, cmp, rm, rw, rh, mm, vue) {
  const pad = 8;
  const crop = {
    x: Math.max(0, rb.x - pad), y: Math.max(0, rb.y - pad),
    w: Math.min(rw, rb.x + rb.w + pad) - Math.max(0, rb.x - pad),
    h: Math.min(rh, rb.y + rb.h + pad) - Math.max(0, rb.y - pad),
  };
  const s = cmp._s, flip = cmp.miroir;
  const rc = { x: rb.x + rb.w / 2, y: rb.y + rb.h / 2 };
  const mc = { x: mb.x + mb.w / 2, y: mb.y + mb.h / 2 };
  // Référence recadrée, modèle échantillonné au cadre warped, superposition.
  const refC = document.createElement("canvas");
  refC.width = crop.w; refC.height = crop.h;
  refC.getContext("2d").drawImage(refImg, -crop.x, -crop.y);
  const modD = new Uint8ClampedArray(crop.w * crop.h * 4);
  const overD = new Uint8ClampedArray(crop.w * crop.h * 4);
  for (let y = 0; y < crop.h; y++) for (let x = 0; x < crop.w; x++) {
    const gx = x + crop.x, gy = y + crop.y;
    let dx = (gx + 0.5 - rc.x) / s;
    if (flip) dx = -dx;
    const sx = Math.min(WORK - 1, Math.max(0, Math.floor(mc.x + dx)));
    const sy = Math.min(WORK - 1, Math.max(0, Math.floor(mc.y + (gy + 0.5 - rc.y) / s)));
    const i = (y * crop.w + x) * 4, j = (sy * WORK + sx) * 4;
    modD[i] = colorData[j]; modD[i + 1] = colorData[j + 1]; modD[i + 2] = colorData[j + 2]; modD[i + 3] = 255;
    const a = rm[gy * rw + gx], b = cmp._warped[gy * rw + gx];
    const c = a === 1 && b === 1 ? [199, 199, 199] : a === 1 ? [242, 51, 64] : b === 1 ? [51, 217, 242] : FOND;
    overD[i] = c[0]; overD[i + 1] = c[1]; overD[i + 2] = c[2]; overD[i + 3] = 255;
  }
  const modC = canvasDe(modD, crop.w, crop.h);
  const overC = canvasDe(overD, crop.w, crop.h);
  const k = PANEL / crop.h;
  const pw = Math.max(1, Math.round(crop.w * k));
  const redim = (src) => {
    const c = document.createElement("canvas");
    c.width = pw; c.height = PANEL;
    const ctx = c.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(src, 0, 0, pw, PANEL);
    return c;
  };
  const row = document.createElement("canvas");
  row.width = pw * 3 + 16; row.height = PANEL + 26;
  const ctx = row.getContext("2d");
  ctx.fillStyle = "#171314";
  ctx.fillRect(0, 0, row.width, row.height);
  ctx.drawImage(redim(refC), 0, 26);
  ctx.drawImage(redim(modC), pw + 8, 26);
  ctx.drawImage(redim(overC), pw * 2 + 16, 26);
  // Bandeau : barre de recouvrement (vert si ≥ 0,85) en haut de la rangée.
  const barC = cmp.iou >= 0.85 ? "#4cd968" : cmp.iou >= 0.7 ? "#f2bf33" : "#f24d4d";
  ctx.fillStyle = barC;
  ctx.fillRect(0, 6, Math.floor(row.width * cmp.iou), 12);
  ctx.fillStyle = "#332b2e";
  ctx.fillRect(Math.floor(row.width * cmp.iou), 6, row.width - Math.floor(row.width * cmp.iou), 12);
  return row;
}

/** Rangée de mesure seule : référence | silhouette détectée (pour vérifier le détourage). */
function rangeeRef(refImg, rb, rm, rw, rh) {
  const crop = {
    x: Math.max(0, rb.x - 8), y: Math.max(0, rb.y - 8),
    w: Math.min(rw, rb.x + rb.w + 8) - Math.max(0, rb.x - 8),
    h: Math.min(rh, rb.y + rb.h + 8) - Math.max(0, rb.y - 8),
  };
  const refC = document.createElement("canvas");
  refC.width = crop.w; refC.height = crop.h;
  refC.getContext("2d").drawImage(refImg, -crop.x, -crop.y);
  const silD = new Uint8ClampedArray(crop.w * crop.h * 4);
  for (let y = 0; y < crop.h; y++) for (let x = 0; x < crop.w; x++) {
    const i = (y * crop.w + x) * 4;
    const on = rm[(y + crop.y) * rw + x + crop.x] === 1;
    silD[i] = on ? 199 : FOND[0]; silD[i + 1] = on ? 199 : FOND[1]; silD[i + 2] = on ? 199 : FOND[2]; silD[i + 3] = 255;
  }
  const silC = canvasDe(silD, crop.w, crop.h);
  const k = PANEL / crop.h;
  const pw = Math.max(1, Math.round(crop.w * k));
  const redim = (src) => {
    const c = document.createElement("canvas");
    c.width = pw; c.height = PANEL;
    const ctx = c.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(src, 0, 0, pw, PANEL);
    return c;
  };
  const row = document.createElement("canvas");
  row.width = pw * 2 + 8; row.height = PANEL + 8;
  const ctx = row.getContext("2d");
  ctx.fillStyle = "#171314";
  ctx.fillRect(0, 0, row.width, row.height);
  ctx.drawImage(redim(refC), 0, 8);
  ctx.drawImage(redim(silC), pw + 8, 8);
  return row;
}

/** Couleurs de l'objet étalées hors de sa silhouette (quelques passes de voisinage). */
function etaler(img, m, w, h) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h);
  let rempli = m.slice();
  for (let passe = 0; passe < 24; passe++) {
    const suivant = rempli.slice();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (rempli[i] === 1) continue;
      let r = 0, g = 0, b = 0, n = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < w && yy < h && rempli[yy * w + xx] === 1) {
          const j = (yy * w + xx) * 4;
          r += data.data[j]; g += data.data[j + 1]; b += data.data[j + 2]; n++;
        }
      }
      if (n > 0) {
        const j = i * 4;
        data.data[j] = r / n; data.data[j + 1] = g / n; data.data[j + 2] = b / n;
        suivant[i] = 1;
      }
    }
    rempli = suivant;
  }
  return data;
}

/**
 * Planche de projection : chaque vue recadrée sur sa silhouette (pleine résolution), empilées ; hors silhouette, la
 * couleur de l'objet est étalée (pas de fond gris qui baverait sur les arêtes). Renvoie {vue: [u0, v0, w, h]} (0..1).
 */
function atlasProjection(crops) {
  const tiles = [];
  const colonnes = {};
  for (const c of crops) {
    const [vue, img, m, rw, rh, rb, small] = c;
    const bleedData = etaler(small.canvas, m, rw, rh);
    // Étendue verticale de la silhouette, colonne par colonne (repère de l'image recadrée, v vers le bas).
    const cols = [];
    for (let ci = 0; ci < COLONNES; ci++) {
      const mx0 = Math.min(rw - 1, Math.max(0, rb.x + Math.floor(((ci + 0.5) / COLONNES) * rb.w)));
      let first = -1, last = -1;
      for (let my0 = rb.y; my0 < rb.y + rb.h; my0++)
        if (m[my0 * rw + mx0] !== 0) { if (first < 0) first = my0; last = my0; }
      if (first < 0) cols.push(-1, -1);
      else cols.push((first - rb.y) / rb.h, (last + 1 - rb.y) / rb.h);
    }
    colonnes[vue] = cols;
    const k = img.width / rw;
    const src = {
      x: Math.round(rb.x * k), y: Math.round(rb.y * k),
      w: Math.max(1, Math.round(rb.w * k)), h: Math.max(1, Math.round(rb.h * k)),
    };
    const th = Math.max(1, Math.round((ATLAS_W * src.h) / src.w));
    const tile = document.createElement("canvas");
    tile.width = ATLAS_W; tile.height = th;
    const tctx = tile.getContext("2d");
    tctx.imageSmoothingEnabled = true;
    tctx.imageSmoothingQuality = "high";
    tctx.drawImage(img, src.x, src.y, src.w, src.h, 0, 0, ATLAS_W, th);
    const td = tctx.getImageData(0, 0, ATLAS_W, th);
    for (let y = 0; y < th; y++) for (let x = 0; x < ATLAS_W; x++) {
      const mx = Math.min(rw - 1, Math.max(0, rb.x + Math.floor((x / ATLAS_W) * rb.w)));
      const my = Math.min(rh - 1, Math.max(0, rb.y + Math.floor((y / th) * rb.h)));
      if (m[my * rw + mx] === 0) {
        const j = (my * rw + mx) * 4, i = (y * ATLAS_W + x) * 4;
        td.data[i] = bleedData.data[j]; td.data[i + 1] = bleedData.data[j + 1]; td.data[i + 2] = bleedData.data[j + 2];
      }
    }
    tctx.putImageData(td, 0, 0);
    tiles.push(tile);
  }
  const total = tiles.reduce((s, t) => s + t.height + 4, 0);
  const atlas = document.createElement("canvas");
  atlas.width = ATLAS_W; atlas.height = total;
  const actx = atlas.getContext("2d");
  actx.fillStyle = "#171314";
  actx.fillRect(0, 0, ATLAS_W, total);
  const rects = {};
  let y0 = 0;
  tiles.forEach((t, i) => {
    actx.drawImage(t, 0, y0);
    rects[crops[i][0]] = [0, y0 / total, 1, t.height / total];
    y0 += t.height + 4;
  });
  return { rects, colonnes, jpg: atlas.toDataURL("image/jpeg", 0.9) };
}

// ---------------------------------------------------------------- rendu three du modèle

async function chargerModele(chemin) {
  const gltf = await new GLTFLoader().loadAsync(chemin);
  const scene = new THREE.Scene();
  scene.add(gltf.scene);
  scene.add(new THREE.HemisphereLight(0xd8e2f5, 0x5c5356, 1.1));
  const sun = new THREE.DirectionalLight(0xffffff, 1.3);
  sun.position.set(-2, 3, 2);
  const fillLight = new THREE.DirectionalLight(0xdbe4ff, 0.75);
  fillLight.position.set(2.5, -2, -2);
  scene.add(sun, fillLight);
  const box = new THREE.Box3().setFromObject(gltf.scene);
  if (box.isEmpty()) throw new Error("modèle sans maillage");
  return { scene, box };
}

/** Rend le modèle en orthographique dans la direction donnée ; renvoie les pixels RGBA (WORK × WORK). */
function renduOrtho(renderer, scene, box, axes, blanc) {
  const center = box.getCenter(new THREE.Vector3());
  const dir = new THREE.Vector3(...axes.dir);
  const up = new THREE.Vector3(...axes.up);
  const right = new THREE.Vector3().copy(dir).negate().cross(up).normalize();
  let ext = 0;
  const corner = new THREE.Vector3();
  for (let i = 0; i < 8; i++) {
    corner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(center);
    ext = Math.max(ext, Math.abs(corner.dot(right)), Math.abs(corner.dot(up)));
  }
  const size = ext * 2.2;
  const dist = box.getSize(new THREE.Vector3()).length() * 2 + 1;
  const cam = new THREE.OrthographicCamera(-size / 2, size / 2, size / 2, -size / 2, 0.01, dist * 2);
  cam.position.copy(center).addScaledVector(dir, dist);
  cam.up.copy(up);
  cam.lookAt(center);
  scene.background = new THREE.Color(blanc ? 0x000000 : 0x171314);
  renderer.render(scene, cam);
  const c = document.createElement("canvas");
  c.width = WORK; c.height = WORK;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(renderer.domElement, 0, 0, WORK, WORK);
  return ctx.getImageData(0, 0, WORK, WORK).data;
}

// ---------------------------------------------------------------- exécution

window.compare = async function compare() {
  const glbChemin = params.get("glb");
  const refs = (params.get("refs") ?? "").split(",").filter(Boolean).map((pair) => {
    const i = pair.indexOf("=");
    return { vue: pair.slice(0, i), chemin: pair.slice(i + 1) };
  });
  const longueur = Number(params.get("longueur") ?? 0);
  const fichiers = {};
  const resultats = [];
  const rows = [];
  const crops = [];
  const colonnes = {};
  let largeur = 0; // envergure mesurée de dessus (m), pour l'échelle des vues de face

  const rendu = glbChemin ? await chargerModele(glbChemin) : null;
  const renderer = rendu ? new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }) : null;
  if (renderer) {
    renderer.setPixelRatio(1);
    renderer.setSize(WORK, WORK);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
  }
  // Matériaux de remplacement pour la silhouette (blanc, non éclairé).
  const materials = new Map();
  const Blanc = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const basculerBlanc = (scene, actif) => {
    scene.traverse((o) => {
      const mesh = o;
      if (!mesh.isMesh) return;
      const liste = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      if (actif) {
        if (!materials.has(mesh)) materials.set(mesh, mesh.material);
        mesh.material = Blanc;
      } else {
        const ancien = materials.get(mesh);
        if (ancien) mesh.material = ancien;
      }
    });
  };

  const pending = [];
  for (const ref of refs) {
    const res = { vue: ref.vue };
    let img;
    try {
      img = await chargerImage(ref.chemin);
    } catch (e) {
      resultats.push({ ...res, erreur: e instanceof Error ? e.message : String(e) });
      continue;
    }
    const small = redimensionner(img);
    const { w: rw, h: rh, data } = small;
    const rm = segmenter(data, rw, rh);
    const rb = maskBounds(rm, rw, rh);
    fichiers[`${ref.vue}_masque.png`] = maskPng(rm, rw, rh);
    if (!rb) { resultats.push({ ...res, erreur: "silhouette vide dans la référence" }); continue; }
    res.reference_px = [rb.w, rb.h];
    const axes = viewAxes(ref.vue);
    // Mesures de la référence seule, en mètres : la longueur réelle donne l'échelle des vues où elle se voit
    // (côté : horizontale, dessus/dessous : verticale) ; les vues de face prennent la largeur mesurée de dessus.
    if (longueur > 0 && rb.w > 0) {
      let mpp = 0;
      if (axes.ech === "h") mpp = longueur / rb.w;
      else if (axes.ech === "v") { mpp = longueur / rb.h; largeur = rb.w * mpp; }
      if (mpp > 0) res.mesures = mesurer(rm, rw, rh, rb, mpp, axes);
      else pending.push([res, rm, rw, rh, rb, axes]);
    }
    if (rendu && renderer) {
      const box = rendu.box;
      const center = box.getCenter(new THREE.Vector3());
      const dir = new THREE.Vector3(...axes.dir);
      const up = new THREE.Vector3(...axes.up);
      const right = new THREE.Vector3().copy(dir).negate().cross(up).normalize();
      const colorData = renduOrtho(renderer, rendu.scene, box, axes, false);
      basculerBlanc(rendu.scene, true);
      const mimg = renduOrtho(renderer, rendu.scene, box, axes, true);
      basculerBlanc(rendu.scene, false);
      const mm = new Uint8Array(WORK * WORK);
      for (let i = 0; i < WORK * WORK; i++) mm[i] = mimg[i * 4] > 127 ? 1 : 0;
      const mb = maskBounds(mm, WORK, WORK);
      if (!mb || !rb) { resultats.push({ ...res, erreur: "silhouette vide (modèle ou référence)" }); continue; }
      // Pixel du modèle → mètres (caméra orthographique).
      const ext = (() => {
        let e = 0;
        const corner = new THREE.Vector3();
        for (let i = 0; i < 8; i++) {
          corner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(center);
          e = Math.max(e, Math.abs(corner.dot(right)), Math.abs(corner.dot(up)));
        }
        return e;
      })();
      const mPerPx = (ext * 2.2) / WORK;
      const mcen = { x: mb.x + mb.w / 2, y: mb.y + mb.h / 2 };
      const wc = [
        center.x + right.x * ((mcen.x - WORK / 2) * mPerPx) + up.x * ((WORK / 2 - mcen.y) * mPerPx),
        center.y + right.y * ((mcen.x - WORK / 2) * mPerPx) + up.y * ((WORK / 2 - mcen.y) * mPerPx),
        center.z + right.z * ((mcen.x - WORK / 2) * mPerPx) + up.z * ((WORK / 2 - mcen.y) * mPerPx),
      ];
      if (params.get("dbg")) (window.__dbg ??= []).push({ ext, mPerPx, rb: [rb.x, rb.y, rb.w, rb.h], mb: [mb.x, mb.y, mb.w, mb.h], right: right.toArray(), up: up.toArray(), boxMin: box.min.toArray(), boxMax: box.max.toArray(), s: rb.w >= rb.h ? rb.w / mb.w : rb.h / mb.h });
      const cmp = comparer(rm, rw, rh, rb, mm, mb, mPerPx, axes, wc, [right.x, right.y, right.z], [up.x, up.y, up.z]);
      cmp._warped = warp(mm, mb, rw, rh, rb, cmp._s, cmp.miroir);
      delete res.erreur;
      Object.assign(res, cmp);
      delete res._s; delete res._warped;
      res.modele_m = [snap(mb.w * mPerPx, 0.01), snap(mb.h * mPerPx, 0.01)];
      rows.push(rangee(small.canvas, rb, colorData, mb, { ...cmp, _warped: cmp._warped }, rm, rw, rh, mm, ref.vue));
    } else {
      rows.push(rangeeRef(small.canvas, rb, rm, rw, rh));
      crops.push([ref.vue, img, rm, rw, rh, rb, small]);
    }
    resultats.push(res);
  }
  for (const [r, rm2, rw2, rh2, rb2, axes2] of pending) {
    if (largeur > 0) r.mesures = mesurer(rm2, rw2, rh2, rb2, largeur / rb2.w, axes2);
    else r.mesures_note = "échelle inconnue : ajoute une vue de dessus pour mesurer cette vue en mètres";
  }
  if (rows.length) {
    const wMax = Math.max(...rows.map((r) => r.width));
    const hSum = rows.reduce((s, r) => s + r.height, 0);
    const sheet = document.createElement("canvas");
    sheet.width = wMax; sheet.height = hSum;
    const ctx = sheet.getContext("2d");
    ctx.fillStyle = "#171314";
    ctx.fillRect(0, 0, wMax, hSum);
    let yy = 0;
    for (const r of rows) { ctx.drawImage(r, 0, yy); yy += r.height; }
    fichiers["comparaison.png"] = sheet.toDataURL("image/png");
  }
  const resultat = { vues: resultats };
  if (crops.length) {
    const atlas = atlasProjection(crops);
    resultat.projection = atlas.rects;
    resultat.colonnes = atlas.colonnes;
    fichiers["projection.jpg"] = atlas.jpg;
  }
  renderer?.dispose();
  return { resultat, fichiers };
};