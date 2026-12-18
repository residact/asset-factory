import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { defineTool } from "@earendil-works/pi-durable";
import { obj, str, int, opt, oneOf } from "@earendil-works/pi-schema";
import { cwdOf, type ToolHost } from "meta-factory/tools";
import { buildVideoToolParts, extractVideoContactSheet } from "meta-factory/video";
import { assemblyBox, glbAnimationSummary, glbStats, readGlb } from "./gltf.ts";
import { renderVideoGlb } from "./apercu.ts";

type Issues = {
  numErrors: number; numWarnings: number; truncated: boolean;
  messages: {code:string; severity:number; pointer?:string; message:string}[];
};
const validator = createRequire(import.meta.url)("gltf-validator") as {
  validateBytes(bytes:Uint8Array, opts:{maxIssues:number}): Promise<{issues:Issues}>;
};

export interface ReviewOptions {
  path: string;
  mode?: "inspect" | "turntable" | "animation";
  clip?: number;
}
export interface ReviewPolicy {
  maxTriangles?: number;
  maxGlbKb?: number;
  unsupported?: readonly string[];
}
export function inspectGlb(data: Buffer, policy: ReviewPolicy = {}) {
  const {json} = readGlb(data);
  const stats = glbStats(data);
  const required: string[] = json.extensionsRequired ?? [];
  const warnings: string[] = [];
  if (!json.scenes?.length) warnings.push("Aucune scène glTF");
  for (const ext of required) if (policy.unsupported?.includes(ext)) warnings.push("Extension requise non prise en charge : " + ext);
  if (policy.maxTriangles && stats.triangles > policy.maxTriangles) warnings.push("Budget dépassé : " + policy.maxTriangles + " triangles");
  if (policy.maxGlbKb && data.length > policy.maxGlbKb * 1024) warnings.push("Budget dépassé : " + policy.maxGlbKb + " Ko");
  const box = assemblyBox([{glb:data, position:[0,0,0], rotation:[0,0,0], echelle:[1,1,1]}]);
  const dimensions = box.max.map((v,i) => +(v - box.min[i]).toFixed(3));
  const clips = glbAnimationSummary(data);
  for (const clip of clips) if (!clip.movingChannels) warnings.push("Aucun mouvement détecté : " + clip.name);
  return { ...stats, required, dimensions: dimensions.every(Number.isFinite) ? dimensions : null, clips, warnings };
}

const pending = new Map<string,Promise<void>>();
export async function reviewAsset(root: string, input: ReviewOptions, policy: ReviewPolicy = {}) {
  const {path, mode="inspect", clip=0} = input;
  if (typeof path !== "string" || !path.toLowerCase().endsWith(".glb") || !["inspect","turntable","animation"].includes(mode))
    throw new Error("Fichier GLB et mode de contrôle attendus");
  if (mode === "inspect" && input.clip !== undefined && !Number.isInteger(clip)) throw new Error("Index de clip invalide");
  const file = realpathSync(resolve(root,path));
  const rel = relative(realpathSync(root),file);
  if (!["game/assets","assets_utilisateur"].some(p=>rel.startsWith(p+sep)) || !statSync(file).isFile())
    throw new Error("Modèle hors du dossier des assets");
  const data = readFileSync(file);
  const {issues} = await validator.validateBytes(data,{maxIssues:500});
  const validation = {
    errors:issues.numErrors, warnings:issues.numWarnings, truncated:issues.truncated,
    issues:issues.messages.filter(i => i.severity < 2).slice(0,8)
  };
  if (validation.errors) throw new Error("GLB non conforme : " + validation.issues.map(i=>i.code+" "+(i.pointer??"")).join(", "));
  const facts = {...inspectGlb(data,policy), validation};
  if (mode === "inspect") return { ...facts, video:null, sheet:null };
  if (!Number.isInteger(clip) || clip < 0 || (mode === "animation" && !facts.clips[clip]))
    throw new Error("Clip d’animation absent");
  const id = createHash("sha256").update(data).update("v1:"+mode+":"+clip).digest("hex").slice(0,24);
  const dir = join(root,".cache/assets/reviews");
  mkdirSync(dir,{recursive:true});
  const mp4 = join(dir,id+".mp4");
  const png = join(dir,id+".png");
  let job = pending.get(mp4);
  if (!job && !(existsSync(png) && existsSync(mp4))) {
    job = (async () => {
      const result = await renderVideoGlb(root,file,mp4,{ mode,clipIndex:clip,frames:48,fps:12,size:512,split:mode==="animation" });
      if (!result.ok) throw new Error(result.error ?? "Échec du rendu vidéo");
      if (!await extractVideoContactSheet(mp4,png)) throw new Error("Échec de la planche contact");
    })().finally(()=>pending.delete(mp4));
    pending.set(mp4,job);
  }
  await job;
  return { ...facts, video:relative(root,mp4), sheet:relative(root,png) };
}

export function reviewTool(host: ToolHost, policy: ReviewPolicy) {
  return defineTool({
    name:"asset_video",
    description:"Contrôle un GLB du projet. inspect liste les clips et les budgets, turntable montre le tour complet, animation lit le clip numéroté à partir de zéro.",
    parameters:obj({path:str(),mode:oneOf(["inspect","turntable","animation"]),clip:opt(int({minimum:0}))}),
    execute:async (a,api,context)=>{
      const cwd = await cwdOf(api,context);
      const review = await reviewAsset(cwd,a,policy);
      const media = review.video ? await buildVideoToolParts(join(cwd,review.video),{
        label:a.path,supportsVideo:host.conversationSupportsVideo?.(Number(api.conversationId)) ?? false,
        fallbackPngPath:join(cwd,review.sheet!)
      }) : [];
      return {output:[{type:"text" as const,text:JSON.stringify(review)},...media]};
    }
  });
}
