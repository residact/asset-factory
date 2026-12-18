import { defineTool } from "@earendil-works/pi-durable";
import { obj, opt, str } from "@earendil-works/pi-schema";
import { cwdOf } from "meta-factory/tools";
import { run, tail } from "meta-factory/util";
import { basename, resolve } from "node:path";
import { existsSync, readFileSync } from "node:fs";

export function assetCompiler(name: string, command = "tools/asset.sh") {
  return defineTool({
    name,
    description:
      "Construit un modèle 3D : script sculta (.sculta) → .glb optimisé (gltfpack) dans game/assets/models/, et te MONTRE " +
      "l'aperçu sous 4 angles. Les erreurs du script sculta te reviennent avec leur ligne.",
    parameters: obj({
      source: str({ description: "ex. game/assets/sculta/vaisseau.sculta" }),
      nom: opt(str({ description: "Nom du .glb produit (défaut : nom du fichier source)" })),
    }),
    execute: async (a, toolApi, context) => {
      const cwd = await cwdOf(toolApi, context);
      const name = a.nom ?? basename(a.source).replace(/\.sculta$/, "");
      if (!/^[a-zA-Z0-9_./-]+\.sculta$/.test(a.source) || a.source.startsWith("/") || a.source.split("/").includes("..") || !/^[a-zA-Z0-9_-]+$/.test(name))
        throw new Error("Nom ou chemin Sculta incorrect");
      const r = await run(`${command} ${JSON.stringify(a.source)} ${JSON.stringify(name)}`, { cwd, timeoutMs: 300_000 });
      const preview = resolve(cwd, ".cache/assets", `${name}.png`);
      const output: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[] = [
        { type: "text", text: `${r.code === 0 ? "Modèle construit" : `ÉCHEC (code ${r.code})`} :\n${tail(r.out, 40)}` },
      ];
      if (r.code === 0 && existsSync(preview)) output.push({ type: "image", data: readFileSync(preview).toString("base64"), mimeType: "image/png" });
      return { output, isError: r.code !== 0 };
    },
  });

}
