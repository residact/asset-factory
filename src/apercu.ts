// Rendu d'un .glb par three.js dans un navigateur headless (Chromium, WebGL logiciel SwiftShader) piloté par CDP :
// planche 2 × 2 (face, côté, dessus, 3/4) pour les aperçus d'atelier, et comparaison de silhouettes aux images de
// référence. Pages : factory/web/rendu/apercu.html et factory/web/rendu/comparer.html ; navigateur : le pilote CDP
// du gabarit (template/tools/web/browser.mjs), sans dépendance.
import { createServer, type Server } from "node:http";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { toolingRoot } from "./paths.ts";
import { encodeFramesToMp4, findFfmpeg } from "meta-factory/video";

const RENDU_WEB = join(import.meta.dirname, "../web/rendu");
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".png": "image/png",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".glb": "model/gltf-binary",
};

/** Dossier three (build + examples/jsm) : .tooling du jeu (lié par le workspace prepare), sinon celui de l'usine. */
function threeDir(root: string): string | null {
  for (const d of [join(root, ".tooling", "node_modules", "three"), join(toolingRoot(), ".tooling", "node_modules", "three")])
    if (existsSync(join(d, "build", "three.module.js"))) return d;
  return null;
}

interface Fichiers { [route: string]: string }

/**
 * Petit serveur statique pour les pages de rendu : les pages (factory/web/rendu/), /vendor/three/* depuis .tooling
 * et les fichiers passés (modèle, images de référence). Renvoie { url, close }.
 */
async function startRenduServer(root: string, fichiers: Fichiers): Promise<{ url: string; close: () => void }> {
  const three = threeDir(root);
  const server: Server = createServer((req, res) => {
    try {
      const path = new URL(req.url ?? "/", "http://x").pathname;
      let file: string | null = null;
      if (path.startsWith("/vendor/three/")) {
        const sub = path.slice("/vendor/three/".length);
        if (three) {
          const p = resolve(three, sub);
          file = p.startsWith(three + sep) && existsSync(p) ? p : null;
        }
      } else if (fichiers[path]) file = fichiers[path]!;
      else if (/^\/(apercu|comparer)\.html$/.test(path) || path === "/comparer.js") file = join(RENDU_WEB, path.slice(1));
      if (!file || !existsSync(file)) { res.writeHead(404, { "content-type": "text/plain" }).end(`introuvable : ${path}`); return; }
      res.writeHead(200, { "content-type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream", "cache-control": "no-store" });
      createReadStream(file).pipe(res);
    } catch {
      res.writeHead(500).end("erreur");
    }
  });
  await new Promise<void>((ok, ko) => {
    server.once("error", ko);
    server.once("listening", () => ok());
    server.listen(0, "127.0.0.1");
  });
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, close: () => { server.closeAllConnections?.(); server.close(); } };
}

/** Le pilote CDP du gabarit (template/tools/web/browser.mjs) : lancement de Chromium et onglet commandé par DevTools. */
async function cdp() {
  const mod = await import(pathToFileURL(join(toolingRoot(), "template", "tools", "web", "browser.mjs")).href);
  return mod as { withBrowser: (fn: (b: unknown) => Promise<unknown>, opts: { root: string }) => Promise<unknown> };
}

interface Onglet {
  goto(url: string, opts?: { timeoutMs?: number }): Promise<void>;
  evaluate(expression: string): Promise<unknown>;
  bind?(name: string, handler: (payload: string) => Promise<void> | void): Promise<void>;
}
interface Navigateur { newPage(o?: { width?: number; height?: number }): Promise<Onglet>; close(): Promise<void> }

/** Ouvre le navigateur headless (racine du jeu : .bin/chrome, sinon cache Playwright), exécute `fn`, ferme tout. */
async function avecPage<T>(root: string, width: number, height: number, fn: (page: Onglet) => Promise<T>): Promise<T> {
  const { withBrowser } = await cdp();
  return withBrowser(async (b) => {
    const page = await (b as Navigateur).newPage({ width, height });
    return fn(page);
  }, { root }) as Promise<T>;
}

/**
 * Rend `glb` dans `out` (PNG, planche 2 × 2 : face, côté droit, dessus, 3/4 avant) via le navigateur headless.
 * Renvoie null si c'est fait, sinon la raison de l'échec (le rendu est une aide : son absence ne bloque rien).
 */
