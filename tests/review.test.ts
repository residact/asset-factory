import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { inspectGlb, reviewAsset } from "../src/review.ts";
import { readGlb, writeGlb } from "../src/gltf.ts";
import { localReviewer } from "../src/local-review.ts";
import { buildPrimitiveGlb } from "../src/sculpt.ts";

test("contrôle glTF, dimensions, budget, périmètre et clips absents",async t=>{
  const root=mkdtempSync(join(tmpdir(),"review-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,"game/assets"),{recursive:true});
  const path="game/assets/cube.glb";
  const data=await buildPrimitiveGlb({forme:"box",params:{lx:2,ly:1,lz:3},materiau:"bleu",couleur:"#1188aa"});
  writeFileSync(join(root,path),data);
  const review=await reviewAsset(root,{path},{maxTriangles:1});
  assert.equal(review.validation.errors,0);
  assert.equal(review.warnings.length,1);
  assert.equal(review.dimensions?.length,3);
  assert.equal(review.video,null);
  await assert.rejects(reviewAsset(root,{path,mode:"animation",clip:0}), /Clip/);
  const {json,bin}=readGlb(data);
  json.extensionsRequired=["KHR_draco_mesh_compression"];
  assert.ok(inspectGlb(writeGlb(json,bin),{unsupported:json.extensionsRequired}).warnings.some(w=>w.includes("draco")));
  writeFileSync(join(root,"outside.glb"),data);
  symlinkSync(join(root,"outside.glb"),join(root,"game/assets/link.glb"));
  await assert.rejects(reviewAsset(root,{path:"game/assets/link.glb"}),/hors/);
  json.asset.version="1.0";
  writeFileSync(join(root,path),writeGlb(json,bin));
  await assert.rejects(reviewAsset(root,{path}));
});

test("l'avis local refuse les providers distants et Codex",()=>{
  const config=(provider:string,endpoint:string)=>({models:{endpoint,apiKey:"not-needed",roles:{relecteur:{provider,model:"test"}}}});
  assert.throws(()=>localReviewer(config("openai-codex","http://127.0.0.1:8003/v1")));
  assert.throws(()=>localReviewer(config("local","https://example.com/v1")));
  assert.equal(localReviewer(config("local","http://127.0.0.1:8003/v1")).model,"test");
});
