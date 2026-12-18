// Bibliothèque locale de l'usine d'assets :
// 1) Exemples Three.js r187 (embarqués, modules locales jsm/animation/, ou importés localement depuis threejs.org / mrdoob/three.js)
// 2) Modèles acceptés dans assets_utilisateur/bibliotheque/ (index.json + dossier complet .glb / aperçu / pièces / textures).
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { glbStats } from "./gltf.ts";
import { toolingRoot } from "./paths.ts";

export interface ThreeExampleSummary {
  id: string;
  title: string;
  category: string;
  summary: string;
  tags: string[];
  source: "builtin" | "three-jsm" | "imported";
  url: string;
  file?: string;
}

export interface ThreeExampleDetail extends ThreeExampleSummary {
  code: string;
}

export interface LibraryModelEntry {
  id: string;
  titre: string;
  kind: string;
  atelierId: string;
  fichier: string;
  apercu: string | null;
  assemblage: string | null;
  pieces: string[];
  animations: { nom: string; mode: string; duree: number }[];
  points: { id: string; role?: string }[];
  triangles: number;
  bytes: number;
  note: string | null;
  acceptedAt: number;
}

const BUILTIN_DIR = join(import.meta.dirname, "../bibliotheque/three-examples");
const JSM_ANIM_DIR_CANDIDATES = (root: string) => [
  join(root, ".tooling", "node_modules", "three", "examples", "jsm", "animation"),
  join(toolingRoot(), ".tooling", "node_modules", "three", "examples", "jsm", "animation"),
];

const importedDir = (projectRoot: string) => join(projectRoot, ".usine", "bibliotheque", "three-examples");
const modelLibraryRoot = (projectRoot: string) => join(projectRoot, "assets_utilisateur", "bibliotheque");

function readJsonSafe<T>(file: string, fallback: T): T {
  if (!existsSync(file)) return fallback;
  try { return JSON.parse(readFileSync(file, "utf8")) as T; } catch { return fallback; }
}

function builtinCatalog(): ThreeExampleSummary[] {
  const raw = readJsonSafe<(Omit<ThreeExampleSummary, "source"> & { file: string })[]>(join(BUILTIN_DIR, "catalog.json"), []);
  return raw.map((x) => ({
    id: x.id,
    title: x.title,
    category: x.category || "animation",
    summary: x.summary || "",
    tags: Array.isArray(x.tags) ? x.tags : [],
    source: "builtin" as const,
    url: x.url || `https://threejs.org/examples/#${x.id}`,
    file: x.file,
  }));
}

function jsmAnimationCatalog(projectRoot: string): ThreeExampleSummary[] {
  const dir = JSM_ANIM_DIR_CANDIDATES(projectRoot).find((d) => existsSync(d));
  if (!dir) return [];
  const out: ThreeExampleSummary[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".js")) continue;
    const base = name.replace(/\.js$/, "");
    out.push({
      id: `jsm_${base}`,
      title: `Module local Three.js : examples/jsm/animation/${name}`,
      category: "animation",
      summary: `Module officiel Three.js embarqué localement (${name}) — lisible et réutilisable dans le projet.`,
      tags: ["jsm", "three", "local", base.toLowerCase()],
      source: "three-jsm",
      url: "https://threejs.org/docs/#manual/en/introduction/Animation-system",
      file: join(dir, name),
    });
  }
  return out;
}

function importedCatalog(projectRoot: string): ThreeExampleSummary[] {
  const dir = importedDir(projectRoot);
  const raw = readJsonSafe<ThreeExampleSummary[]>(join(dir, "imported.json"), []);
  return raw.map((x) => ({ ...x, source: "imported" as const }));
}

export function listThreeExamples(projectRoot: string, opts?: { query?: string; category?: string }): ThreeExampleSummary[] {
  const byId = new Map<string, ThreeExampleSummary>();
  for (const item of builtinCatalog()) byId.set(item.id, item);
  for (const item of jsmAnimationCatalog(projectRoot)) if (!byId.has(item.id)) byId.set(item.id, item);
  for (const item of importedCatalog(projectRoot)) byId.set(item.id, item);

  let list = [...byId.values()];
  if (opts?.category?.trim()) {
    const cat = opts.category.trim().toLowerCase();
    list = list.filter((x) => x.category.toLowerCase() === cat);
  }
  if (opts?.query?.trim()) {
    const q = opts.query.trim().toLowerCase();
    list = list.filter((x) =>
      x.id.toLowerCase().includes(q) ||
      x.title.toLowerCase().includes(q) ||
      x.summary.toLowerCase().includes(q) ||
      x.tags.some((t) => t.toLowerCase().includes(q)),
    );
  }
  return list;
}