export async function renderGlb(root: string, glb: string, out: string, size = 1024): Promise<string | null> {
  if (!existsSync(glb)) return `modèle introuvable : ${glb}`;
  const three = threeDir(root);
  if (!three) return "three absent de .tooling (lance tools/setup.sh à la racine de l'usine)";
  const srv = await startRenduServer(root, { "/modele.glb": glb });
  try {
    const res = await avecPage(root, size, size, async (page) => {
      await page.goto(`${srv.url}/apercu.html?glb=${encodeURIComponent("/modele.glb")}&size=${size}`, { timeoutMs: 60_000 });
      return (await page.evaluate("window.rendre()")) as { png: string; boite: number[] };
    });
    mkdirSync(join(out, ".."), { recursive: true });
    writeFileSync(out, Buffer.from(res.png.slice(res.png.indexOf(",") + 1), "base64"));
    if (!existsSync(out)) return "rendu three.js en échec : PNG absent";
    return null;
  } catch (e) {
    return `rendu three.js en échec : ${e instanceof Error ? e.message : String(e)}`.slice(0, 400);
  } finally {
    srv.close();
  }
}

/** Vues que comprend factory/web/rendu/comparer.js. */
export const VUES = ["face", "arriere", "cote_droit", "cote_gauche", "dessus", "dessous"] as const;
export type Vue = (typeof VUES)[number];

export interface Ecart { le_long_de: string; a: number; mesure: string; reference: number; modele: number }
export interface VueComparee {
  vue: string;
  erreur?: string;
  iou?: number;
  miroir?: boolean;
  reference_m?: number[];
  modele_m?: number[];
  aspect_reference?: number;
  aspect_modele?: number;
  ecarts?: Ecart[];
  mesures?: { taille_m: number[]; axes_image: string[]; colonnes?: number[][]; rangees?: number[][]; plan_sculta?: string; contours_sculta?: number[][][] };
  mesures_note?: string;
}
export interface Comparaison { vues: VueComparee[]; image: string | null; masques: string[]; projection?: Record<string, number[]>; colonnes?: Record<string, number[]> }

/**
 * Compare les silhouettes d'un modèle aux images de référence (une par vue), ou mesure seulement les références
 * si `glb` est null. Planche dans `outDir`/comparaison.png. Renvoie la raison de l'échec en chaîne.
 * Tout le calcul (détourage, mesures, rendus orthographiques, planche) se fait dans la page factory/web/rendu/comparer.html.
 */
export async function compareGlb(root: string, glb: string | null, refs: { vue: string; image: string }[], outDir: string, longueur?: number): Promise<Comparaison | string> {
  mkdirSync(outDir, { recursive: true });
  const three = threeDir(root);
  if (!three) return "three absent de .tooling (lance tools/setup.sh à la racine de l'usine)";
  for (const r of refs) if (!existsSync(r.image)) return `image de référence introuvable : ${r.image}`;
  if (glb && !existsSync(glb)) return `modèle introuvable : ${glb}`;
  const fichiers: Fichiers = {};
  refs.forEach((r, i) => { fichiers[`/ref${i}`] = r.image; });
  if (glb) fichiers["/modele.glb"] = glb;
  const srv = await startRenduServer(root, fichiers);
  try {
    const params = new URLSearchParams({ refs: refs.map((r, i) => `${r.vue}=/ref${i}`).join(","), out: "/resultat" });
    if (glb) params.set("glb", "/modele.glb");
    if (longueur && longueur > 0) params.set("longueur", String(longueur));
    const res = await avecPage(root, 400, 400, async (page) => {
      await page.goto(`${srv.url}/comparer.html?${params.toString()}`, { timeoutMs: 120_000 });
      return (await page.evaluate("window.compare()")) as {
        resultat: { vues: VueComparee[]; projection?: Record<string, number[]>; colonnes?: Record<string, number[]> };
        fichiers: Record<string, string>; // nom → dataURL
      };
    });
    for (const [nom, data] of Object.entries(res.fichiers)) {
      const p = join(outDir, nom.replace(/[^\w.-]/g, "_"));
      writeFileSync(p, Buffer.from(data.slice(data.indexOf(",") + 1), "base64"));
    }
    const image = join(outDir, "comparaison.png");
    return {
      vues: res.resultat.vues, projection: res.resultat.projection, colonnes: res.resultat.colonnes,
      image: existsSync(image) ? image : null,
      masques: refs.map((x) => join(outDir, `${x.vue}_masque.png`)).filter((f) => existsSync(f)),
    };
  } catch (e) {
    return `comparaison three.js en échec : ${e instanceof Error ? e.message : String(e)}`.slice(0, 400);
  } finally {
    srv.close();
  }
}

export interface MultiAngleResult {
  captures: { label: string; path: string }[];
  sheet: string | null;
  error: string | null;
}

