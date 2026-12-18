import { reviewTool, type ReviewPolicy } from "./review.ts";
import { atelierTools, type AtelierAgentRole, type AtelierTaskType } from "./atelier.ts";
import { resolveAsset, type Manifest } from "meta-factory/config";
import type { AgentPlugin } from "meta-factory/agent-kit";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { delegationTools, type AssetHost } from "./tools.ts";
import type { AgentSpec as Base } from "meta-factory/agents";
export interface AgentSpec extends Base {
  /** Agent de l'atelier d'assets (conversation avec l'humain). */
  atelier?: boolean;
  /** Rôle au sein de l'atelier : pilote d'assets, chef modèle, chef textures ou chef animations. */
  atelierDomain?: AtelierAgentRole;
  /** Ouvrier exécutant un ticket dans l'usine d'assets d'un atelier. */
  atelierWorker?: boolean;
  /** Type du ticket d'atelier exécuté par l'ouvrier (piece, retouche, assemblage, texture, animation). */
  atelierTaskType?: AtelierTaskType;
  /** Relecteur visuel d'un ticket produit dans l'usine d'assets d'un atelier. */
  atelierReview?: boolean;
}
export function assetAgents(m: Manifest, host: AssetHost, policy: ReviewPolicy = m.budgets.assets): AgentPlugin {
  return {
    ticketTools: ["deleguer_atelier", "lister_ateliers", "asset_video"],
    compactRoles: ["atelier"],
    afterRun: cid => { void host.onAtelierTurnEnd?.(cid); },
    tools: [reviewTool(host, policy), ...delegationTools(host), ...atelierTools({
      proposeVersion: (cid, a, cwd) => {
        if (!host.proposeVersion) throw new Error("atelier indisponible");
        return host.proposeVersion(cid, a, cwd);
      },
      assembleAtelier: (cid, a, cwd) => {
        if (!host.assembleAtelier) throw new Error("atelier indisponible");
        return host.assembleAtelier(cid, a, cwd);
      },
      measureReferences: (cid, a, cwd) => {
        if (!host.measureReferences) throw new Error("atelier indisponible");
        return host.measureReferences(cid, a, cwd);
      },
      compareReference: (cid, a, cwd) => {
        if (!host.compareReference) throw new Error("atelier indisponible");
        return host.compareReference(cid, a, cwd);
      },
      generatePiece: (cid, a, cwd) => {
        if (!host.generatePiece) throw new Error("atelier indisponible");
        return host.generatePiece(cid, a, cwd);
      },
      ebaucher: (cid, a, cwd) => {
        if (!host.ebaucher) throw new Error("atelier indisponible");
        return host.ebaucher(cid, a, cwd);
      },
      createAtelierTask: (cid, a) => {
        if (!host.createAtelierTask) throw new Error("usine d'assets indisponible");
        return host.createAtelierTask(cid, a);
      },
      listAtelierTasks: (cid, a) => {
        if (!host.listAtelierTasks) throw new Error("usine d'assets indisponible");
        return host.listAtelierTasks(cid, a);
      },
      readAtelierTask: (cid, taskId) => {
        if (!host.readAtelierTask) throw new Error("usine d'assets indisponible");
        return host.readAtelierTask(cid, taskId);
      },
      updateAtelierTaskFromAgent: (cid, a) => {
        if (!host.updateAtelierTaskFromAgent) throw new Error("usine d'assets indisponible");
        return host.updateAtelierTaskFromAgent(cid, a);
      },
      commentAtelierTaskFromAgent: (cid, a) => {
        if (!host.commentAtelierTaskFromAgent) throw new Error("usine d'assets indisponible");
        return host.commentAtelierTaskFromAgent(cid, a);
      },
      defineAtelierConception: (cid, a) => {
        if (!host.defineAtelierConception) throw new Error("conception d'atelier indisponible");
        return host.defineAtelierConception(cid, a);
      },
      submitAtelierConception: (cid, a) => {
        if (!host.submitAtelierConception) throw new Error("conception d'atelier indisponible");
        return host.submitAtelierConception(cid, a);
      },
      insertAtelierMilestone: (cid, a) => {
        if (!host.insertAtelierMilestone) throw new Error("jalons d'atelier indisponibles");
        return host.insertAtelierMilestone(cid, a);
      },
      submitAtelierDemand: (cid, a) => {
        if (!host.submitAtelierDemand) throw new Error("transmission au Pilote indisponible");
        return host.submitAtelierDemand(cid, a);
      },
      captureAtelierAngle: (cid, a) => {
        if (!host.captureAtelierAngle) throw new Error("capture d'angle indisponible");
        return host.captureAtelierAngle(cid, a);
      },
      captureAtelierVideo: (cid, a) => {
        if (!host.captureAtelierVideo) throw new Error("capture vidéo indisponible");
        return host.captureAtelierVideo(cid, a);
      },
      inspectAtelierAssembly: (cid) => {
        if (!host.inspectAtelierAssembly) throw new Error("inspection d'assemblage indisponible");
        return host.inspectAtelierAssembly(cid);
      },
      readAtelierPieceSource: (cid, a) => {
        if (!host.readAtelierPieceSource) throw new Error("lecture source pièce indisponible");
        return host.readAtelierPieceSource(cid, a);
      },
      previewPieceInAssembly: (cid, a, cwd) => {
        if (!host.previewPieceInAssembly) throw new Error("prévisualisation en assemblage indisponible");
        return host.previewPieceInAssembly(cid, a, cwd);
      },
      measureAtelierOverlaps: (cid, a, cwd) => {
        if (!host.measureAtelierOverlaps) throw new Error("mesure de chevauchements indisponible");
        return host.measureAtelierOverlaps(cid, a, cwd);
      },
      defineAtelierAnimation: (cid, a) => {
        if (!host.defineAtelierAnimation) throw new Error("outil d'animation indisponible");
        return host.defineAtelierAnimation(cid, a);
      },
      previewAtelierAnimation: (cid, a) => {
        if (!host.previewAtelierAnimation) throw new Error("prévisualisation d'animation indisponible");
        return host.previewAtelierAnimation(cid, a);
      },
      listThreeExamples: (q, cat) => {
        if (!host.listThreeExamples) throw new Error("bibliothèque Three.js indisponible");
        return host.listThreeExamples(q, cat);
      },
      readThreeExample: (id) => {
        if (!host.readThreeExample) throw new Error("bibliothèque Three.js indisponible");
        return host.readThreeExample(id);
      },
      listModelLibrary: (q) => {
        if (!host.listModelLibrary) throw new Error("bibliothèque de modèles indisponible");
        return host.listModelLibrary(q);
      },
      listTextureLibrary: (q, cat, src) => {
        if (!host.listTextureLibrary) throw new Error("bibliothèque de textures indisponible");
        return host.listTextureLibrary(q, cat, src);
      },
    })] as unknown as ToolRegistration[],
    toolsFor(role, spec: AgentSpec) {
    if (role === "atelier" || spec.atelier) {
      const domain = spec.atelierDomain ?? "modele";
      if (domain === "pilote") {
        return ([
          "asset_video",
          "read", "bash_lecture", "skill",
          "definir_conception_atelier", "soumettre_conception_atelier", "inserer_jalon_atelier",
          "creer_tache_atelier", "lister_taches_atelier", "lire_tache_atelier", "modifier_tache_atelier", "commenter_tache_atelier",
          "inspecter_assemblage_atelier", "lire_source_piece_atelier", "mesurer_chevauchements_atelier",
          "lister_exemples_three", "lire_exemple_three", "lister_bibliotheque_modeles", "lister_bibliotheque_textures",
        ]);
      }
      if (domain === "animation") {
        return ([
          "asset_video",
          "read", "bash_lecture", "skill",
          "lister_taches_atelier", "lire_tache_atelier", "commenter_tache_atelier",
          "inspecter_assemblage_atelier", "lister_exemples_three", "lire_exemple_three", "lister_bibliotheque_modeles",
          "transmettre_au_pilote_atelier",
        ]);
      }
      if (domain === "texture") {
        return ([
          "asset_video",
          "read", "bash_lecture", "skill",
          "lister_taches_atelier", "lire_tache_atelier", "commenter_tache_atelier",
          "inspecter_assemblage_atelier", "lister_bibliotheque_modeles", "lister_bibliotheque_textures",
          "transmettre_au_pilote_atelier",
        ]);
      }
      return ([
          "asset_video",
        "read", "bash_lecture", "skill",
        "lister_taches_atelier", "lire_tache_atelier", "commenter_tache_atelier",
        "inspecter_assemblage_atelier", "lire_source_piece_atelier", "mesurer_chevauchements_atelier",
        "lister_bibliotheque_modeles", "transmettre_au_pilote_atelier",
      ]);
    }
    if (spec.atelierReview) {
      return ([
          "asset_video",
        "read", "bash_lecture",
        "inspecter_assemblage_atelier", "lire_source_piece_atelier", "mesurer_chevauchements_atelier",
        "previsualiser_animation", "capturer_angle_atelier", "capturer_video_atelier", "verdict",
      ]);
    }
    if (spec.atelierWorker) {
      const baseWorker = m.agents.ouvrier.tools.filter((t) => t !== "run_check");
      if (spec.atelierTaskType === "animation") {
        return ([
          "asset_video",
          "read", "bash_lecture", "skill",
          "lister_exemples_three", "lire_exemple_three",
          "inspecter_assemblage_atelier", "definir_animation_atelier", "previsualiser_animation", "capturer_video_atelier",
          "assembler", "rapport",
        ]);
      }
      if (spec.atelierTaskType === "assemblage") {
        return ([
          "asset_video",
          "read", "bash_lecture", "skill",
          "inspecter_assemblage_atelier", "lire_source_piece_atelier", "mesurer_chevauchements_atelier",
          "assembler", "comparer_reference", "rapport",
        ]);
      }
      if (spec.atelierTaskType === "texture") {
        return ([
          "asset_video",
          ...baseWorker, ...(m.agents.specialites.asset?.tools ?? ["three_asset"]),
          "lister_bibliotheque_textures", "assembler", "rapport",
        ]);
      }
      return ([
          "asset_video",
        ...baseWorker,
        ...(m.agents.specialites.asset?.tools ?? ["three_asset"]),
        "mesurer_references", "generer_piece", "ebaucher", "comparer_reference",
        "inspecter_assemblage_atelier", "lire_source_piece_atelier", "previsualiser_dans_assemblage", "mesurer_chevauchements_atelier",
        "lister_bibliotheque_modeles",
      ]);
    }
    },
    instructions(role, spec: AgentSpec, prompt) {
    if (role === "atelier" || spec.atelier) {
      const domain = spec.atelierDomain ?? "modele";
      if (domain === "pilote") return (prompt("prompts/pilote-atelier.md"));
      if (domain === "texture") return (prompt("prompts/atelier-texture.md"));
      if (domain === "animation") return (prompt("prompts/atelier-animation.md"));
      const sp = m.agents.specialites.asset;
      return (sp?.prompt ? `${prompt("prompts/atelier.md")}\n\n${prompt(sp.prompt)}` : prompt("prompts/atelier.md"));
    }
    if (spec.atelierReview) {
      if (spec.atelierTaskType === "animation" && resolveAsset(m, "prompts/valideur-animation-atelier.md")) {
        return (prompt("prompts/valideur-animation-atelier.md"));
      }
      if (spec.atelierTaskType === "texture" && resolveAsset(m, "prompts/valideur-texture-atelier.md")) {
        return (prompt("prompts/valideur-texture-atelier.md"));
      }
      return (resolveAsset(m, "prompts/valideur-atelier.md") ? prompt("prompts/valideur-atelier.md") : prompt("prompts/relecteur-atelier.md"));
    }
    if (spec.atelierWorker) {
      if (spec.atelierTaskType === "animation" && resolveAsset(m, "prompts/ouvrier-animation-atelier.md")) {
        return (prompt("prompts/ouvrier-animation-atelier.md"));
      }
      if (spec.atelierTaskType === "texture" && resolveAsset(m, "prompts/ouvrier-texture-atelier.md")) {
        return (prompt("prompts/ouvrier-texture-atelier.md"));
      }
      const sp = m.agents.specialites.asset;
      const base = resolveAsset(m, "prompts/ouvrier-atelier.md") ? prompt("prompts/ouvrier-atelier.md") : prompt(m.agents.ouvrier.prompt);
      return (sp?.prompt ? `${base}\n\n${prompt(sp.prompt)}` : base);
    }
    },
  };
}