export function readThreeExample(projectRoot: string, id: string): ThreeExampleDetail {
  const clean = id.trim();
  if (!clean) throw new Error("Identifiant d'exemple requis.");
  const entry = listThreeExamples(projectRoot).find((x) => x.id === clean);
  if (!entry) throw new Error(`Exemple Three.js introuvable localement : ${clean}`);

  let codePath: string;
  if (entry.source === "builtin") {
    codePath = join(BUILTIN_DIR, entry.file ?? `${clean}.js`);
  } else if (entry.source === "three-jsm") {
    codePath = entry.file ?? "";
  } else {
    codePath = join(importedDir(projectRoot), entry.file ?? `${clean}.html`);
  }
  if (!codePath || !existsSync(codePath)) {
    throw new Error(`Fichier source introuvable pour l'exemple ${clean}.`);
  }
  return {
    ...entry,
    code: readFileSync(codePath, "utf8"),
  };
}

export async function importThreeExample(projectRoot: string, rawId: string): Promise<ThreeExampleDetail> {
  const clean = rawId.trim().replace(/^#/, "");
  if (!/^[a-z0-9_]{3,80}$/i.test(clean)) {
    throw new Error("Identifiant invalide (ex. webgl_animation_keyframes, misc_animation_groups).");
  }
  const url = `https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/${clean}.html`;
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) {
    throw new Error(`Exemple introuvable sur threejs.org / GitHub (${clean} : HTTP ${res.status}).`);
  }
  const code = await res.text();
  if (!code.trim()) throw new Error(`Exemple vide : ${clean}`);

  const dir = importedDir(projectRoot);
  mkdirSync(dir, { recursive: true });
  const file = `${clean}.html`;
  writeFileSync(join(dir, file), code);

  const titleMatch = /<title>([^<]+)<\/title>/i.exec(code)?.[1]?.replace(/^three\.js\s+examples?\s*[-–—]?\s*/i, "").trim();
  const cat = clean.includes("material") || clean.includes("texture") ? "texture" : clean.includes("anim") || clean.includes("skinning") ? "animation" : "autre";
  const summary: ThreeExampleSummary = {
    id: clean,
    title: titleMatch || clean,
    category: cat,
    summary: `Importé localement depuis threejs.org/examples (#${clean}).`,
    tags: clean.split("_").filter(Boolean),
    source: "imported",
    url: `https://threejs.org/examples/#${clean}`,
    file,
  };
  const existing = importedCatalog(projectRoot).filter((x) => x.id !== clean);
  existing.unshift(summary);
  writeFileSync(join(dir, "imported.json"), JSON.stringify(existing, null, 2) + "\n");
  return { ...summary, code };
}

export function listModelLibrary(projectRoot: string, query?: string): LibraryModelEntry[] {
  const indexFile = join(modelLibraryRoot(projectRoot), "index.json");
  let list = readJsonSafe<LibraryModelEntry[]>(indexFile, []);
  if (query?.trim()) {
    const q = query.trim().toLowerCase();
    list = list.filter((m) =>
      m.titre.toLowerCase().includes(q) ||
      m.kind.toLowerCase().includes(q) ||
      m.atelierId.toLowerCase().includes(q) ||
      m.pieces.some((p) => p.toLowerCase().includes(q)),
    );
  }
  return [...list].sort((a, b) => b.acceptedAt - a.acceptedAt);
}