/**
 * Rend `glb` sous 6 angles (face, arrière, côté droit, côté gauche, dessus, 3/4) + poses d'animation si demandées.
 * Retourne les chemins PNG écrits dans `outDir` pour inspection par le Valideur visuel.
 */
export async function renderMultiAngleGlb(
  root: string,
  glb: string,
  outDir: string,
  opts: { size?: number; animFrames?: boolean; clipIndex?: number } = {},
): Promise<MultiAngleResult> {
  if (!existsSync(glb)) return { captures: [], sheet: null, error: `modèle introuvable : ${glb}` };
  const three = threeDir(root);
  if (!three) return { captures: [], sheet: null, error: "three absent de .tooling" };
  mkdirSync(outDir, { recursive: true });
  const size = opts.size ?? 512;
  const srv = await startRenduServer(root, { "/modele.glb": glb });
  try {
    const q = new URLSearchParams({ glb: "/modele.glb", size: String(size) });
    if (opts.animFrames) q.set("anim", "1");
    if (opts.clipIndex !== undefined) q.set("clip", String(opts.clipIndex));
    const res = await avecPage(root, size, size, async (page) => {
      await page.goto(`${srv.url}/apercu.html?${q.toString()}`, { timeoutMs: 60_000 });
      return (await page.evaluate("window.rendreAngles()")) as {
        vues: { nom: string; png: string }[];
        sheet?: string;
        boite: number[];
      };
    });
    const captures: { label: string; path: string }[] = [];
    for (const v of res.vues ?? []) {
      const safe = v.nom.replace(/[^\w.-]+/g, "_");
      const outPath = join(outDir, `${safe}.png`);
      writeFileSync(outPath, Buffer.from(v.png.slice(v.png.indexOf(",") + 1), "base64"));
      captures.push({ label: v.nom, path: outPath });
    }
    let sheetPath: string | null = null;
    if (res.sheet) {
      sheetPath = join(outDir, "planche_6vues.png");
      writeFileSync(sheetPath, Buffer.from(res.sheet.slice(res.sheet.indexOf(",") + 1), "base64"));
    }
    return { captures, sheet: sheetPath, error: null };
  } catch (e) {
    return { captures: [], sheet: null, error: `rendu multi-angles en échec : ${e instanceof Error ? e.message : String(e)}`.slice(0, 300) };
  } finally {
    srv.close();
  }
}

/**
 * Capture un angle sphérique personnalisé (azimut, élévation, distance, temps d'animation optionnel) pour le Valideur.
 */
export async function renderCustomAngleGlb(
  root: string,
  glb: string,
  outPng: string,
  opts: { azimuth: number; elevation: number; distance?: number; animTime?: number; clipIndex?: number; size?: number },
): Promise<string | null> {
  if (!existsSync(glb)) return `modèle introuvable : ${glb}`;
  const three = threeDir(root);
  if (!three) return "three absent de .tooling";
  const size = opts.size ?? 640;
  const srv = await startRenduServer(root, { "/modele.glb": glb });
  try {
    const q = new URLSearchParams({
      glb: "/modele.glb",
      size: String(size),
      az: String(opts.azimuth),
      el: String(opts.elevation),
      dist: String(opts.distance ?? 1),
    });
    if (opts.animTime !== undefined && Number.isFinite(opts.animTime)) q.set("t", String(opts.animTime));
    if (opts.clipIndex !== undefined) q.set("clip", String(opts.clipIndex));
    const res = await avecPage(root, size, size, async (page) => {
      await page.goto(`${srv.url}/apercu.html?${q.toString()}`, { timeoutMs: 60_000 });
      return (await page.evaluate("window.rendreAngleCustom()")) as { png: string };
    });
    mkdirSync(join(outPng, ".."), { recursive: true });
    writeFileSync(outPng, Buffer.from(res.png.slice(res.png.indexOf(",") + 1), "base64"));
    return existsSync(outPng) ? null : "capture angle personnalisée absente";
  } catch (e) {
    return `capture angle en échec : ${e instanceof Error ? e.message : String(e)}`.slice(0, 300);
  } finally {
    srv.close();
  }
}

/**
 * Rend une planche multi-instants d'un clip d'animation sous un angle sphérique donné.
 */
