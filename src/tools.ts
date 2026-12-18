import type {
AssembleArgs, CaptureAngleArgs, CaptureVideoAtelierArgs, CommentAtelierTaskArgs, CompareArgs, CreateAtelierTaskArgs, DefineAnimationArgs, DefineAtelierConceptionArgs,
DelegateAtelierArgs, EbaucherArgs, GenererArgs, InsertAtelierMilestoneArgs, ListAtelierTasksArgs, MeasureOverlapsArgs, PreviewAnimationArgs, PreviewInAssemblyArgs,
ProposeArgs, ReadPieceSourceArgs, ReferencesArgs, SubmitAtelierConceptionArgs, SubmitAtelierDemandArgs, ToolOutput, UpdateAtelierTaskArgs,
} from "./atelier.ts";
import { defineTool } from "@earendil-works/pi-durable";
import { arr, int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type { ToolHost } from "meta-factory/tools";
export interface AssetHost extends ToolHost {
  /** Atelier d'assets : une version proposée par l'agent (voir atelier.ts). */
  proposeVersion?(conversationId: number, a: ProposeArgs, cwd: string): Promise<string>;
  /** Atelier d'assets : assemblage des pièces et réglages de matière, rendu three.js renvoyé à l'agent. */
  assembleAtelier?(conversationId: number, a: AssembleArgs, cwd: string): Promise<ToolOutput>;
  measureReferences?(conversationId: number, a: ReferencesArgs, cwd: string): Promise<ToolOutput>;
  compareReference?(conversationId: number, a: CompareArgs, cwd: string): Promise<ToolOutput>;
  generatePiece?(conversationId: number, a: GenererArgs, cwd: string): Promise<ToolOutput>;
  ebaucher?(conversationId: number, a: EbaucherArgs, cwd: string): Promise<ToolOutput>;
  onAtelierTurnEnd?(conversationId: number): Promise<void> | void;
  createAtelierTask?(conversationId: number, a: CreateAtelierTaskArgs): Promise<string>;
  listAtelierTasks?(conversationId: number, a?: ListAtelierTasksArgs): string;
  readAtelierTask?(conversationId: number, taskId: string): string;
  updateAtelierTaskFromAgent?(conversationId: number, a: UpdateAtelierTaskArgs): Promise<string>;
  commentAtelierTaskFromAgent?(conversationId: number, a: CommentAtelierTaskArgs): Promise<string>;
  defineAtelierConception?(conversationId: number, a: DefineAtelierConceptionArgs): Promise<string>;
  submitAtelierConception?(conversationId: number, a: SubmitAtelierConceptionArgs): Promise<string>;
  insertAtelierMilestone?(conversationId: number, a: InsertAtelierMilestoneArgs): Promise<string>;
  submitAtelierDemand?(conversationId: number, a: SubmitAtelierDemandArgs): Promise<string>;
  captureAtelierAngle?(conversationId: number, a: CaptureAngleArgs): Promise<ToolOutput>;
  captureAtelierVideo?(conversationId: number, a: CaptureVideoAtelierArgs): Promise<ToolOutput>;
  inspectAtelierAssembly?(conversationId: number): string;
  readAtelierPieceSource?(conversationId: number, a: ReadPieceSourceArgs): string;
  previewPieceInAssembly?(conversationId: number, a: PreviewInAssemblyArgs, cwd: string): Promise<ToolOutput>;
  measureAtelierOverlaps?(conversationId: number, a: MeasureOverlapsArgs, cwd: string): string;
  defineAtelierAnimation?(conversationId: number, a: DefineAnimationArgs): Promise<ToolOutput>;
  previewAtelierAnimation?(conversationId: number, a: PreviewAnimationArgs): Promise<ToolOutput>;
  listThreeExamples?(query?: string, category?: string): string;
  readThreeExample?(id: string): string;
  listModelLibrary?(query?: string): string;
  listTextureLibrary?(query?: string, category?: string, source?: string): string;
  delegateAtelierFromPilot?(a: DelegateAtelierArgs, id: string): Promise<string>;
  listAteliersForPilot?(id: string): Promise<string> | string;
}
const text = (t: string) => ({ output: [{ type: "text" as const, text: t }] });
const fail = (t: string) => ({ output: [{ type: "text" as const, text: t }], isError: true });
export function delegationTools(host: AssetHost) {
  const deleguerAtelier = defineTool({
    name: "deleguer_atelier",
    description:
      "Délègue la création ou la refonte d'un asset 3D / texture à un atelier dédié (avec sa sous-factory de tickets, pool d'ouvriers, " +
      "relecture visuelle et snapshots). Optionnellement, passe déjà les mini-tickets par pièce dans « taches ».",
    parameters: obj({
      titre: str({ description: "Nom court de l'asset (ex. Vaisseau éclaireur, Station orbitale)" }),
      description: str({ description: "Spécifications complètes : dimensions en mètres, style, pièces attendues, usage" }),
      kind: opt(oneOf(["modele", "texture", "materiau", "shader", "effet", "son"] as const)),
      cible: opt(str({ description: "Chemin d'un asset existant à modifier (sinon création)" })),
      usage: opt(str({ description: "Où et comment l'asset sert dans le jeu" })),
      ticket_id: opt(str({ description: "Ticket parent éventuel dans le backlog principal" })),
      taches: opt(arr(obj({
        titre: str(),
        piece: str(),
        description: str(),
        criteres: opt(arr(str())),
        dependances: opt(arr(str())),
        priorite: opt(int({ minimum: 1, maximum: 3 })),
      }), { description: "Mini-tickets initiaux créés directement en « pret » dans la sous-factory de l'atelier" })),
    }),
    execute: async (a, api) => {
      if (!host.delegateAtelierFromPilot) return fail("Délégation à l'atelier indisponible.");
      try {
        return text(await host.delegateAtelierFromPilot(a, api.callId));
      } catch (e) {
        return fail(e instanceof Error ? e.message : String(e));
      }
    },
  });

  const listerAteliers = defineTool({
    name: "lister_ateliers",
    description: "Liste les ateliers d'assets existants (statut, délégation, mini-tickets, versions, snapshots).",
    parameters: obj({}),
    replay: "safe",
    execute: async (_, api) => {
      if (!host.listAteliersForPilot) return fail("Liste des ateliers indisponible.");
      return text(await host.listAteliersForPilot(api.callId));
    },
  });

  return [deleguerAtelier, listerAteliers];
}