export function addModelToLibrary(
  projectRoot: string,
  input: {
    id?: string;
    titre: string;
    kind: string;
    atelierId: string;
    glbAbs: string;
    apercuAbs?: string | null;
    assemblageJsonAbs?: string | null;
    piecesDirAbs?: string | null;
    texturesDirAbs?: string | null;
    pieces?: string[];
    animations?: { nom: string; mode: string; duree: number }[];
    points?: { id: string; role?: string }[];
    note?: string | null;
  },
): { entry: LibraryModelEntry; paths: string[] } {
  const libRoot = modelLibraryRoot(projectRoot);
  mkdirSync(libRoot, { recursive: true });
  const slugBase = input.titre
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "modele";
  const entryId = input.id || `${input.atelierId.toLowerCase()}-${slugBase}`;
  const destDir = join(libRoot, entryId);
  mkdirSync(destDir, { recursive: true });

  const paths: string[] = [];
  const glbName = `${slugBase}.glb`;
  const glbDest = join(destDir, glbName);
  copyFileSync(input.glbAbs, glbDest);
  paths.push(relative(projectRoot, glbDest));

  let apercuRel: string | null = null;
  if (input.apercuAbs && existsSync(input.apercuAbs)) {
    const ext = basename(input.apercuAbs).split(".").pop() || "png";
    const apercuDest = join(destDir, `apercu.${ext}`);
    copyFileSync(input.apercuAbs, apercuDest);
    apercuRel = relative(projectRoot, apercuDest);
    paths.push(apercuRel);
  }

  let asmRel: string | null = null;
  if (input.assemblageJsonAbs && existsSync(input.assemblageJsonAbs)) {
    const asmDest = join(destDir, "assemblage.json");
    copyFileSync(input.assemblageJsonAbs, asmDest);
    asmRel = relative(projectRoot, asmDest);
    paths.push(asmRel);
  }

  for (const [dirAbs, sub] of [[input.piecesDirAbs, "pieces"], [input.texturesDirAbs, "textures"]] as const) {
    if (!dirAbs || !existsSync(dirAbs)) continue;
    const files = readdirSync(dirAbs);
    if (!files.length) continue;
    mkdirSync(join(destDir, sub), { recursive: true });
    for (const f of files) {
      const destFile = join(destDir, sub, f);
      copyFileSync(join(dirAbs, f), destFile);
      paths.push(relative(projectRoot, destFile));
    }
  }

  let triangles = 0;
  let bytes = 0;
  try {
    const st = glbStats(readFileSync(glbDest));
    triangles = st.triangles;
    bytes = st.bytes;
  } catch { /* ignore */ }

  const entry: LibraryModelEntry = {
    id: entryId,
    titre: input.titre,
    kind: input.kind || "modele",
    atelierId: input.atelierId,
    fichier: relative(projectRoot, glbDest),
    apercu: apercuRel,
    assemblage: asmRel,
    pieces: [...(input.pieces ?? [])],
    animations: [...(input.animations ?? [])],
    points: [...(input.points ?? [])],
    triangles,
    bytes,
    note: input.note ?? null,
    acceptedAt: Date.now(),
  };

  const metaDest = join(destDir, "meta.json");
  writeFileSync(metaDest, JSON.stringify(entry, null, 2) + "\n");
  paths.push(relative(projectRoot, metaDest));

  const indexFile = join(libRoot, "index.json");
  const cur = readJsonSafe<LibraryModelEntry[]>(indexFile, []).filter((x) => x.id !== entry.id);
  cur.unshift(entry);
  writeFileSync(indexFile, JSON.stringify(cur, null, 2) + "\n");
  paths.push(relative(projectRoot, indexFile));

  return { entry, paths };
}

// ---------------------------------------------------------------------------
// Bibliothèque de textures PBR (intégrées raccordables + bibliothèque utilisateur persistante)
// ---------------------------------------------------------------------------

export type TextureCategory = "metal" | "panneaux" | "surface" | "nature" | "tissu" | "autre";

export const TEXTURE_CATEGORIES: { id: TextureCategory; label: string }[] = [
  { id: "metal", label: "Métal" },
  { id: "panneaux", label: "Panneaux" },
  { id: "surface", label: "Surface" },
  { id: "nature", label: "Nature" },
  { id: "tissu", label: "Tissu" },
  { id: "autre", label: "Autre" },
];

export type LibraryTextureEntry = {
  id: string;
  nom: string;
  categorie: TextureCategory;
  tags: string[];
  fichier: string;
  source: "utilisateur" | "builtin" | "atelier" | "jeu";
  metal?: number;
  rugosite?: number;
  largeur?: number;
  hauteur?: number;
  createdAt: number;
};