export async function renderAnimStripGlb(
  root: string,
  glb: string,
  outPng: string,
  opts: { azimuth?: number; elevation?: number; distance?: number; clipIndex?: number; temps?: number[]; size?: number } = {},
): Promise<string | null> {
  if (!existsSync(glb)) return `modèle introuvable : ${glb}`;
  const three = threeDir(root);
  if (!three) return "three absent de .tooling";
  const size = opts.size ?? 448;
  const srv = await startRenduServer(root, { "/modele.glb": glb });
  try {
    const q = new URLSearchParams({
      glb: "/modele.glb",
      size: String(size),
      az: String(opts.azimuth ?? 145),
      el: String(opts.elevation ?? 18),
      dist: String(opts.distance ?? 1.05),
      temps: (opts.temps?.length ? opts.temps : [0, 0.25, 0.5, 0.75, 1]).join(","),
    });
    if (opts.clipIndex !== undefined) q.set("clip", String(opts.clipIndex));
    const res = await avecPage(root, size, size, async (page) => {
      await page.goto(`${srv.url}/apercu.html?${q.toString()}`, { timeoutMs: 60_000 });
      return (await page.evaluate("window.rendreAnimStrip()")) as { png: string };
    });
    mkdirSync(join(outPng, ".."), { recursive: true });
    writeFileSync(outPng, Buffer.from(res.png.slice(res.png.indexOf(",") + 1), "base64"));
    return existsSync(outPng) ? null : "planche d'animation absente";
  } catch (e) {
    return `planche d'animation en échec : ${e instanceof Error ? e.message : String(e)}`.slice(0, 300);
  } finally {
    srv.close();
  }
}

/**
 * Rend une courte vidéo `.mp4` d'un `.glb` (mode `turntable` 360° ou `animation` glTF) via three.js headless + ffmpeg.
 */
export async function renderVideoGlb(
  root: string,
  glb: string,
  outMp4: string,
  opts: {
    mode?: "animation" | "turntable";
    clipIndex?: number;
    azimuth?: number;
    elevation?: number;
    distance?: number;
    split?: boolean;
    frames?: number;
    fps?: number;
    size?: number;
  } = {},
): Promise<{ ok: boolean; frames: number; bytes: number; error: string | null }> {
  if (!existsSync(glb)) return { ok: false, frames: 0, bytes: 0, error: `modèle introuvable : ${glb}` };
  if (!findFfmpeg()) return { ok: false, frames: 0, bytes: 0, error: "ffmpeg introuvable sur le système" };
  const three = threeDir(root);
  if (!three) return { ok: false, frames: 0, bytes: 0, error: "three absent de .tooling" };

  const mode = opts.mode === "turntable" ? "turntable" : "animation";
  const frames = Math.min(60, Math.max(8, Math.round(opts.frames ?? 28)));
  const fps = Math.min(20, Math.max(4, Math.round(opts.fps ?? 10)));
  const size = Math.min(768, Math.max(256, Math.round(opts.size ?? (mode === "animation" && opts.split !== false ? 320 : 448))));
  const split = mode === "animation" && opts.split !== false;
  const pageW = split ? size * 2 : size;
  const framesDir = mkdtempSync(join(tmpdir(), "usine-glbvid-"));
  const srv = await startRenduServer(root, { "/modele.glb": glb });

  try {
    const q = new URLSearchParams({
      glb: "/modele.glb",
      mode,
      size: String(size),
      frames: String(frames),
      az: String(opts.azimuth ?? (mode === "turntable" ? 0 : -35)),
      el: String(opts.elevation ?? 18),
      dist: String(opts.distance ?? 1.05),
      split: split ? "1" : "0",
    });
    if (opts.clipIndex !== undefined) q.set("clip", String(opts.clipIndex));

    let count = 0;
    await avecPage(root, pageW, size, async (page) => {
      if (!page.bind) throw new Error("browser.bind indisponible");
      await page.bind("usineVideoFrame", (dataUrl) => {
        const comma = dataUrl.indexOf(",");
        if (comma < 0) return;
        count++;
        writeFileSync(join(framesDir, `frame_${String(count).padStart(4, "0")}.jpg`), Buffer.from(dataUrl.slice(comma + 1), "base64"));
      });
      await page.goto(`${srv.url}/apercu.html?${q.toString()}`, { timeoutMs: 60_000 });
      await page.evaluate("window.rendreVideoFrames()");
    });

    if (count < 2) return { ok: false, frames: count, bytes: 0, error: "trop peu de frames rendues" };
    const enc = await encodeFramesToMp4(framesDir, outMp4, { fps });
    if (!enc.ok) return { ok: false, frames: count, bytes: 0, error: enc.error ?? "échec encodage vidéo" };
    return { ok: true, frames: count, bytes: enc.bytes, error: null };
  } catch (e) {
    return { ok: false, frames: 0, bytes: 0, error: `rendu vidéo en échec : ${e instanceof Error ? e.message : String(e)}`.slice(0, 300) };
  } finally {
    srv.close();
    rmSync(framesDir, { recursive: true, force: true });
  }
}