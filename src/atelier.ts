// Atelier d'assets : une conversation avec un agent « asset » par asset à créer ou à modifier. L'humain discute (texte,
// images), l'agent propose des versions (modèle, texture, effet…) que l'interface montre en 3D ; quand l'humain valide
// une version, elle est commitée dans assets_utilisateur/atelier/ et un ticket l'intègre au jeu.
// Un asset fait de plusieurs pièces (coque, ailes, propulseurs, train…) : chaque version appartient à une pièce, et
// l'assemblage (placements + réglages de matière/texture par pièce) est tenu par le code, modifiable par l'humain
// (interface) comme par l'agent (outil assembler). Le code le fusionne en un seul .glb (gltf.ts) rendu par three.js headless.
import { defineDoc, defineTool } from "@earendil-works/pi-durable";
import { arr, bool, int, nullable, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type { Context } from "@earendil-works/chord/context";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import type { AutoCheckReport, PrefillReport } from "meta-factory/fiche";
import type {
  AnimationClip, AnimEasing, AnimKeyframe, AnimMode, AnimTrack, EffetAncre, EffetAnime, EffetForme, PointAttache, Reglage, Vec3,
} from "./gltf.ts";
export type { AnimationClip, AnimEasing, AnimKeyframe, AnimMode, AnimTrack, EffetAncre, EffetAnime, EffetForme, PointAttache };

const checkpointWhen = (_v: unknown, _o: readonly unknown[], info: { deltasSinceBase?: number }) => (info.deltasSinceBase ?? 0) >= 20;

export type AtelierVersion = {
  n: number;                    // numéro unique dans l'atelier (toutes pièces confondues)
  piece?: string;               // pièce de l'asset (absent : « principal », ateliers d'avant les pièces)
  fichier: string;              // copie figée de la version, relative au dépôt (.usine/atelier/<id>/v<n>/…)
  source: string | null;        // source éventuelle (.sculta, .efkproj…), copie figée
  apercu: string | null;        // image d'aperçu (PNG), copie figée
  note: string;
  at: number;
};

/** Pièce d'une version (les anciennes versions n'en ont pas). */
export const PRINCIPAL = "principal";
export const pieceOf = (v: AtelierVersion) => v.piece ?? PRINCIPAL;

export type Placement = { id: string; piece: string; position: Vec3; rotation: Vec3; echelle: Vec3 };

export type Assemblage = {
  rev: number;
  placements: Placement[];             // une pièce peut être placée plusieurs fois (paire d'ailes : échelle x = -1)
  versions: Record<string, number>;    // version retenue par pièce (absente : la plus récente)
  materiaux: Record<string, Reglage>;  // « piece/materiau » → réglages (texture : copie figée dans .usine/atelier/<id>/)
  fichier: string | null;              // .glb fusionné de la révision courante avec textures/matériaux (Textures & validation finale)
  apercu: string | null;               // rendu three.js (planche 4 vues) de `fichier`
  apercuRev: number;                   // révision rendue par `apercu`
  fichierBase?: string | null;         // .glb fusionné sans textures ni projections (couleurs d'origine : Modèle 3D & Animations)
  apercuBase?: string | null;          // rendu three.js (planche 4 vues) de `fichierBase`
  apercuBaseRev?: number;              // révision rendue par `apercuBase`
  parHumain: boolean;                  // dernière modification faite par l'humain, pas encore signalée à l'agent
  boite?: { min: Vec3; max: Vec3 };    // boîte englobante de l'assemblage (projection des références, mêmes UV dans l'interface)
  colonnes?: Record<string, number[]>; // étendues verticales du modèle assemblé par colonne de chaque vue (calage de la projection)
  animations?: AnimationClip[];        // animations génériques exportées dans le .glb (clips d'animation)
  points?: PointAttache[];             // points d'attache / sockets nommés dans le .glb
  effets?: EffetAnime[];               // géométries légères animables (cônes, sphères, anneaux…) du domaine Animations
};

export type AtelierSnapshot = {
  id: string;
  label: string;
  source: "auto" | "manuel";
  at: number;
  apercu: string | null;
  fingerprint: string;
  version: number | null;
  assemblage: {
    placements: Placement[];
    versions: Record<string, number>;
    materiaux: Record<string, Reglage>;
    animations: AnimationClip[];
    points: PointAttache[];
    effets?: EffetAnime[];
  } | null;
  resume: {
    pieces: number;
    placements: number;
    textures: number;
    animations: number;
    points: number;
    effets?: number;
  };
};

export const ATELIER_TASK_TYPES = ["piece", "retouche", "assemblage", "texture", "animation", "test_humain"] as const;
export type AtelierTaskType = (typeof ATELIER_TASK_TYPES)[number];
export const ATELIER_CHEF_DOMAINS = ["modele", "texture", "animation"] as const;
export type AtelierChefDomain = (typeof ATELIER_CHEF_DOMAINS)[number];
export type AtelierAgentRole = "pilote" | AtelierChefDomain;
export const ATELIER_STAFF_ROLES = [
  "pilote",
  "chef_modele",
  "chef_texture",
  "chef_animation",
  "ouvrier_modele",
  "ouvrier_texture",
  "ouvrier_animation",
  "valideur_modele",
  "valideur_texture",
  "valideur_animation",
] as const;
export type AtelierStaffRole = (typeof ATELIER_STAFF_ROLES)[number];
export type AtelierStaffRoleConfig = { model?: string; thinking?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh"; maxTokens?: number | null };
export type AtelierStaffConfig = {
  parallel?: number | null;
  maxAttempts?: number | null;
  roles?: Partial<Record<AtelierStaffRole | "ouvrier" | "valideur", AtelierStaffRoleConfig>>;
};
export type AtelierValidationCapture = { label: string; path: string };
export type AtelierDemand = {
  id: string;
  from: AtelierChefDomain;
  titre: string;
  resume: string;
  details: string;
  pieces: string[];
  typeSuggere?: AtelierTaskType;
  criteres: string[];
  exemplesThree?: string[];
  images: string[];
  status: "nouvelle" | "prise_en_charge";
  createdAt: number;
};
export const ATELIER_DOMAIN_TASK_TYPES: Record<AtelierChefDomain, readonly AtelierTaskType[]> = {
  modele: ["piece", "retouche", "assemblage", "test_humain"],
  texture: ["texture", "test_humain"],
  animation: ["animation", "test_humain"],
};
export function domainForAtelierTaskType(type?: AtelierTaskType): AtelierChefDomain {
  if (type === "texture") return "texture";
  if (type === "animation") return "animation";
  return "modele";
}
export type AtelierTaskStatus =
  | "brouillon" | "pret" | "en_cours" | "verification" | "revue"
  | "test_humain" | "bloque" | "termine" | "abandonne";
export const ATELIER_FACTORY_STATUSES: AtelierTaskStatus[] = ["en_cours", "verification", "revue"];
export function normalizeAtelierTaskStatus(s: string): AtelierTaskStatus {
  if (s === "controles") return "verification";
  return s as AtelierTaskStatus;
}
export type AtelierTaskPhase = "preparation" | "travail" | "controles" | "relecture" | "integration" | "fini" | "echec";
export type AtelierUsinePhase = "conception" | "validation_conception" | "production";
export type AtelierMilestoneStatus = "a_venir" | "en_cours" | "test_humain" | "valide";
export type AtelierMilestoneDef = {
  id: string;
  title: string;
  objectif?: string;
  sortie?: string[];
  cycle?: number;
};
export type AtelierMilestone = {
  id: string;
  title: string;
  objectif?: string;
  sortie: string[];
  cycle: number;
  status: AtelierMilestoneStatus;
  locked?: boolean;
  validatedAt?: number | null;
  note?: string | null;
  snapshotId?: string | null;
  testTicketId?: string | null;
  autoCheck?: AutoCheckReport | null;
};
export type AtelierConceptionElement = {
  piece: string;
  titre: string;
  description: string;
  dimensions?: string;
  couleur?: string;
  criteres: string[];
  dependances: string[];
  priorite: number;
  jalon?: string;
  cycle?: number;
};
export type AtelierCycle = {
  n: number;
  intent: string;
  startedAt: number;
  approvedAt: number | null;
  validatedAt?: number | null;
  ticketId?: string | null;
};
export type AtelierDebriefAnimation = {
  nom: string;
  mode: string;
  duree: number;
  lissage?: string;
  cibles: string[];
  declencheur?: string;
};
export type AtelierDebrief = {
  at: number;
  cycle: number;
  ticketId: string | null;
  fichier: string;
  assemblageJson?: string | null;
  animations: AtelierDebriefAnimation[];
  points: { id: string; parent?: string; role?: string }[];
  effets: { id: string; forme: string; parent?: string; visibleAuRepos: boolean }[];
  technicalBrief: string;
  pilotSummary: string | null;
  sentToMainPilotAt: number | null;
};
export type AtelierConception = {
  statut: "brouillon" | "soumise" | "approuvee";
  resume: string;
  dimensions: string;
  style: string;
  couleurs: string;
  animations: string;
  points: string;
  elements: AtelierConceptionElement[];
  jalons?: AtelierMilestoneDef[];
  noteValidation?: string | null;
  updatedAt: number;
  approvedAt: number | null;
};
export type AtelierTaskGate = { name: string; ok: boolean; durationMs: number; detail?: string };
export type AtelierTaskRun = {
  attempt: number;
  status: "running" | "ok" | "ko" | "aborted";
  phase: AtelierTaskPhase;
  failedPhase?: AtelierTaskPhase | null;
  phaseTimes: Partial<Record<AtelierTaskPhase, number>>;
  gates: AtelierTaskGate[];
  review: AtelierTaskReview | null;
  workerConversationId: number | null;
  apercu: string | null;
  validationCaptures?: AtelierValidationCapture[];
  startAssemblageRev?: number;
  producedVersion: number | null;
  snapshotId: string | null;
  error: string | null;
  startedAt: number;
  endedAt: number | null;
};
export type AtelierTimelineEvent = {
  at: number;
  kind: string;
  level: "info" | "ok" | "warn" | "error";
  taskId?: string | null;
  message: string;
};
export type AtelierTaskReview = {
  conversationId: number | null;
  status: "running" | "done" | "failed";
  verdict: "accepte" | "correction" | null;
  points: { ok: boolean; bloquant: boolean; texte: string; fichier?: string }[];
  summary: string | null;
};
export type AtelierTask = {
  id: string;
  title: string;
  type?: AtelierTaskType;
  piece: string;
  description: string;
  dimensions?: string;
  couleur?: string;
  criteres: string[];
  depends: string[];
  priority: number;
  thinking?: "low" | "medium" | "high" | null;
  assignee?: "ouvrier" | "chef" | "humain";
  status: AtelierTaskStatus;
  phase: AtelierTaskPhase | null;
  failedPhase?: AtelierTaskPhase | null;
  phaseTimes?: Partial<Record<AtelierTaskPhase, number>>;
  gates?: AtelierTaskGate[];
  apercu?: string | null;
  validationCaptures?: AtelierValidationCapture[];
  runs?: AtelierTaskRun[];
  attempts: number;
  maxAttempts: number;
  workerConversationId: number | null;
  review: AtelierTaskReview | null;
  producedVersion: number | null;
  snapshotId: string | null;
  feedback: string | null;
  error: string | null;
  images: string[];
  journal: { at: number; by: string; text: string }[];
  createdBy: "humain" | "atelier" | "pilote";
  sourceDemandId?: string | null;
  milestone?: string | null;
  cycle?: number;
  prefill?: PrefillReport | null;
  createdAt: number;
  updatedAt: number;
  startedAt: number | null;
  endedAt: number | null;
};
export type AtelierMiniFactory = {
  paused: boolean;
  autoSnapshot: boolean;
  autoReview: boolean;
  phase?: AtelierUsinePhase;
  cycle?: number;
  cycles?: AtelierCycle[];
  milestones?: AtelierMilestone[];
  conception?: AtelierConception | null;
  timeline?: AtelierTimelineEvent[];
  staff?: AtelierStaffConfig;
  demandes?: AtelierDemand[];
  nextDemand?: number;
  nextTask: number;
  tasks: AtelierTask[];
};

export type Atelier = {
  id: string;                   // A-1, A-2…
  titre: string;
  description: string;
  kind: string;                 // modele, texture, materiau, effet, son…
  cible: string | null;         // asset existant à modifier (chemin du dépôt), sinon nouvel asset
  usage: string;                // où et comment il sert dans le jeu (pour le ticket d'intégration)
  statut: "preparation" | "en_cours" | "valide" | "abandonne";
  conversationId: number;
  pilotConversationId?: number; // Pilote dédié de l'usine d'assets (coordonne conception, tickets, blocages)
  chefs?: Partial<Record<AtelierChefDomain, number>>; // modele = conversationId, texture/animation créés à la demande
  worktree: string;
  versions: AtelierVersion[];
  archivedVersions?: AtelierVersion[];
  assemblage?: Assemblage;      // présent dès que l'asset a plusieurs pièces ou un réglage de matière
  usine?: AtelierMiniFactory;
  deleguePar?: "humain" | "pilote";
  sourceTicketId?: string | null;
  snapshots?: AtelierSnapshot[];
  snapshotNext?: number;
  lastRollback?: { snapId: string; label: string; at: number; sources?: string[] } | null;
  images?: string[];            // images envoyées par l'humain dans la discussion (références, textures), dans l'ordre
  imagesAnnoncees?: number;     // combien de ces images l'agent sait trouver dans son dossier (.cache/references/)
  references?: { vue: string; image: string }[];  // vues de référence figées (.usine/atelier/<id>/references/) pour comparer_reference
  longueur?: number;            // longueur réelle de l'objet (m), échelle des mesures des références
  projection?: { texture: string; vues: Record<string, number[]>; colonnes?: Record<string, number[]> };  // planche des vues recadrées (matériaux « projection »)
  contours?: string;            // contours des silhouettes (JSON, repère sculta) : base de generer_piece
  comparaison?: { cible: string; vues: { vue: string; iou: number }[]; moyenne: number; at: number };  // dernière comparaison
  ticketId: string | null;      // ticket d'intégration créé à la validation
  debrief?: AtelierDebrief | null;
  createdAt: number;
  updatedAt: number;
};

export const AtelierDoc = defineDoc<{ items: Record<string, Atelier>; next: number }>({
  kind: "usine.ateliers",
  version: 1,
  scope: "session",
  checkpointWhen,
  initial: () => ({ items: {}, next: 1 }),
});

export type ProposeArgs = { fichier: string; piece?: string; source?: string; apercu?: string; note: string; pieces_separees?: boolean; continuer?: boolean };
export type PlacementArgs = { piece: string; position?: number[]; rotation?: number[]; echelle?: number[] };
export type MateriauArgs = { piece: string; materiau: string; couleur?: string; metal?: number; rugosite?: number; emission?: string; texture?: string; taille?: number; decalage?: number[]; angle?: number; projection?: boolean; effacer?: boolean };
export type AssembleArgs = {
  placements?: PlacementArgs[];
  materiaux?: MateriauArgs[];
  versions?: { piece: string; version: number }[];
  animations?: unknown[];
  points?: unknown[];
  effets?: unknown[];
};
export type ToolOutput = ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];

export type ReferencesArgs = { references: { image: string; vue: string }[]; longueur: number };
export type CompareArgs = { fichier?: string };
export type GenererArgs = {
  piece: string; type: "loft" | "revolution" | "plaque" | "bulle"; zone: { x: number[]; y: number[]; z: number[] };
  materiau?: string; couleur?: string; exposant?: number; symetrique?: boolean; lissage?: number; section?: "superellipse" | "face";
  rayon?: "dessus" | "cote" | "moyenne"; centre_z?: number; vue?: "dessus" | "cote"; epaisseur?: number; centre?: number; sommet?: number; sur?: string;
};
export type EbaucherArgs = { remplacer?: boolean };
export type CreateAtelierTaskArgs = {
  titre: string;
  type?: AtelierTaskType;
  piece: string;
  description: string;
  dimensions?: string;
  couleur?: string;
  criteres?: string[];
  dependances?: string[];
  priorite?: number;
  reflexion?: "low" | "medium" | "high";
  statut?: "brouillon" | "pret";
  demande_id?: string;
  jalon?: string;
};
export type UpdateAtelierTaskArgs = {
  id: string;
  titre?: string;
  type?: AtelierTaskType;
  piece?: string;
  description?: string;
  dimensions?: string;
  couleur?: string;
  criteres?: string[];
  dependances?: string[];
  priorite?: number;
  reflexion?: "low" | "medium" | "high";
  statut?: "brouillon" | "pret" | "bloque" | "abandonne";
  note?: string;
  jalon?: string | null;
};
export type InsertAtelierMilestoneArgs = {
  id?: string;
  title: string;
  objectif?: string;
  sortie?: string[];
  afterId?: string | null;
};
export type ListAtelierTasksArgs = { statut?: string; type?: string; piece?: string };
export type CommentAtelierTaskArgs = { id: string; texte: string };

export function atelierReadinessProblems(
  task: Pick<AtelierTask, "id" | "type" | "title" | "piece" | "description" | "criteres" | "depends">,
  allTasks: Pick<AtelierTask, "id">[],
  opts: { strict?: boolean } = {},
): string[] {
  const type = task.type ?? "piece";
  if (type === "test_humain") return [];
  const problems: string[] = [];
  if (!task.title || task.title.trim().length < 3) problems.push("Titre trop court (min 3 caractères).");
  if (["piece", "retouche", "texture"].includes(type) && !task.piece?.trim()) {
    problems.push("« piece » obligatoire pour ce type de ticket.");
  }
  if (opts.strict) {
    if (!task.description || task.description.trim().length < 10) {
      problems.push("Description trop courte : précise dimensions en mètres, raccords et couleur unie.");
    }
    if (!task.criteres?.length) {
      problems.push("Aucun critère d'acceptation vérifiable pour le relecteur visuel.");
    }
  }
  for (const d of task.depends ?? []) {
    if (d === task.id) problems.push(`Auto-dépendance interdite (${d}).`);
    else if (!allTasks.some((x) => x.id === d)) problems.push(`Dépendance inconnue : ${d}.`);
  }
  return problems;
}
export type DelegateAtelierArgs = {
  titre: string;
  description: string;
  kind?: string;
  cible?: string;
  usage?: string;
  ticket_id?: string;
  taches?: {
    titre: string;
    piece: string;
    description: string;
    criteres?: string[];
    dependances?: string[];
    priorite?: number;
  }[];
};

export type DefineAtelierConceptionArgs = {
  resume?: string;
  dimensions?: string;
  style?: string;
  couleurs?: string;
  animations?: string;
  points?: string;
  jalons?: {
    id?: string;
    title: string;
    objectif?: string;
    sortie?: string[];
  }[];
  elements?: {
    piece: string;
    titre: string;
    description: string;
    dimensions?: string;
    couleur?: string;
    criteres?: string[];
    dependances?: string[];
    priorite?: number;
    jalon?: string;
  }[];
};
export type SubmitAtelierConceptionArgs = {
  note?: string;
};
export type SubmitAtelierDemandArgs = {
  titre: string;
  resume: string;
  details: string;
  pieces?: string[];
  type_suggere?: AtelierTaskType;
  criteres?: string[];
  exemples_three?: string[];
};
export type CaptureAngleArgs = {
  azimuth: number;
  elevation: number;
  distance?: number;
  temps_anim?: number;
  clip?: number;
  cible?: "assemblage" | "piece";
};
export type CaptureVideoAtelierArgs = {
  mode?: "animation" | "turntable";
  clip?: number;
  azimuth?: number;
  elevation?: number;
  distance?: number;
  split?: boolean;
  frames?: number;
  fps?: number;
};
export type ReadPieceSourceArgs = {
  piece: string;
  version?: number;
};
export type PreviewInAssemblyArgs = {
  fichier?: string;
  azimuth?: number;
  elevation?: number;
  distance?: number;
};
export type MeasureOverlapsArgs = {
  piece?: string;
  fichier?: string;
};
export type DefineAnimationArgs = {
  clip?: AnimationClip;
  points?: PointAttache[];
  effets?: EffetAnime[];
  supprimer_effets?: string[];
};
export type PreviewAnimationArgs = {
  clip?: string;
  azimuth?: number;
  elevation?: number;
  distance?: number;
  temps?: number[];
};

export interface AtelierHost {
  proposeVersion(conversationId: number, a: ProposeArgs, cwd: string): Promise<string>;
  assembleAtelier(conversationId: number, a: AssembleArgs, cwd: string): Promise<ToolOutput>;
  measureReferences(conversationId: number, a: ReferencesArgs, cwd: string): Promise<ToolOutput>;
  compareReference(conversationId: number, a: CompareArgs, cwd: string): Promise<ToolOutput>;
  generatePiece(conversationId: number, a: GenererArgs, cwd: string): Promise<ToolOutput>;
  ebaucher(conversationId: number, a: EbaucherArgs, cwd: string): Promise<ToolOutput>;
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
}

const VUE_DESC = "face (de l'avant), arriere, cote_gauche, cote_droit, dessus, dessous";

const text = (t: string) => ({ output: [{ type: "text" as const, text: t }] });
const fail = (t: string) => ({ output: [{ type: "text" as const, text: t }], isError: true });

export function atelierTools(host: AtelierHost) {
  return [
    defineTool({
      name: "proposer_version",
      description:
        "Montre une version de l'asset à l'humain (visionneuse 3D pour un .glb, image pour une texture). Appelle-le après chaque itération réussie. " +
        "Ton tour s'arrête (sauf continuer=true) : l'humain regarde, commente ou valide.",
      parameters: obj({
        fichier: str({ description: "Le fichier produit, relatif à ton dossier (ex. game/assets/models/caisse.glb)" }),
        piece: opt(str({ description: "Pièce de l'asset dont c'est une version, nom court (ex. coque, aile, propulseur, train_avant) ; omis : « principal »" })),
        source: opt(str({ description: "Sa source si elle existe (ex. game/assets/sculta/caisse.sculta)" })),
        apercu: opt(str({ description: "Image d'aperçu (ex. .cache/assets/caisse.png) ; par défaut celle de three_asset" })),
        pieces_separees: opt(bool({ description: "true seulement si des pièces doivent vraiment rester détachées (le code refuse sinon les pièces flottantes)" })),
        note: str({ description: "Ce qui a changé dans cette version et ce que tu proposes ensuite, en 2 ou 3 phrases" }),
        continuer: opt(bool({ description: "true : tu enchaînes (autres pièces à faire, assemblage) au lieu d'attendre l'humain ; il voit déjà cette version" })),
      }),
      execute: async (a, api: ToolExecutionApi, context: Context) => {
        const cwd = (await api.agent(context)).cwd ?? process.cwd();
        try {
          const msg = await host.proposeVersion(Number(api.conversationId), a, cwd);
          return a.continuer ? text(msg.replace("Attends son retour.", "Continue (autres pièces, assemblage), puis finis ton tour par un message.")) : { ...text(msg), control: { terminate: true } };
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
      },
    }),
    defineTool({
      name: "assembler",
      description:
        "Assemble les pièces de l'asset (chacune proposée avec proposer_version et son paramètre piece) et règle leurs matières, " +
        "puis te MONTRE le rendu three.js de l'ensemble (face, côté, dessus, 3/4). Sans paramètre : rend l'assemblage actuel " +
        "(que l'humain a pu modifier dans l'interface). Repère glTF : Y en haut, avant en +Z, mètres, rotations en degrés (ordre XYZ).",
      parameters: obj({
        placements: opt(arr(obj({
          piece: str({ description: "Nom de la pièce" }),
          position: opt(arr(num(), { description: "[x, y, z] en mètres (défaut [0,0,0])" })),
          rotation: opt(arr(num(), { description: "[rx, ry, rz] en degrés (défaut [0,0,0])" })),
          echelle: opt(arr(num(), { description: "[sx, sy, sz] (défaut [1,1,1]) ; sx = -1 : symétrique gauche/droite" })),
        }), { description: "Liste COMPLÈTE des placements (remplace l'actuelle) ; une pièce peut y figurer plusieurs fois (aile droite + aile gauche en miroir)" })),
        materiaux: opt(arr(obj({
          piece: str(), materiau: str({ description: "Nom du matériau dans la pièce (celui de mat(\"…\") du .sculta)" }),
          couleur: opt(str({ description: "#rrggbb" })), metal: opt(num({ description: "0 à 1" })), rugosite: opt(num({ description: "0 à 1" })),
          emission: opt(str({ description: "#rrggbb (#000000 : éteint)" })),
          texture: opt(str({ description: "Image PNG/JPEG de ton dossier (UNIQUEMENT si l'humain demande explicitement une texture ; sinon laisse en couleur unie)" })),
          taille: opt(num({ description: "Mètres couverts par une répétition de la texture (défaut 1)" })),
          decalage: opt(arr(num(), { description: "[du, dv] : glissement de la texture, en répétitions (0.5 = une demi-case)" })),
          angle: opt(num({ description: "Rotation de la texture, en degrés" })),
          projection: opt(bool({ description: "true UNIQUEMENT si l'humain demande explicitement de projeter les vues de référence sur le modèle ; par défaut NE PAS l'activer (garde des couleurs unies distinctes par pièce)" })),
          effacer: opt(bool({ description: "true : repart du matériau d'origine de la pièce (les autres réglages du même élément s'appliquent ensuite)" })),
        }), { description: "Réglages de matière à changer (les autres sont gardés)" })),
        versions: opt(arr(obj({ piece: str(), version: num() }), { description: "Version à retenir pour une pièce (défaut : sa plus récente)" })),
        animations: opt(arr(obj({
          id: opt(str({ description: "Identifiant court (ex. deployer, tourner)" })),
          nom: str({ description: "Nom du clip d'animation dans le .glb (ex. deploiement, rotation)" }),
          mode: opt(str({ description: "une_fois | boucle | ping_pong | bascule | parametre" })),
          duree: opt(num({ description: "Durée en secondes (> 0.05)" })),
          lissage: opt(str({ description: "linear | smooth | ease_in | ease_out" })),
          description: opt(str({ description: "Quand / comment le jeu déclenche cette animation" })),
          pistes: arr(obj({
            cible: str({ description: "ID du placement animé (ex. aile-1, roue-2)" }),
            pivot: opt(arr(num(), { description: "Pivot de rotation/échelle [x, y, z] en mètres (repère assemblage)" })),
            cles: arr(obj({
              t: num({ description: "Instant normalisé 0..1" }),
              position: opt(arr(num(), { description: "Décalage [x, y, z] en mètres depuis le repos" })),
              rotation: opt(arr(num(), { description: "Rotation [rx, ry, rz] en degrés autour du pivot" })),
              echelle: opt(arr(num(), { description: "Échelle relative [sx, sy, sz]" })),
              visible: opt(bool({ description: "false pour masquer la pièce à cet instant" })),
            })),
          })),
        }), { description: "Liste complète des animations intégrées au .glb (remplace les animations existantes)" })),
        points: opt(arr(obj({
          id: str({ description: "Nom du nœud point d'attache dans le .glb (ex. buse_1, point_camera)" }),
          parent: opt(str({ description: "ID du placement parent si le point doit suivre son animation" })),
          position: arr(num(), { description: "Position [x, y, z] en mètres (repère assemblage)" }),
          rotation: opt(arr(num(), { description: "Rotation locale [rx, ry, rz] en degrés" })),
          role: opt(str({ description: "Usage libre (effet, lumière, projectile, contact, caméra…)" })),
        }), { description: "Liste complète des points d'attache / sockets nommés dans le .glb" })),
        effets: opt(arr(obj({
          id: str({ description: "Identifiant unique de l'effet d'animation (ciblable par une piste)" }),
          forme: str({ description: "cone | cylindre | sphere | anneau | plan" }),
          parent: opt(str({ description: "ID d'un point d'attache ou d'un placement parent" })),
          position: opt(arr(num(), { description: "Position [x, y, z] en mètres (locale si parent=point, sinon monde)" })),
          rotation: opt(arr(num(), { description: "Rotation [rx, ry, rz] en degrés" })),
          dimensions: arr(num(), { description: "Dimensions [largeur_x, hauteur_y, longueur_z] en mètres" }),
          ancre: opt(str({ description: "centre | base_avant | base_arriere | base_bas" })),
          couleur: str({ description: "Couleur base #rrggbb" }),
          couleurFin: opt(str({ description: "Couleur pointe/dégradé #rrggbb" })),
          emission: opt(str({ description: "Émission #rrggbb" })),
          opacite: opt(num({ description: "Opacité 0.05..1 (défaut 0.85)" })),
          visibleAuRepos: opt(bool({ description: "true si visible au repos ; défaut false" })),
        }), { description: "Liste complète des effets d'animation procéduraux" })),
      }),
      execute: async (a, api: ToolExecutionApi, context: Context) => {
        const cwd = (await api.agent(context)).cwd ?? process.cwd();
        try {
          return { output: await host.assembleAtelier(Number(api.conversationId), a, cwd) };
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
      },
    }),
    defineTool({
      name: "mesurer_references",
      description:
        "Enregistre les images de référence de l'objet (une par vue orthogonale) et les MESURE : silhouette détourée, taille " +
        "et profils en mètres (épaisseur et largeur tranche par tranche), à partir de la longueur réelle de l'objet. " +
        "À faire AVANT de modéliser : tes sections et tes dimensions viennent de ces mesures. Te montre le détourage (vérifie-le). " +
        "Ensuite, comparer_reference (et assembler) compare le modèle à ces références.",
      parameters: obj({
        references: arr(obj({
          image: str({ description: "Image de la vue, relative à ton dossier (ex. .cache/references/vue_cote.png)" }),
          vue: str({ description: `Vue : ${VUE_DESC}` }),
        }), { description: "Une entrée par vue ; au moins le côté et le dessus" }),
        longueur: num({ description: "Longueur réelle de l'objet d'avant en arrière, en mètres (donne l'échelle)" }),
      }),
      execute: async (a, api: ToolExecutionApi, context: Context) => {
        const cwd = (await api.agent(context)).cwd ?? process.cwd();
        try {
          return { output: await host.measureReferences(Number(api.conversationId), a, cwd) };
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
      },
    }),
    defineTool({
      name: "generer_piece",
      description:
        "Construit une pièce LISSE et propre ajustée aux images de référence (après mesurer_references) : le code lit les " +
        "silhouettes tranche par tranche dans la zone de la pièce et écrit son .sculta. Types : « loft » (coque, verrière, " +
        "nacelle : sections arrondies, largeur de la vue de dessus, haut/bas de la vue de côté), « revolution » (propulseur, " +
        "canon, réservoir : parfaitement rond, axe parallèle à l'avant), « plaque » (aile, dérive : contour exact d'une vue, " +
        "épaisseur donnée), « bulle » (verrière, cockpit, dôme : goutte lisse posée sur zone.z[0], sommet à zone.z[1], " +
        "largeur zone.x, longueur zone.y — forme propre garantie, sans escalier). Zone en repère sculta (X droite, Y arrière / −Y nez, Z haut, mètres, centré — celui de silhouettes.sculta et " +
        "du tableau des mesures). Construit le .glb, te MONTRE l'aperçu et le propose comme version de la pièce (place-la à " +
        "[0,0,0] dans assembler). Tu peux ensuite éditer son .sculta (détails) et le reconstruire avec three_asset.",
      parameters: obj({
        piece: str({ description: "Nom de la pièce (ex. coque, verriere, propulseur, canon, aile, derive)" }),
        type: str({ description: "loft | revolution | plaque | bulle" }),
        zone: obj({
          x: arr(num(), { description: "[xmin, xmax] (pour une pièce d'un seul côté : le côté x > 0 ; placée en miroir ensuite)" }),
          y: arr(num(), { description: "[ymin, ymax] (arrière → avant)" }),
          z: arr(num(), { description: "[zmin, zmax] : exclut ce qui n'est pas la pièce (train dessous, dérive dessus…)" }),
        }),
        materiau: opt(str({ description: "Nom du matériau (zone de couleur), défaut : le nom de la pièce" })),
        couleur: opt(str({ description: "#rrggbb unie distincte de celle des autres pièces" })),
        exposant: opt(num({ description: "loft : forme des sections, 2 = ellipse (verrière, nacelle), 2.5-3 = arrondi (coque), 4+ = presque carré" })),
        symetrique: opt(bool({ description: "loft : centré en x = 0 (coque d'un objet symétrique)" })),
        lissage: opt(num({ description: "Passes de lissage des profils (défaut 3 ; 6-8 pour une verrière ou une coque très lisse ; 0 = brut)" })),
        section: opt(str({ description: "loft : superellipse (défaut) | face (la silhouette de face dans la zone)" })),
        rayon: opt(str({ description: "revolution : vue d'où vient le rayon, dessus (défaut) | cote | moyenne" })),
        centre_z: opt(num({ description: "revolution : hauteur de l'axe (défaut : lue sur la vue de face)" })),
        vue: opt(str({ description: "plaque : dessus (aile, défaut) | cote (dérive)" })),
        epaisseur: opt(num({ description: "plaque : épaisseur en mètres (défaut 0.2)" })),
        centre: opt(num({ description: "plaque : hauteur z (vue dessus) ou position x (vue côté) du plan milieu" })),
        sommet: opt(num({ description: "bulle : position du point haut le long de la pièce, 0 = arrière, 1 = avant (défaut 0.4)" })),
        sur: opt(str({ description: "bulle : pièce support (ex. coque) — la verrière ÉPOUSE sa surface (peau gonflée de quelques %, découpée par l'ellipsoïde de la zone : centre x/y de la zone, base zone.z[0], demi-hauteur zone.z[1] − zone.z[0]). Recommandé : jamais d'œuf posé" })),
      }),
      execute: async (a, api: ToolExecutionApi, context: Context) => {
        const cwd = (await api.agent(context)).cwd ?? process.cwd();
        try {
          return { output: await host.generatePiece(Number(api.conversationId), a as GenererArgs, cwd) };
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
      },
    }),
    defineTool({
      name: "ebaucher",
      description:
        "Après mesurer_references (vues de dessus, de côté ET de face) : le code découpe les silhouettes en volumes et " +
        "génère d'un coup une ébauche LISSE complète — coque (loft, section de la vue de face), caissons latéraux, nacelles " +
        "rondes (propulseurs), ailes, panneaux de bout d'aile, dos et dérive, tubes (canons, antennes) —, construit chaque " +
        "pièce, l'assemble (pièces d'un côté placées en miroir) avec une couleur unie distincte par pièce (sans texture) et compare aux " +
        "références. Point de départ recommandé : ensuite, ajoute ce qui manque (verrière en « bulle », train…) et " +
        "corrige les pièces avec generer_piece ou en éditant leur .sculta.",
      parameters: obj({
        remplacer: opt(bool({ description: "true : retire de l'assemblage les pièces qui ne viennent pas de l'ébauche (défaut false : on les garde)" })),
      }),
      execute: async (a, api: ToolExecutionApi, context: Context) => {
        const cwd = (await api.agent(context)).cwd ?? process.cwd();
        try {
          return { output: await host.ebaucher(Number(api.conversationId), a, cwd) };
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
      },
    }),
    defineTool({
      name: "comparer_reference",
      description:
        "Compare la silhouette du modèle aux références (mesurer_references) vue par vue, en projection orthographique : " +
        "recouvrement (IoU, 1 = identique), tailles, et écarts de profil en mètres aux positions du modèle (repère glTF). " +
        "Te montre la planche référence | modèle | superposition (rouge : manque au modèle, cyan : en trop). " +
        "Sans fichier : l'assemblage actuel (ou la dernière version proposée).",
      parameters: obj({
        fichier: opt(str({ description: "Un .glb de ton dossier à comparer (ex. une pièce en cours, game/assets/models/x.glb)" })),
      }),
      execute: async (a, api: ToolExecutionApi, context: Context) => {
        const cwd = (await api.agent(context)).cwd ?? process.cwd();
        try {
          return { output: await host.compareReference(Number(api.conversationId), a, cwd) };
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
      },
    }),
    defineTool({
      name: "creer_tache_atelier",
      description:
        "Crée un ticket dans l'usine d'assets de cet atelier. Statut « pret » seulement s'il est autonome : pièce ciblée, dimensions en mètres, " +
        "couleur unie distincte et critères vérifiables (le code refuse un ticket « pret » incomplet). Un ticket « test_humain » part directement à l'humain.",
      parameters: obj({
        titre: str({ description: "Titre court du ticket (≤ 70 car.)" }),
        type: opt(oneOf(ATELIER_TASK_TYPES)),
        piece: str({ description: "Pièce ciblée (ex. coque, aile, propulseur, train_avant, verriere) ou « assemblage »" }),
        description: str({ description: "Forme attendue, dimensions en mètres, raccords, couleur unie distincte (sans texture sauf type texture)" }),
        dimensions: opt(str({ description: "Dimensions cibles en mètres (ex. 4 × 1.2 × 0.3 m)" })),
        couleur: opt(str({ description: "Couleur unie imposée (#rrggbb)" })),
        criteres: opt(arr(str(), { description: "Critères vérifiables pour le relecteur visuel (obligatoires pour passer « pret »)" })),
        dependances: opt(arr(str(), { description: "IDs de tickets préalables (ex. AT-1)" })),
        priorite: opt(int({ minimum: 1, maximum: 3, description: "1 = urgent, 2 = normal, 3 = bas" })),
        reflexion: opt(oneOf(["low", "medium", "high"] as const)),
        statut: opt(oneOf(["brouillon", "pret"] as const, { description: "Défaut : pret (part dès qu'un ouvrier 3D est libre)" })),
        demande_id: opt(str({ description: "Identifiant de la demande d'origine (ex. D-1) ; impose le domaine de l'émetteur" })),
        jalon: opt(str({ description: "Identifiant du jalon cible (ex. J1, J2). Défaut : jalon courant." })),
      }),
      execute: async (a, api: ToolExecutionApi) => {
        if (!host.createAtelierTask) return fail("Usine d'assets indisponible.");
        try {
          return text(await host.createAtelierTask(Number(api.conversationId), a));
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
      },
    }),
    defineTool({
      name: "lister_taches_atelier",
      description: "Liste les tickets de cet atelier (filtrables par statut, type, pièce).",
      parameters: obj({
        statut: opt(str()),
        type: opt(str()),
        piece: opt(str()),
      }),
      replay: "safe",
      execute: async (a, api: ToolExecutionApi) => {
        if (!host.listAtelierTasks) return fail("Usine d'assets indisponible.");
        try {
          return text(host.listAtelierTasks(Number(api.conversationId), a));
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
      },
    }),
    defineTool({
      name: "lire_tache_atelier",
      description: "Lit un ticket complet de l'atelier (objectif, critères, contrôles, dernier verdict de relecture, erreurs, journal).",
      parameters: obj({ id: str({ description: "Identifiant du ticket (ex. AT-1)" }) }),
      replay: "safe",
      execute: async (a, api: ToolExecutionApi) => {
        if (!host.readAtelierTask) return fail("Usine d'assets indisponible.");
        try {
          return text(host.readAtelierTask(Number(api.conversationId), a.id));
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
      },
    }),
    defineTool({
      name: "modifier_tache_atelier",
      description: "Met à jour ou relance un ticket de l'usine d'assets (qui n'est pas en cours d'exécution).",
      parameters: obj({
        id: str({ description: "Identifiant du ticket (ex. AT-1)" }),
        titre: opt(str()),
        type: opt(oneOf(ATELIER_TASK_TYPES)),
        piece: opt(str()),
        description: opt(str()),
        dimensions: opt(str()),
        couleur: opt(str()),
        criteres: opt(arr(str())),
        dependances: opt(arr(str())),
        priorite: opt(int({ minimum: 1, maximum: 3 })),
        reflexion: opt(oneOf(["low", "medium", "high"] as const)),
        statut: opt(oneOf(["brouillon", "pret", "bloque", "abandonne"] as const)),
        note: opt(str()),
        jalon: opt(nullable(str({ description: "Identifiant du jalon (ex. J1, ou null)" }))),
      }),
      execute: async (a, api: ToolExecutionApi) => {
        if (!host.updateAtelierTaskFromAgent) return fail("Usine d'assets indisponible.");
        try {
          return text(await host.updateAtelierTaskFromAgent(Number(api.conversationId), a));
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
      },
    }),
    defineTool({
      name: "commenter_tache_atelier",
      description: "Ajoute une note ou décision datée au journal d'un ticket de l'atelier.",
      parameters: obj({
        id: str({ description: "Identifiant du ticket (ex. AT-1)" }),
        texte: str({ description: "Décision ou précision à consigner dans le journal" }),
      }),
      execute: async (a, api: ToolExecutionApi) => {
        if (!host.commentAtelierTaskFromAgent) return fail("Usine d'assets indisponible.");
        try {
          return text(await host.commentAtelierTaskFromAgent(Number(api.conversationId), a));
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
      },
    }),
    defineTool({
      name: "definir_conception_atelier",
      description:
        "Enregistre ou met à jour la conception de l'asset dans la mini-usine de cet atelier : brief global (dimensions, style, couleurs unies distinctes, animations, points d'attache) " +
        "et découpage ordonné des éléments à créer (une pièce par élément, critères et dépendances entre pièces). Utilise ensuite soumettre_conception_atelier.",
      parameters: obj({
        resume: opt(str({ description: "Résumé de l'asset et objectif visuel" })),
        dimensions: opt(str({ description: "Dimensions générales en mètres (longueur × envergure × hauteur)" })),
        style: opt(str({ description: "Style géométrique / niveau de détail" })),
        couleurs: opt(str({ description: "Palette de couleurs unies distinctes par pièce (sans texture sauf demande explicite)" })),
        animations: opt(str({ description: "Animations prévues (sinon aucune)" })),
        points: opt(str({ description: "Points d'attache / sockets glTF prévus" })),
        jalons: opt(arr(obj({
          id: opt(str({ description: "Identifiant court (ex. J1, J2). Défaut : auto J1, J2…" })),
          title: str({ description: "Titre du jalon (ex. Structure & silhouette, Détails, Textures & Animations)" }),
          objectif: opt(str({ description: "But visuel de ce jalon" })),
          sortie: opt(arr(str(), { description: "Critères vérifiables à la fin du jalon" })),
        }), { description: "Jalons ordonnés du cycle (ex. J1 Structure, J2 Finitions, J3 Textures/Animations)" })),
        elements: opt(arr(obj({
          piece: str({ description: "Nom court unique de la pièce (ex. coque, aile, verriere, propulseur)" }),
          titre: str({ description: "Titre court de l'élément / futur mini-ticket" }),
          description: str({ description: "Forme, proportions, raccords, couleur unie distincte" }),
          dimensions: opt(str({ description: "Dimensions cibles en mètres" })),
          couleur: opt(str({ description: "Couleur unie #rrggbb ou nom de couleur" })),
          criteres: opt(arr(str(), { description: "Critères vérifiables par le relecteur visuel" })),
          dependances: opt(arr(str(), { description: "Noms des pièces préalables (ex. coque)" })),
          priorite: opt(int({ minimum: 1, maximum: 3 })),
          jalon: opt(str({ description: "Identifiant du jalon auquel rattacher cet élément (ex. J1)" })),
        }), { description: "Découpage complet des pièces/éléments à fabriquer" })),
      }),
      execute: async (a, api: ToolExecutionApi) => {
        if (!host.defineAtelierConception) return fail("Conception de mini-usine indisponible.");
        try {
          return text(await host.defineAtelierConception(Number(api.conversationId), a));
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
      },
    }),
    defineTool({
      name: "inserer_jalon_atelier",
      description:
        "Ajoute un nouveau jalon (J1, J2…) dans cet atelier juste après un jalon donné (par défaut après le jalon en cours). " +
        "Utile en conception, en production ou en nouveau cycle pour organiser la suite par étapes.",
      parameters: obj({
        id: opt(str({ description: "Identifiant court (ex. J3). Laisse vide pour choisir le prochain J<n> disponible." })),
        title: str({ description: "Titre court du jalon" }),
        objectif: opt(str({ description: "Objectif du jalon" })),
        sortie: opt(arr(str(), { description: "Critères de validation humaine du jalon" })),
        afterId: opt(nullable(str({ description: "Insérer juste après cet ID de jalon (null = au début si aucun jalon démarré)" }))),
      }),
      execute: async (a, api: ToolExecutionApi) => {
        if (!host.insertAtelierMilestone) return fail("Gestion des jalons d'atelier indisponible.");
        try {
          return text(await host.insertAtelierMilestone(Number(api.conversationId), a));
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
      },
    }),
    defineTool({
      name: "soumettre_conception_atelier",
      description:
        "Soumet la conception et le découpage des éléments de cet atelier à l'humain pour approbation. " +
        "L'humain valide ou ajuste les éléments dans l'onglet Mini-usine → Conception, puis les mini-tickets partent automatiquement sur les ouvriers libres.",
      parameters: obj({
        note: opt(str({ description: "Courte synthèse soumise à l'humain pour validation" })),
      }),
      execute: async (a, api: ToolExecutionApi) => {
        if (!host.submitAtelierConception) return fail("Conception de mini-usine indisponible.");
        try {
          const msg = await host.submitAtelierConception(Number(api.conversationId), a);
          return { ...text(msg), control: { terminate: true } };
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
      },
    }),
    defineTool({
      name: "transmettre_au_pilote_atelier",
      description:
        "Formalise et transmet au Pilote d'assets la demande recueillie avec l'humain (spécifications, pièces ciblées, critères vérifiables, exemples Three.js éventuels). " +
        "Le Pilote créera la conception/les tickets et lancera les ouvriers.",
      parameters: obj({
        titre: str({ description: "Titre court de la demande formalisée" }),
        resume: str({ description: "Synthèse claire de ce que veut l'humain" }),
        details: str({ description: "Spécifications chiffrées complètes (dimensions m, raccords, palette, keyframes, pivots, critères)" }),
        pieces: opt(arr(str(), { description: "Noms des pièces concernées (ex. coque, aile, assemblage)" })),
        type_suggere: opt(oneOf(ATELIER_TASK_TYPES)),
        criteres: opt(arr(str(), { description: "Critères vérifiables par le Valideur visuel" })),
        exemples_three: opt(arr(str(), { description: "Identifiants d'exemples Three.js consultés (ex. webgl_animation_procedural_pivot)" })),
      }),
      execute: async (a, api: ToolExecutionApi) => {
        if (!host.submitAtelierDemand) return fail("Transmission au Pilote d'assets indisponible.");
        try {
          const msg = await host.submitAtelierDemand(Number(api.conversationId), a);
          return text(msg);
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
      },
    }),
    defineTool({
      name: "capturer_angle_atelier",
      description:
        "Prend une capture Three.js supplémentaire de l'assemblage complet sous un angle sphérique précis (azimuth en degrés autour de Y, élévation -85..85, distance, temps d'animation optionnel en secondes) pour vérifier un détail ou une pose. Toujours pris sur l'assemblage complet (couleurs d'origine pour Modèle 3D & Animations, texturé pour Textures).",
      parameters: obj({
        azimuth: num({ description: "Angle horizontal en degrés (0=face +Z, 90=gauche +X, 180=arrière -Z, -90=droite -X)" }),
        elevation: num({ description: "Élévation en degrés (-85=dessous, 0=horizon, 85=dessus)" }),
        distance: opt(num({ description: "Multiplicateur de distance (défaut 1 ; <1 zoom avant, >1 recul)" })),
        temps_anim: opt(num({ description: "Instant en secondes pour inspecter une animation glTF" })),
        clip: opt(int({ minimum: 0, description: "Index du clip d'animation (défaut 0)" })),
        cible: opt(oneOf(["assemblage"] as const, { description: "Toujours l'assemblage complet (défaut : assemblage)" })),
      }),
      replay: "safe",
      execute: async (a, api: ToolExecutionApi) => {
        if (!host.captureAtelierAngle) return fail("Capture d'angle indisponible.");
        try {
          return { output: await host.captureAtelierAngle(Number(api.conversationId), a) };
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
      },
    }),
    defineTool({
      name: "capturer_video_atelier",
      description:
        "Filme une courte vidéo MP4 (2 à 4 s) de l'assemblage complet Three.js : mode « animation » (joue un clip glTF de 0% à 100%, " +
        "avec vue split 3/4 avant + 3/4 arrière par défaut) ou mode « turntable » (rotation 360° autour du modèle). " +
        "Repli automatique vers planche contact PNG si le modèle actif ne supporte pas la vidéo.",
      parameters: obj({
        mode: opt(oneOf(["animation", "turntable"] as const, { description: "Défaut : animation (ou turntable pour géométrie/texture)" })),
        clip: opt(int({ minimum: 0, description: "Index du clip d'animation (défaut : clip du ticket)" })),
        azimuth: opt(num({ description: "Angle horizontal de départ en degrés (défaut : -35)" })),
        elevation: opt(num({ description: "Élévation en degrés (défaut : 18)" })),
        distance: opt(num({ description: "Multiplicateur de distance (défaut : 1.05 ; <1 zoom avant)" })),
        split: opt(bool({ description: "Mode animation : 3/4 avant + 3/4 arrière côte-à-côte (défaut : true si aucun azimuth précis)" })),
        frames: opt(int({ minimum: 8, maximum: 60, description: "Nombre d'images (défaut : 28)" })),
        fps: opt(int({ minimum: 4, maximum: 20, description: "Cadence en images/s (défaut : 10)" })),
      }),
      replay: "safe",
      execute: async (a, api: ToolExecutionApi) => {
        if (!host.captureAtelierVideo) return fail("Capture vidéo atelier indisponible.");
        try {
          return { output: await host.captureAtelierVideo(Number(api.conversationId), a) };
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
      },
    }),
    defineTool({
      name: "lister_exemples_three",
      description: "Liste la bibliothèque locale d'exemples Three.js r187 (animations, keyframes, blending, pivots glTF, PBR, plus exemples importés).",
      parameters: obj({
        recherche: opt(str({ description: "Mot-clé (ex. mixer, crossfade, pivot, skinning)" })),
        categorie: opt(str({ description: "animation | texture | autre" })),
      }),
      replay: "safe",
      execute: async (a) => {
        if (!host.listThreeExamples) return fail("Bibliothèque Three.js indisponible.");
        try { return text(host.listThreeExamples(a.recherche, a.categorie)); }
        catch (e) { return fail(e instanceof Error ? e.message : String(e)); }
      },
    }),
    defineTool({
      name: "lire_exemple_three",
      description: "Lit le code source complet d'un exemple Three.js de la bibliothèque locale.",
      parameters: obj({ id: str({ description: "Identifiant de l'exemple (ex. webgl_animation_keyframes, webgl_animation_procedural_pivot)" }) }),
      replay: "safe",
      execute: async (a) => {
        if (!host.readThreeExample) return fail("Bibliothèque Three.js indisponible.");
        try { return text(host.readThreeExample(a.id)); }
        catch (e) { return fail(e instanceof Error ? e.message : String(e)); }
      },
    }),
    defineTool({
      name: "lister_bibliotheque_modeles",
      description: "Liste les modèles et assemblages déjà acceptés dans la bibliothèque locale du jeu (assets_utilisateur/bibliotheque/).",
      parameters: obj({ recherche: opt(str({ description: "Filtre sur le nom, le type ou les pièces" })) }),
      replay: "safe",
      execute: async (a) => {
        if (!host.listModelLibrary) return fail("Bibliothèque de modèles indisponible.");
        try { return text(host.listModelLibrary(a.recherche)); }
        catch (e) { return fail(e instanceof Error ? e.message : String(e)); }
      },
    }),
    defineTool({
      name: "lister_bibliotheque_textures",
      description: "Liste les textures PBR raccordables disponibles dans la bibliothèque (intégrées, ajoutées par l'humain, ou déjà produites dans le dépôt) pour les réutiliser ou s'en inspirer.",
      parameters: obj({
        recherche: opt(str({ description: "Mot-clé (nom, matériau, tag, ex. metal, panneaux, carbone, rouille)" })),
        categorie: opt(str({ description: "metal | panneaux | surface | nature | tissu | autre" })),
        source: opt(str({ description: "utilisateur | builtin | jeu" })),
      }),
      replay: "safe",
      execute: async (a) => {
        if (!host.listTextureLibrary) return fail("Bibliothèque de textures indisponible.");
        try { return text(host.listTextureLibrary(a.recherche, a.categorie, a.source)); }
        catch (e) { return fail(e instanceof Error ? e.message : String(e)); }
      },
    }),
    defineTool({
      name: "inspecter_assemblage_atelier",
      description:
        "Inspecte l'assemblage courant en lecture seule : liste les placements réels avec leurs boîtes englobantes monde " +
        "(min/max/centre/taille en mètres), les points d'attache, les effets d'animation et les clips existants.",
      parameters: obj({}),
      replay: "safe",
      execute: async (_a, api: ToolExecutionApi) => {
        if (!host.inspectAtelierAssembly) return fail("Inspection d'assemblage indisponible.");
        try { return text(host.inspectAtelierAssembly(Number(api.conversationId))); }
        catch (e) { return fail(e instanceof Error ? e.message : String(e)); }
      },
    }),
    defineTool({
      name: "definir_animation_atelier",
      description:
        "Outil dédié aux animations glTF : ajoute ou met à jour sans écraser les autres éléments un clip d'animation, " +
        "des points d'attache et/ou des effets visuels animables (cônes, cylindres, sphères, anneaux, plans avec dégradé et ancre). " +
        "Refuse toute cible introuvable et tout clip statique, puis reconstruit le .glb et montre le résultat.",
      parameters: obj({
        points: opt(arr(obj({
          id: str({ description: "Nom du nœud point d'attache" }),
          parent: opt(str({ description: "ID du placement parent" })),
          position: arr(num(), { description: "Position [x, y, z] en mètres (repère assemblage)" }),
          rotation: opt(arr(num(), { description: "Rotation locale [rx, ry, rz] en degrés" })),
          role: opt(str({ description: "Rôle libre (propulsion, feu, contact…)" })),
        }), { description: "Points d'attache à créer ou mettre à jour par id (les autres points restent conservés)" })),
        effets: opt(arr(obj({
          id: str({ description: "Identifiant de l'effet (ciblable dans clip.pistes[].cible)" }),
          forme: str({ description: "cone | cylindre | sphere | anneau | plan" }),
          parent: opt(str({ description: "ID d'un point d'attache ou d'un placement parent" })),
          position: opt(arr(num(), { description: "Position [x, y, z] en mètres (locale si parent=point, sinon monde)" })),
          rotation: opt(arr(num(), { description: "Rotation [rx, ry, rz] en degrés" })),
          dimensions: arr(num(), { description: "Dimensions [largeur_x, hauteur_y, longueur_z] en mètres" }),
          ancre: opt(str({ description: "centre | base_avant (défaut cône/cylindre : vers -Z) | base_arriere | base_bas" })),
          couleur: str({ description: "Couleur base #rrggbb" }),
          couleurFin: opt(str({ description: "Couleur pointe/dégradé #rrggbb" })),
          emission: opt(str({ description: "Émission #rrggbb" })),
          opacite: opt(num({ description: "Opacité 0.05..1 (défaut 0.85)" })),
          visibleAuRepos: opt(bool({ description: "false pour cacher au repos (défaut false)" })),
        }), { description: "Effets d'animation à créer ou mettre à jour par id (les autres effets restent conservés)" })),
        supprimer_effets: opt(arr(str(), { description: "IDs d'effets d'animation à retirer" })),
        clip: opt(obj({
          id: opt(str({ description: "Identifiant court du clip (défaut dérivé du nom)" })),
          nom: str({ description: "Nom exact du clip glTF" }),
          mode: opt(str({ description: "une_fois | boucle | ping_pong | bascule | parametre" })),
          duree: opt(num({ description: "Durée en secondes (> 0.05)" })),
          lissage: opt(str({ description: "linear | smooth | ease_in | ease_out" })),
          description: opt(str({ description: "Description / déclencheur dans le jeu" })),
          pistes: arr(obj({
            cible: str({ description: "ID d'un placement ou d'un effet d'animation existant" }),
            pivot: opt(arr(num(), { description: "Pivot [x, y, z] en mètres" })),
            cles: arr(obj({
              t: num({ description: "Instant normalisé 0..1" }),
              position: opt(arr(num(), { description: "Décalage [x, y, z] en mètres" })),
              rotation: opt(arr(num(), { description: "Rotation [rx, ry, rz] en degrés" })),
              echelle: opt(arr(num(), { description: "Échelle [sx, sy, sz]" })),
              visible: opt(bool({ description: "false pour masquer à cet instant" })),
            })),
          })),
        }, { description: "Clip à ajouter ou remplacer par id/nom sans toucher aux autres clips" })),
      }),
      execute: async (a, api: ToolExecutionApi) => {
        if (!host.defineAtelierAnimation) return fail("Outil d'animation indisponible.");
        try {
          return { output: await host.defineAtelierAnimation(Number(api.conversationId), a as unknown as DefineAnimationArgs) };
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
      },
    }),
    defineTool({
      name: "previsualiser_animation",
      description:
        "Rend une bande multi-instants (ex. 0 %, 25 %, 50 %, 75 %, 100 %) d'un clip d'animation du .glb sous l'angle demandé, " +
        "accompagnée du résumé glTF des canaux animés.",
      parameters: obj({
        clip: opt(str({ description: "Nom, id ou index (0..N-1) du clip ; défaut : clip ciblé par le ticket ou dernier clip" })),
        azimuth: opt(num({ description: "Angle horizontal en degrés (0=+Z face, 180=-Z arrière, 90=+X gauche, -90=-X droite ; défaut 145)" })),
        elevation: opt(num({ description: "Élévation en degrés (-85..85 ; défaut 18)" })),
        distance: opt(num({ description: "Multiplicateur de distance caméra (défaut 1.05 ; <1 zoom)" })),
        temps: opt(arr(num(), { description: "Instants normalisés 0..1 à rendre (défaut [0, 0.25, 0.5, 0.75, 1])" })),
      }),
      replay: "safe",
      execute: async (a, api: ToolExecutionApi) => {
        if (!host.previewAtelierAnimation) return fail("Prévisualisation d'animation indisponible.");
        try {
          return { output: await host.previewAtelierAnimation(Number(api.conversationId), a) };
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
      },
    }),
    defineTool({
      name: "lire_source_piece_atelier",
      description:
        "Lit le script .sculta réel d'une pièce existante de l'atelier (même si elle vit dans une version antérieure), " +
        "avec ses stats glTF et sa boîte monde par placement. Indispensable avant toute retouche pour ne pas deviner la géométrie.",
      parameters: obj({
        piece: str({ description: "Nom exact de la pièce (ex. bande, aile, coque)" }),
        version: opt(int({ minimum: 1, description: "Numéro de version vN spécifique (défaut : version active)" })),
      }),
      replay: "safe",
      execute: async (a, api: ToolExecutionApi) => {
        if (!host.readAtelierPieceSource) return fail("Lecture de source de pièce indisponible.");
        try { return text(host.readAtelierPieceSource(Number(api.conversationId), a)); }
        catch (e) { return fail(e instanceof Error ? e.message : String(e)); }
      },
    }),
    defineTool({
      name: "previsualiser_dans_assemblage",
      description:
        "Construit un assemblage temporaire avec ton .glb candidat en place à la place de l'ancienne version de ta pièce, " +
        "calcule ses chevauchements avec les voisins et te montre le rendu Three.js en place (planche 4 vues ou angle précis).",
      parameters: obj({
        fichier: opt(str({ description: "Chemin du .glb candidat dans ton worktree (défaut : .glb produit pour le ticket)" })),
        azimuth: opt(num({ description: "Angle horizontal en degrés pour une vue ciblée (ex. 25, 145) ; si omis : planche 4 vues" })),
        elevation: opt(num({ description: "Élévation en degrés (défaut 28 si azimuth fourni)" })),
        distance: opt(num({ description: "Multiplicateur de distance caméra (défaut 1)" })),
      }),
      replay: "safe",
      execute: async (a, api: ToolExecutionApi, context: Context) => {
        if (!host.previewPieceInAssembly) return fail("Prévisualisation en assemblage indisponible.");
        const cwd = (await api.agent(context)).cwd ?? process.cwd();
        try { return { output: await host.previewPieceInAssembly(Number(api.conversationId), a, cwd) }; }
        catch (e) { return fail(e instanceof Error ? e.message : String(e)); }
      },
    }),
    defineTool({
      name: "mesurer_chevauchements_atelier",
      description:
        "Mesure précisément en coordonnées monde où une pièce (ou un .glb candidat) chevauche les autres pièces de l'assemblage, " +
        "et quelle proportion de ses triangles est dans le vide (sans voisin) vs en contact.",
      parameters: obj({
        piece: opt(str({ description: "Nom de la pièce (défaut : pièce du ticket)" })),
        fichier: opt(str({ description: "Chemin d'un .glb candidat dans le worktree à substituer dans l'assemblage" })),
      }),
      replay: "safe",
      execute: async (a, api: ToolExecutionApi, context: Context) => {
        if (!host.measureAtelierOverlaps) return fail("Mesure de chevauchements indisponible.");
        const cwd = (await api.agent(context)).cwd ?? process.cwd();
        try { return text(host.measureAtelierOverlaps(Number(api.conversationId), a, cwd)); }
        catch (e) { return fail(e instanceof Error ? e.message : String(e)); }
      },
    }),
  ];
}