const builtinTextureDir = (projectRoot: string) => join(projectRoot, ".usine", "bibliotheque", "textures", "builtin");
export const textureLibraryRoot = (projectRoot: string) => join(projectRoot, "assets_utilisateur", "bibliotheque", "textures");

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, "ascii");
  Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** Encode un buffer RGB (w * h * 3) en PNG RGBA/RGB 8 bits valide sans dépendance externe. */
export function encodePngRgb(w: number, h: number, rgb: Uint8Array): Buffer {
  const raw = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y++) {
    const row = y * (1 + w * 3);
    raw[row] = 0; // filter None
    Buffer.from(rgb.buffer, rgb.byteOffset + y * w * 3, w * 3).copy(raw, row + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const idat = deflateSync(raw, { level: 6 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Lit la largeur/hauteur d'un PNG ou JPEG depuis ses en-têtes (meilleur effort). */
export function readImageDims(buf: Buffer): { largeur?: number; hauteur?: number } {
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { largeur: buf.readUInt32BE(16), hauteur: buf.readUInt32BE(20) };
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) break;
      const m = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (len < 2) break;
      if ((m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)) {
        return { hauteur: buf.readUInt16BE(i + 5), largeur: buf.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  return {};
}

const clamp255 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
const mixRgb = (a: [number, number, number], b: [number, number, number], t: number): [number, number, number] => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const tileHash = (ix: number, iy: number, period: number, seed: number) => {
  const px = ((ix % period) + period) % period;
  const py = ((iy % period) + period) % period;
  let h = (px * 374761393 + py * 668265263 + seed * 1442695041) | 0;
  h = ((h ^ (h >> 13)) * 1274126177) | 0;
  return ((h ^ (h >> 16)) >>> 0) / 4294967295;
};
function tileValueNoise(u: number, v: number, period: number, seed: number): number {
  const x = u * period, y = v * period;
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = tileHash(x0, y0, period, seed), b = tileHash(x0 + 1, y0, period, seed);
  const c = tileHash(x0, y0 + 1, period, seed), d = tileHash(x0 + 1, y0 + 1, period, seed);
  return (a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + d * sx) * sy;
}
function tileFbm(u: number, v: number, basePeriod: number, octaves: number, seed: number): number {
  let sum = 0, amp = 0.5, norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += tileValueNoise(u, v, basePeriod << o, seed + o * 31) * amp;
    norm += amp;
    amp *= 0.5;
  }
  return sum / norm;
}

type BuiltinTexDef = {
  id: string;
  nom: string;
  categorie: TextureCategory;
  tags: string[];
  metal: number;
  rugosite: number;
  pixel: (u: number, v: number, px: number, py: number) => [number, number, number];
};

const BUILTIN_TEXTURES: BuiltinTexDef[] = [
  {
    id: "metal_brosse",
    nom: "Métal brossé",
    categorie: "metal",
    tags: ["metal", "brosse", "acier", "brillant", "coque"],
    metal: 0.85,
    rugosite: 0.30,
    pixel: (u, v) => {
      const streaks = tileFbm(u * 0.25 + v * 0.02, v, 16, 3, 11);
      const fine = Math.sin(v * Math.PI * 64) * 0.03 + (tileHash(Math.floor(u * 64), Math.floor(v * 256), 256, 17) - 0.5) * 0.06;
      const g = 148 + (streaks - 0.5) * 44 + fine * 90;
      return [g - 4, g, g + 8];
    },
  },
  {
    id: "acier_rive",
    nom: "Acier riveté",
    categorie: "metal",
    tags: ["acier", "rivets", "toles", "industriel", "metal"],
    metal: 0.78,
    rugosite: 0.42,
    pixel: (u, v) => {
      const gu = (u * 2) % 1, gv = (v * 2) % 1;
      const seam = gu < 0.025 || gu > 0.975 || gv < 0.025 || gv > 0.975;
      const rx = ((u * 8) % 1) - 0.5, ry = ((v * 8) % 1) - 0.5;
      const nearEdge = gu < 0.14 || gu > 0.86 || gv < 0.14 || gv > 0.86;
      const rivet = nearEdge && (rx * rx + ry * ry) < 0.065;
      const grain = tileFbm(u, v, 8, 3, 23);
      let base = 112 + grain * 36;
      if (seam) base *= 0.55;
      else if (rivet) base += 28 - Math.sqrt(rx * rx + ry * ry) * 110;
      return [base - 3, base, base + 6];
    },
  },
  {
    id: "cuivre_patine",
    nom: "Bronze / cuivre satiné",
    categorie: "metal",
    tags: ["cuivre", "bronze", "laiton", "chaud", "metal"],
    metal: 0.82,
    rugosite: 0.36,
    pixel: (u, v) => {
      const brush = tileFbm(u * 0.5, v, 12, 3, 31);
      const patina = Math.max(0, tileFbm(u, v, 4, 3, 41) - 0.62) * 2.2;
      const base: [number, number, number] = [178 + (brush - 0.5) * 34, 118 + (brush - 0.5) * 26, 72 + (brush - 0.5) * 18];
      return mixRgb(base, [86, 138, 122], Math.min(0.65, patina));
    },
  },
  {
    id: "panneaux_coque",
    nom: "Panneaux techniques",
    categorie: "panneaux",
    tags: ["panneaux", "coque", "plaques", "scifi", "blindage"],
    metal: 0.65,
    rugosite: 0.38,
    pixel: (u, v) => {
      const cellX = Math.floor(u * 4) % 4, cellY = Math.floor(v * 4) % 4;
      const fu = (u * 4) % 1, fv = (v * 4) % 1;
      const tone = (tileHash(cellX, cellY, 4, 53) - 0.5) * 26;
      const bevel = Math.min(fu, 1 - fu, fv, 1 - fv);
      const seam = bevel < 0.028 ? -42 : bevel < 0.055 ? 14 : 0;
      const detail = tileFbm(u, v, 8, 3, 59) * 18;
      const b = 136 + tone + seam + detail;
      return [b - 5, b, b + 9];
    },
  },
  {
    id: "grille_hexa",
    nom: "Grille hexagonale",
    categorie: "panneaux",
    tags: ["hexagone", "grille", "nid-abeille", "tech", "ventil"],
    metal: 0.72,
    rugosite: 0.32,
    pixel: (u, v) => {
      const cols = 6, rows = 6;
      const x = u * cols, y = v * rows;
      const row = Math.floor(y), col = Math.floor(x - (row % 2) * 0.5);
      let best = 99;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const rr = row + dr, cc = col + dc;
          const cx = cc + ((((rr % 2) + 2) % 2) * 0.5) + 0.5;
          const cy = rr + 0.5;
          const dx = Math.abs(x - cx), dy = Math.abs(y - cy);
          const hex = Math.max(dx * 0.866 + dy * 0.5, dy);
          if (hex < best) best = hex;
        }
      }
      const edge = best > 0.41 ? 1 : 0;
      const sheen = tileFbm(u, v, 8, 2, 67) * 18;
      return edge ? [144 + sheen, 152 + sheen, 164 + sheen] : [48 + sheen * 0.5, 54 + sheen * 0.5, 62 + sheen * 0.5];
    },
  },
  {
    id: "fibre_carbone",
    nom: "Fibre de carbone",
    categorie: "panneaux",
    tags: ["carbone", "tissage", "composite", "noir", "sport"],
    metal: 0.25,
    rugosite: 0.28,
    pixel: (u, v) => {
      const n = 16;
      const gx = (u * n) % 1, gy = (v * n) % 1;
      const cell = (Math.floor(u * n) + Math.floor(v * n)) % 2;
      const wave = cell === 0 ? Math.sin(gx * Math.PI) : Math.sin(gy * Math.PI);
      const diag = ((Math.floor(u * n) + Math.floor(v * n)) % 4) < 2 ? 10 : -6;
      const v0 = 34 + wave * 34 + diag;
      return [v0, v0 + 2, v0 + 5];
    },
  },
  {
    id: "rayures_securite",
    nom: "Bandes techniques",
    categorie: "surface",
    tags: ["bandes", "rayures", "securite", "marquage", "chantier"],
    metal: 0.15,
    rugosite: 0.48,
    pixel: (u, v) => {
      const t = ((u + v) * 4) % 1;
      const wear = (tileFbm(u, v, 12, 3, 73) - 0.5) * 32;
      const yellow = t < 0.5;
      return yellow ? [216 + wear, 166 + wear, 36 + wear * 0.5] : [44 + wear * 0.6, 46 + wear * 0.6, 50 + wear * 0.6];
    },
  },
  {
    id: "beton_grain",
    nom: "Béton minéral",
    categorie: "surface",
    tags: ["beton", "mineral", "mur", "mat", "sol"],
    metal: 0.0,
    rugosite: 0.88,
    pixel: (u, v) => {
      const n1 = tileFbm(u, v, 6, 4, 83);
      const n2 = tileFbm(u, v, 24, 2, 89);
      const pits = n2 < 0.32 ? -22 : 0;
      const g = 112 + (n1 - 0.5) * 52 + (n2 - 0.5) * 28 + pits;
      return [g + 2, g + 1, g - 3];
    },
  },
  {
    id: "rouille_metal",
    nom: "Métal vieilli / rouille",
    categorie: "surface",
    tags: ["rouille", "use", "vieilli", "metal", "patine"],
    metal: 0.45,
    rugosite: 0.76,
    pixel: (u, v) => {
      const mask = tileFbm(u, v, 5, 4, 97);
      const grain = tileFbm(u, v, 16, 3, 101);
      const rustT = Math.min(1, Math.max(0, (mask - 0.38) * 2.4));
      const steel: [number, number, number] = [96 + grain * 30, 102 + grain * 30, 110 + grain * 32];
      const rust: [number, number, number] = [142 + grain * 44, 66 + grain * 26, 34 + grain * 14];
      return mixRgb(steel, rust, rustT);
    },
  },
  {
    id: "roche_strates",
    nom: "Roche / pierre",
    categorie: "nature",
    tags: ["roche", "pierre", "falaise", "asteroide", "nature"],
    metal: 0.0,
    rugosite: 0.90,
    pixel: (u, v) => {
      const warp = tileFbm(u, v, 4, 3, 107) * 0.18;
      const strata = Math.sin((v + warp) * Math.PI * 10) * 0.5 + 0.5;
      const detail = tileFbm(u, v, 12, 4, 113);
      const g = 74 + strata * 34 + detail * 42;
      return [g + 6, g + 2, g - 6];
    },
  },
  {
    id: "bois_veines",
    nom: "Bois veiné",
    categorie: "nature",
    tags: ["bois", "planches", "veines", "nature", "menuiserie"],
    metal: 0.0,
    rugosite: 0.72,
    pixel: (u, v) => {
      const plank = Math.floor(v * 4) % 4;
      const pv = (v * 4) % 1;
      const seam = pv < 0.03 ? -45 : 0;
      const w = tileFbm(u + plank * 0.37, v * 0.5, 6, 3, 127);
      const ring = Math.sin((u * 3 + w * 2.5) * Math.PI * 8) * 0.5 + 0.5;
      const shade = (tileHash(0, plank, 4, 131) - 0.5) * 20;
      return [128 + ring * 44 + shade + seam, 86 + ring * 30 + shade * 0.7 + seam, 52 + ring * 18 + shade * 0.4 + seam];
    },
  },
  {
    id: "tissu_trame",
    nom: "Tissu tramé",
    categorie: "tissu",
    tags: ["tissu", "toile", "trame", "textile", "fibre"],
    metal: 0.0,
    rugosite: 0.85,
    pixel: (u, v) => {
      const wx = Math.sin(u * Math.PI * 48) * 0.5 + 0.5;
      const wy = Math.sin(v * Math.PI * 48) * 0.5 + 0.5;
      const check = ((Math.floor(u * 24) + Math.floor(v * 24)) % 2) === 0 ? wx : wy;
      const n = tileFbm(u, v, 8, 2, 139) * 16;
      const v0 = 132 + check * 44 + n;
      return [v0 - 4, v0 - 2, v0 + 6];
    },
  },
];

const BUILTIN_SIZE = 256;

/** Garantit la présence des textures PBR raccordables intégrées dans `.usine/bibliotheque/textures/builtin/`. */
export function ensureBuiltinTextures(projectRoot: string): LibraryTextureEntry[] {
  const dir = builtinTextureDir(projectRoot);
  mkdirSync(dir, { recursive: true });
  const out: LibraryTextureEntry[] = [];
  for (let i = 0; i < BUILTIN_TEXTURES.length; i++) {
    const def = BUILTIN_TEXTURES[i];
    const abs = join(dir, `${def.id}.png`);
    if (!existsSync(abs)) {
      const rgb = new Uint8Array(BUILTIN_SIZE * BUILTIN_SIZE * 3);
      let k = 0;
      for (let py = 0; py < BUILTIN_SIZE; py++) {
        const v = py / BUILTIN_SIZE;
        for (let px = 0; px < BUILTIN_SIZE; px++) {
          const [r, g, b] = def.pixel(px / BUILTIN_SIZE, v, px, py);
          rgb[k++] = clamp255(r);
          rgb[k++] = clamp255(g);
          rgb[k++] = clamp255(b);
        }
      }
      writeFileSync(abs, encodePngRgb(BUILTIN_SIZE, BUILTIN_SIZE, rgb));
    }
    out.push({
      id: `builtin:${def.id}`,
      nom: def.nom,
      categorie: def.categorie,
      tags: def.tags,
      fichier: relative(projectRoot, abs).replace(/\\/g, "/"),
      source: "builtin",
      metal: def.metal,
      rugosite: def.rugosite,
      largeur: BUILTIN_SIZE,
      hauteur: BUILTIN_SIZE,
      createdAt: i + 1,
    });
  }
  return out;
}

function normalizeTexCat(raw?: string): TextureCategory {
  const v = (raw ?? "").trim().toLowerCase();
  if (TEXTURE_CATEGORIES.some((c) => c.id === v)) return v as TextureCategory;
  return "autre";
}

function slugifyName(s: string, fallback = "texture"): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || fallback;
}

/** Liste toute la bibliothèque de textures (utilisateur + intégrées + atelier/jeu fournies). */
export function listTextureLibrary(
  projectRoot: string,
  opts?: {
    query?: string;
    category?: string;
    source?: string;
    extra?: { fichier: string; nom?: string; source: "atelier" | "jeu"; createdAt?: number }[];
  },
): LibraryTextureEntry[] {
  const builtins = ensureBuiltinTextures(projectRoot);
  const libDir = textureLibraryRoot(projectRoot);
  const indexFile = join(libDir, "index.json");
  const userEntries = readJsonSafe<LibraryTextureEntry[]>(indexFile, [])
    .filter((t) => t && t.fichier && existsSync(join(projectRoot, t.fichier)))
    .map((t) => ({ ...t, source: "utilisateur" as const, categorie: normalizeTexCat(t.categorie) }))
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));

  const seenPath = new Set<string>();
  const out: LibraryTextureEntry[] = [];
  const push = (entry: LibraryTextureEntry) => {
    const key = entry.fichier.replace(/\\/g, "/");
    if (seenPath.has(key)) return;
    seenPath.add(key);
    out.push({ ...entry, fichier: key });
  };

  for (const e of userEntries) push(e);
  for (const e of builtins) push(e);
  for (const ex of opts?.extra ?? []) {
    const rel = ex.fichier.replace(/\\/g, "/");
    if (!/\.(png|jpe?g|webp)$/i.test(rel)) continue;
    if (rel.startsWith("assets_utilisateur/bibliotheque/textures/")) continue;
    if (!existsSync(join(projectRoot, rel))) continue;
    const base = basename(rel).replace(/^[0-9a-f]{8}-/, "").replace(/\.[^.]+$/, "");
    push({
      id: `${ex.source}:${rel}`,
      nom: ex.nom?.trim() || base,
      categorie: "autre",
      tags: [ex.source, ...base.split(/[-_]+/).filter(Boolean)],
      fichier: rel,
      source: ex.source,
      createdAt: ex.createdAt ?? 0,
    });
  }

  let res = out;
  if (opts?.source?.trim()) {
    const s = opts.source.trim().toLowerCase();
    res = res.filter((t) => t.source.toLowerCase() === s);
  }
  if (opts?.category?.trim()) {
    const c = opts.category.trim().toLowerCase();
    res = res.filter((t) => t.categorie.toLowerCase() === c);
  }
  if (opts?.query?.trim()) {
    const q = opts.query.trim().toLowerCase();
    res = res.filter((t) =>
      t.nom.toLowerCase().includes(q) ||
      t.id.toLowerCase().includes(q) ||
      t.categorie.toLowerCase().includes(q) ||
      t.fichier.toLowerCase().includes(q) ||
      t.tags.some((tag) => tag.toLowerCase().includes(q)),
    );
  }
  return res;
}

