// Tests de la bibliothèque de textures PBR : génération intégrée, filtrage, ajout/copie persistants, suppression et déduplication.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  addTextureToLibrary,
  deleteTextureFromLibrary,
  encodePngRgb,
  listTextureLibrary,
  readImageDims,
  TEXTURE_CATEGORIES,
  textureLibraryRoot,
} from "../src/library.ts";

test("bibliothèque de textures : génère 12 textures intégrées raccordables en PNG 256×256", () => {
  const root = mkdtempSync(join(tmpdir(), "usine-texlib-builtin-"));
  try {
    const list = listTextureLibrary(root);
    assert.equal(list.length, 12);
    assert.ok(TEXTURE_CATEGORIES.some((c) => c.id === "metal"));
    for (const item of list) {
      assert.equal(item.source, "builtin");
      assert.equal(item.largeur, 256);
      assert.equal(item.hauteur, 256);
      assert.match(item.fichier, /^\.usine\/bibliotheque\/textures\/builtin\/.+\.png$/);
      const abs = join(root, item.fichier);
      assert.equal(existsSync(abs), true);
      const buf = readFileSync(abs);
      assert.deepEqual([...buf.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
      assert.deepEqual(readImageDims(buf), { largeur: 256, hauteur: 256 });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("bibliothèque de textures : filtrage par catégorie, source et requête texte", () => {
  const root = mkdtempSync(join(tmpdir(), "usine-texlib-filter-"));
  try {
    const metals = listTextureLibrary(root, { category: "metal" });
    assert.ok(metals.length >= 3);
    assert.ok(metals.every((t) => t.categorie === "metal"));

    const panels = listTextureLibrary(root, { query: "carbone" });
    assert.equal(panels.length, 1);
    assert.equal(panels[0].id, "builtin:fibre_carbone");

    const noneUser = listTextureLibrary(root, { source: "utilisateur" });
    assert.equal(noneUser.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("bibliothèque de textures : ajout binaire, sauvegarde depuis sourcePath, déduplication et suppression", () => {
  const root = mkdtempSync(join(tmpdir(), "usine-texlib-crud-"));
  try {
    const rgb = new Uint8Array(16 * 16 * 3).fill(200);
    const pngBuf = encodePngRgb(16, 16, rgb);

    const added = addTextureToLibrary(root, {
      nom: "Blason Acier",
      categorie: "metal",
      tags: ["coque", "blason"],
      metal: 0.9,
      rugosite: 0.25,
      buffer: pngBuf,
      ext: "png",
    });
    assert.equal(added.entry.source, "utilisateur");
    assert.equal(added.entry.categorie, "metal");
    assert.equal(added.entry.largeur, 16);
    assert.equal(added.entry.hauteur, 16);
    assert.equal(added.entry.metal, 0.9);
    assert.equal(added.entry.rugosite, 0.25);
    assert.equal(existsSync(join(root, added.entry.fichier)), true);

    // Copie depuis un fichier existant du dépôt (ex. texture d'atelier / jeu)
    const gameTexRel = "game/assets/textures/motif.png";
    mkdirSync(join(root, "game/assets/textures"), { recursive: true });
    writeFileSync(join(root, gameTexRel), pngBuf);
    const copied = addTextureToLibrary(root, {
      nom: "Motif Jeu",
      categorie: "surface",
      sourcePath: gameTexRel,
    });
    assert.equal(copied.entry.source, "utilisateur");
    assert.equal(copied.entry.categorie, "surface");
    assert.equal(copied.entry.largeur, 16);

    // Liste fusionnée : utilisateur d'abord + builtin + extras sans doublons sur la bibliothèque utilisateur
    const all = listTextureLibrary(root, {
      extra: [
        { fichier: added.entry.fichier, source: "jeu" },
        { fichier: gameTexRel, source: "atelier" },
      ],
    });
    assert.equal(all.length, 15); // 2 utilisateur + 12 builtin + 1 atelier
    assert.equal(all[0].source, "utilisateur");
    assert.equal(all.filter((x) => x.fichier === added.entry.fichier).length, 1);

    // Refus de supprimer une texture intégrée
    assert.throws(() => deleteTextureFromLibrary(root, "builtin:metal_brosse"), /intégrée/);

    // Suppression d'une texture utilisateur
    const del = deleteTextureFromLibrary(root, added.entry.id);
    assert.equal(del.deleted.id, added.entry.id);
    assert.equal(existsSync(join(root, added.entry.fichier)), false);
    assert.equal(existsSync(join(textureLibraryRoot(root), "index.json")), true);

    const remainingUser = listTextureLibrary(root, { source: "utilisateur" });
    assert.equal(remainingUser.length, 1);
    assert.equal(remainingUser[0].id, copied.entry.id);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