/** Ajoute ou importe une texture PNG/JPEG dans `assets_utilisateur/bibliotheque/textures/`. */
export function addTextureToLibrary(
  projectRoot: string,
  input: {
    nom: string;
    categorie?: string;
    tags?: string[];
    metal?: number;
    rugosite?: number;
    buffer?: Buffer;
    ext?: "png" | "jpg";
    sourcePath?: string;
  },
): { entry: LibraryTextureEntry; paths: string[] } {
  const libDir = textureLibraryRoot(projectRoot);
  mkdirSync(libDir, { recursive: true });

  let buf: Buffer;
  let ext: "png" | "jpg" = input.ext === "jpg" ? "jpg" : "png";
  if (input.buffer && Buffer.isBuffer(input.buffer)) {
    if (!input.buffer.length) throw new Error("Fichier texture vide.");
    buf = input.buffer;
  } else if (input.sourcePath?.trim()) {
    const rootAbs = resolve(projectRoot);
    const abs = resolve(projectRoot, input.sourcePath.trim());
    if (!abs.startsWith(rootAbs + "/") || !existsSync(abs)) {
      throw new Error(`Texture source introuvable dans le dépôt : ${input.sourcePath}`);
    }
    const rawExt = extname(abs).toLowerCase();
    if (rawExt !== ".png" && rawExt !== ".jpg" && rawExt !== ".jpeg") {
      throw new Error("Format accepté : PNG ou JPEG.");
    }
    ext = rawExt === ".png" ? "png" : "jpg";
    buf = readFileSync(abs);
  } else {
    throw new Error("buffer ou sourcePath requis.");
  }

  const nom = (input.nom || "").trim() || (input.sourcePath ? basename(input.sourcePath).replace(/\.[^.]+$/, "") : "Texture");
  const slug = slugifyName(nom, "texture");
  const id = `tex-${slug}-${Date.now().toString(36).slice(-5)}`;
  const fileName = `${id}.${ext}`;
  const destAbs = join(libDir, fileName);
  writeFileSync(destAbs, buf);

  const dims = readImageDims(buf);
  const clamp01 = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, Math.round(v * 100) / 100)) : undefined);
  const entry: LibraryTextureEntry = {
    id,
    nom,
    categorie: normalizeTexCat(input.categorie),
    tags: Array.isArray(input.tags) ? [...new Set(input.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean))] : [],
    fichier: relative(projectRoot, destAbs).replace(/\\/g, "/"),
    source: "utilisateur",
    ...(clamp01(input.metal) !== undefined ? { metal: clamp01(input.metal) } : {}),
    ...(clamp01(input.rugosite) !== undefined ? { rugosite: clamp01(input.rugosite) } : {}),
    ...dims,
    createdAt: Date.now(),
  };

  const indexFile = join(libDir, "index.json");
  const cur = readJsonSafe<LibraryTextureEntry[]>(indexFile, []).filter((x) => x.id !== entry.id);
  cur.unshift(entry);
  writeFileSync(indexFile, JSON.stringify(cur, null, 2) + "\n");
  return { entry, paths: [entry.fichier, relative(projectRoot, indexFile).replace(/\\/g, "/")] };
}

/** Supprime une texture utilisateur de `assets_utilisateur/bibliotheque/textures/`. */
export function deleteTextureFromLibrary(projectRoot: string, texId: string): { deleted: LibraryTextureEntry } {
  const clean = texId.trim();
  if (!clean || clean.startsWith("builtin:")) {
    throw new Error("Impossible de supprimer une texture intégrée.");
  }
  const libDir = textureLibraryRoot(projectRoot);
  const indexFile = join(libDir, "index.json");
  const cur = readJsonSafe<LibraryTextureEntry[]>(indexFile, []);
  const target = cur.find((t) => t.id === clean);
  if (!target) throw new Error(`Texture introuvable dans la bibliothèque utilisateur : ${clean}`);
  const next = cur.filter((t) => t.id !== clean);
  writeFileSync(indexFile, JSON.stringify(next, null, 2) + "\n");
  const abs = resolve(projectRoot, target.fichier);
  if (abs.startsWith(resolve(libDir) + "/") && existsSync(abs)) {
    try { unlinkSync(abs); } catch { /* ignore */ }
  }
  return { deleted: target };
}
