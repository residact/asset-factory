import type { AssetHost } from "./tools.ts";
import { assetAgents } from "./agents.ts";
import { createAgentKit } from "meta-factory/agent-kit";
import { ProductionFactory } from "meta-factory/production";
import type { WorkerReport, Verdict } from "meta-factory/agents";
import { Network, workshops, dispatch } from "meta-factory";
import { assetWorkshop, delegate, progress } from "./atelier-plugin.ts";
import { renderBody } from "meta-factory/tickets";
import { FactoryNode, Mutex } from "meta-factory";
import type { TicketStore } from "meta-factory/tickets";
import { PROVIDER, modelSupportsVideo } from "meta-factory/llm";
import { isVideoPath, MAX_VIDEO_BYTES, buildVideoToolParts, findFfmpeg } from "meta-factory/video";
import { type Thinking, type Manifest, roleMaxTokens } from "meta-factory/config";
import { type AutoCheckReport, type AutoVideoReport, buildAtelierPrefill } from "meta-factory/fiche";
import { run, tail } from "meta-factory/util";
import { readView } from "meta-factory/views";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import {
type AnimationClip, type AnimEasing, type AnimKeyframe, type AnimMode, type AnimTrack,
type AssembleArgs, type Assemblage, type Atelier, type AtelierAgentRole, type AtelierChefDomain,
type AtelierConception, type AtelierConceptionElement, type AtelierDebrief, type AtelierDebriefAnimation, type AtelierDemand, AtelierDoc, ATELIER_DOMAIN_TASK_TYPES,
ATELIER_FACTORY_STATUSES, type AtelierMilestone, type AtelierMilestoneDef, type AtelierMiniFactory, atelierReadinessProblems, type AtelierSnapshot,
ATELIER_STAFF_ROLES, type AtelierStaffConfig, type AtelierStaffRole, type AtelierStaffRoleConfig,
type AtelierTask, type AtelierTaskGate, type AtelierTaskPhase, type AtelierTaskRun, type AtelierTaskStatus,
type AtelierTaskType, type AtelierTimelineEvent, type AtelierUsinePhase, type AtelierVersion,
type CaptureAngleArgs, type CaptureVideoAtelierArgs, type CommentAtelierTaskArgs, type CreateAtelierTaskArgs, type DefineAnimationArgs,
type DefineAtelierConceptionArgs, type DelegateAtelierArgs, domainForAtelierTaskType,
type EffetAncre, type EffetAnime, type EffetForme, type ListAtelierTasksArgs, type MateriauArgs,
type MeasureOverlapsArgs, normalizeAtelierTaskStatus, type Placement, type PlacementArgs, type PointAttache,
type PreviewAnimationArgs, type PreviewInAssemblyArgs, PRINCIPAL, pieceOf, type ProposeArgs, type ReadPieceSourceArgs,
type ReferencesArgs, type CompareArgs, type EbaucherArgs, type GenererArgs, type InsertAtelierMilestoneArgs,
type SubmitAtelierConceptionArgs, type SubmitAtelierDemandArgs, type ToolOutput, type UpdateAtelierTaskArgs,
type AtelierValidationCapture
} from "./atelier.ts";
import { type Comparaison, compareGlb, renderAnimStripGlb, renderCustomAngleGlb, renderGlb, renderMultiAngleGlb, renderVideoGlb, VUES } from "./apercu.ts";
import { listAssets } from "./assets.ts";
import { addModelToLibrary, listModelLibrary, listTextureLibrary, listThreeExamples, readThreeExample } from "./library.ts";
import { bulleSculta, bulleSurSculta, type Contours, exprPiece, loftSculta, plaqueSculta, revolutionSculta, tableau } from "./silhouettes.ts";
import { ebauche } from "./ebauche.ts";
import { assembleGlb, assemblyBox, assemblyTriangles, bakeGlbTransform, glbAnimationSummary, glbMaterials, glbStats, hexToLinear, invMat4, mul, quatXYZ, trs, type Reglage, type Vec3 } from "./gltf.ts";
import { buildPrimitiveGlb, csgGlb, simplifyGlbFile, type FormeKind, type FormeParams } from "./sculpt.ts";
import { createHash } from "node:crypto";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { type ConversationId, type UserInput } from "@earendil-works/pi-durable";

type Role = "concepteur" | "pilote" | "ouvrier" | "relecteur" | "atelier";
type Report = { fait: string; hypotheses: string[]; incertain: string[]; bloque: string | null };
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
/** Nom de pièce sûr pour un chemin et une clé (« Train avant » → train_avant) ; "" si rien ne reste. */
/**
 * Les contours des vues de référence en script sculta : un prisme par vue (côté : extrudé en X, dessus : en Z,
 * face : en Y), dont l'intersection est la « coque brute » qui a exactement ces silhouettes.
 */
function silhouettesSculta(res: Comparaison): string | null {
  const ccw = (c: number[][]) => (c.reduce((s, p, i) => s + p[0]! * c[(i + 1) % c.length]![1]! - c[(i + 1) % c.length]![0]! * p[1]!, 0) > 0 ? c : [...c].reverse());
  const pts = (c: number[][]) => `[${ccw(c).map((p) => `(${p[0]},${p[1]})`).join(",")}]`;
  const byPlan = new Map<string, { vue: string; contours: number[][][]; taille: number[] }>();
  for (const v of res.vues) {
    const m = v.mesures;
    if (!m?.contours_sculta?.length || !m.plan_sculta || byPlan.has(m.plan_sculta)) continue;
    byPlan.set(m.plan_sculta, { vue: v.vue, contours: m.contours_sculta, taille: m.taille_m });
  }
  if (!byPlan.size) return null;
  const reach = Math.ceil(Math.max(...[...byPlan.values()].flatMap((v) => v.taille)) * 0.6 + 1);
  const prism = (c: number[][][], tail: string) => {
    const one = c.map((k) => `extrude2d(${pts(k)}, -${reach}, ${reach})`);
    return `${one.length > 1 ? `union([${one.join(", ")}])` : one[0]}${tail}`;
  };
  const lines = [
    "# Silhouettes des vues de référence (mesurer_references), en mètres, repère sculta (Z en haut, nez −Y, arrière +Y), centrées.",
    "# Chaque prisme a exactement le contour d'une vue ; leur intersection est la coque brute. Usage : intersecte tes",
    "# volumes arrondis (loft, cylindres…) avec ces prismes pour qu'ils aient la silhouette exacte des images.",
  ];
  const names: string[] = [];
  const xy = byPlan.get("xy"), yz = byPlan.get("yz"), xz = byPlan.get("xz");
  if (xy) { lines.push(`# vue ${xy.vue}`, `_haut = ${prism(xy.contours, "")}`); names.push("_haut"); }
  if (yz) { lines.push(`# vue ${yz.vue}`, `_cote = ${prism(yz.contours, " | rot(90,0,90)")}`); names.push("_cote"); }
  if (xz) { lines.push(`# vue ${xz.vue}`, `_face = ${prism(xz.contours, " | rot(90,0,0)")}`); names.push("_face"); }
  lines.push(`# exemple : coque brute (bloc anguleux, à remplacer par tes pièces) :`, `# brut = ${names.map((n, i) => (i ? `intersect(${n})` : n)).join(" | ")} | mat("coque", color=(0.8,0.8,0.8))`);
  return lines.join("\n") + "\n";
}

function slugPiece(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
}


/** Services fournis par la factory hôte. Aucune importation du projet consommateur. */
export interface AssetIntegration {
  destination: string;
  animation: string;
  compile: string;
  check: string;
  instructions(ticketId: string, animations: string, points: string): string[];
}

export abstract class AssetFactory<M extends Manifest = Manifest> extends ProductionFactory<M, { atelier: {input:number; output:number}; ateliers:number }> {
  protected override buildAgents() {
    const host = this.toolHost();
    return createAgentKit(this.m, host, this.conceptionHost(), this.atelierNode ? assetAgents(this.m, host) : {});
  }
  protected override toolHost(): AssetHost {
    const base = super.toolHost();
    return {
      ...base,
      pilotBoard: cid => base.pilotBoard?.(cid) ?? this.atelierPilotBoardOf(cid),
      maxTokensFor: cid => this.atelierMaxTokensFor(cid) ?? base.maxTokensFor?.(cid),
      proposeVersion: (cid, a, cwd) => this.proposeVersion(cid, a, cwd),
      assembleAtelier: (cid, a, cwd) => this.assembleAtelier(cid, a, cwd),
      measureReferences: (cid, a, cwd) => this.measureReferences(cid, a, cwd),
      compareReference: (cid, a, cwd) => this.compareReference(cid, a, cwd),
      generatePiece: (cid, a, cwd) => this.generatePiece(cid, a, cwd),
      ebaucher: (cid, a, cwd) => this.ebaucher(cid, a, cwd),
      onAtelierTurnEnd: (cid) => this.onAtelierTurnEnd(cid),
      createAtelierTask: (cid, a) => this.createAtelierTaskFromAgent(cid, a),
      listAtelierTasks: (cid, a) => this.listAtelierTasksForAgent(cid, a),
      readAtelierTask: (cid, tid) => this.readAtelierTaskForAgent(cid, tid),
      updateAtelierTaskFromAgent: (cid, a) => this.updateAtelierTaskFromAgent(cid, a),
      commentAtelierTaskFromAgent: (cid, a) => this.commentAtelierTaskFromAgent(cid, a),
      defineAtelierConception: (cid, a) => this.defineAtelierConceptionFromAgent(cid, a),
      submitAtelierConception: (cid, a) => this.submitAtelierConceptionFromAgent(cid, a),
      insertAtelierMilestone: (cid, a) => this.insertAtelierMilestoneFromAgent(cid, a),
      submitAtelierDemand: (cid, a) => this.submitAtelierDemandFromAgent(cid, a),
      captureAtelierAngle: (cid, a) => this.captureAtelierAngle(cid, a),
      captureAtelierVideo: (cid, a) => this.captureAtelierVideo(cid, a),
      inspectAtelierAssembly: (cid) => this.inspectAtelierAssembly(cid),
      readAtelierPieceSource: (cid, a) => this.readAtelierPieceSource(cid, a),
      previewPieceInAssembly: (cid, a, cwd) => this.previewPieceInAssembly(cid, a, cwd),
      measureAtelierOverlaps: (cid, a, cwd) => this.measureAtelierOverlaps(cid, a, cwd),
      defineAtelierAnimation: (cid, a) => this.defineAtelierAnimation(cid, a),
      previewAtelierAnimation: (cid, a) => this.previewAtelierAnimation(cid, a),
      listThreeExamples: (q, cat) => this.listThreeExamplesForAgent(q, cat),
      readThreeExample: (id) => this.readThreeExampleForAgent(id),
      listModelLibrary: (q) => this.listModelLibraryForAgent(q),
      listTextureLibrary: (q, cat, src) => this.listTextureLibraryForAgent(q, cat, src),
      delegateAtelierFromPilot: this.atelierNode && ((a, id) => this.request(this.atelierNode!.address, delegate, a, id)),
      listAteliersForPilot: this.atelierNode && (id => this.request(this.atelierNode!.address, progress, null, id)),
    };
  }
  protected readonly assetIntegration: AssetIntegration = {
    destination: "le répertoire de ressources du projet",
    animation: "selon les conventions du projet",
    compile: "reconstruis la ressource",
    check: "les contrôles du projet passent",
    instructions: (ticket, animations, points) => [
      `Lis le ticket ${ticket} et les contrats du projet. Planifie son intégration.`,
      `Vérifie les animations (${animations || "aucune"}) et points d'attache (${points || "aucun"}).`,
      "Demande à l’humain de trancher toute ambiguïté.",
    ],
  };

  readonly atelierNode?: FactoryNode;
  private dispatchCycle = 0;

  constructor(m: M, tickets: TicketStore,
    options: { network?: Network; address?: string; atelier?: boolean } = {}) {
    const network = options.network ?? new Network();
    super(m, tickets, { ...options, network });
    if (options.atelier !== false) {
      const node = this.atelierNode = new FactoryNode(this.address + "/atelier", network);
      node.use(workshops(() => [...this.ateliers.values()].map(a => assetWorkshop(a,
        task => this.startAtelierTask(a, task),
        async (task, problems) => {
          task.status = "brouillon";
          task.updatedAt = Date.now();
          task.journal.push({ at: Date.now(), by: "usine", text: `pas prêt : ${problems.join(" ; ")}` });
          this.atelierLog(a, "ticket", "warn", `${task.id} repassé en brouillon : ${problems.join(" ; ")}`, task.id);
          await this.saveAtelier(a);
          void this.tellAtelierChef(a, `incomplet:${task.id}:${task.updatedAt}`,
            `${task.id} était « pret » mais la factory d'assets l'a refusé :\n- ${problems.join("\n- ")}\nCorrige-le (modifier_tache_atelier) puis repasse-le « pret ».`, "pilote");
        }))));
      node.handle(delegate, args => this.delegateAtelierFromPilot(args));
      node.handle(progress, () => this.listAteliersForPilot());
    }
  }
  protected async restoreChildren() {
    const at = this.atelierNode ? await this.harness.snapshot(AtelierDoc, ctx) : undefined;
    for (const a of Object.values(at?.items ?? {})) this.ateliers.set(a.id, clone(a));
    this.atelierNext = at?.next ?? 1;
    this.registerStaffModels();
    // Un atelier resté en préparation (arrêt pendant le worktree) n'a pas d'agent : il est fermé.
    for (const a of this.ateliers.values()) if (a.statut === "preparation") { a.statut = "abandonne"; await this.saveAtelier(a); }
    // Agents d'atelier en cours : outils, consignes et réglage du rôle atelier à jour pour le Pilote et les 3 Chefs.
    for (const a of this.ateliers.values()) {
      if (a.statut === "en_cours" && this.pruneShadowAssemblagePiece(a)) {
        await this.rebuildAssemblage(a).catch(() => {});
        await this.saveAtelier(a);
        this.atelierLog(a, "assemblage", "info", "placement fantôme « assemblage » nettoyé pour préserver les animations");
      }
      if (a.statut !== "en_cours") continue;
      for (const { domain, cid } of this.atelierChefEntries(a)) {
        const c = await this.harness.conversation(cid as ConversationId, ctx).catch(() => null);
        const spec = { type: "asset", atelier: true, atelierDomain: domain };
        const staffRole = this.staffRoleForAtelierAgent(domain);
        const cfg = this.resolveAtelierRoleConfig(a, staffRole);
        await c?.configure({
          model: { provider: cfg.provider, modelId: cfg.model },
          thinkingLevel: cfg.thinking,
          extensions: this.kit.extensions,
          tools: this.kit.toolsFor("atelier", spec),
          instructions: this.kit.instructions("atelier", spec),
          compaction: this.kit.pilotCompaction(),
        }, ctx);
      }
      // Images de la discussion dans sa copie de travail (les anciens ateliers ne les y avaient pas).
      if (a.images) this.syncReferenceImages(a);
      else void this.backfillAtelierImages(a).then(() => this.syncReferenceImages(a)).catch(() => {});
    }
  }
  protected async recoverChildren() {
    // Tâches de sous-factory restées actives après arrêt brutal : repassent en « pret ».
    for (const a of this.ateliers.values()) {
      let changed = false;
      for (const task of a.usine?.tasks ?? []) {
        const norm = normalizeAtelierTaskStatus(task.status);
        if (norm !== task.status) {
          task.status = norm;
          changed = true;
        }
        if (ATELIER_FACTORY_STATUSES.includes(task.status)) {
          const runRec = this.currentAtelierTaskRun(task);
          if (runRec && runRec.status === "running") {
            runRec.status = "aborted";
            runRec.failedPhase = task.phase ?? "preparation";
            runRec.phase = "echec";
            runRec.error = "interrompu par redémarrage";
            runRec.endedAt = Date.now();
          }
          task.status = "pret";
          task.phase = null;
          task.review = null;
          task.updatedAt = Date.now();
          task.journal.push({ at: Date.now(), by: "usine", text: "repris après redémarrage" });
          this.atelierLog(a, "run", "warn", `${task.id} repris après redémarrage`, task.id);
          changed = true;
        }
      }
      if (changed) await this.saveAtelier(a);
    }
  }
  protected closeChildren() { this.atelierNode?.disconnect(); }
  protected childActivity() {
      const activeAtelierTasks = [...this.ateliers.values()]
        .flatMap((a) => a.usine?.tasks ?? [])
        .filter((t) => t.status === "en_cours" || t.status === "verification" || t.status === "revue");
    return activeAtelierTasks.length;
  }
  protected async dispatchChildren(free: number) {
      if (this.closing) return;
      if (this.atelierNode) {
        await this.request(this.atelierNode.address, dispatch, Math.max(0, free), `dispatch:${++this.dispatchCycle}`);
      }
  }
  protected childModels(roles: Record<string, { provider?: string; model: string; maxTokens?: number }>) {
    for (const a of this.ateliers.values()) {
      if (!a.usine?.staff?.roles) continue;
      for (const role of ATELIER_STAFF_ROLES) roles[a.id + "/" + role] = this.resolveAtelierRoleConfig(a, role);
    }
  }
  protected async childUsage(roleUsage: (cid: number | null) => Promise<{input:number;output:number}>) {
    const atUsages = await Promise.all([...this.ateliers.values()].flatMap((a) =>
      this.atelierChefEntries(a).map((e) => roleUsage(e.cid)),
    ));
    const atelierUsage = atUsages.reduce((a, u) => ({ input: a.input + u.input, output: a.output + u.output }), { input: 0, output: 0 });
    return { atelier: atelierUsage, ateliers: this.ateliers.size };
  }
  protected async configureChildren() {
    for (const a of this.ateliers.values()) {
      if (a.statut !== "en_cours") continue;
      for (const e of this.atelierChefEntries(a)) {
        const sr = this.staffRoleForAtelierAgent(e.domain);
        const cfg = this.resolveAtelierRoleConfig(a, sr);
        const c = await this.harness.conversation(e.cid as ConversationId, ctx);
        await c?.configure({ model: { provider: cfg.provider, modelId: cfg.model }, thinkingLevel: cfg.thinking }, ctx);
      }
    }
  }
  protected roleFallbacks(): [string,string][] { return [...super.roleFallbacks(), ["atelier","ouvrier"]]; }
  protected async childReport(cid: number, report: WorkerReport) {
      const at = this.atelierTaskOfConversation(cid);
      if (at && at.kind === "worker") {
        at.task.journal.push({ at: Date.now(), by: "ouvrier", text: `rapport : ${report.fait}` });
        at.task.updatedAt = Date.now();
        await this.saveAtelier(at.a);
        this.event(null, "atelier", report.bloque ? "warn" : "info", `${at.a.id}/${at.task.id} : rapport de l'ouvrier${report.bloque ? " (bloqué)" : ""}`);
      }
  }
  protected async childVerdict(cid: number, v: Verdict) {
    const at = this.atelierTaskOfConversation(cid);
    if (at && at.kind === "review" && at.task.review) {
      Object.assign(at.task.review, { status: "done", verdict: v.verdict, points: v.points, summary: v.resume });
      at.task.journal.push({ at: Date.now(), by: "relecteur", text: `${v.verdict} : ${v.resume}` });
      at.task.updatedAt = Date.now();
      await this.saveAtelier(at.a);
    }
  }
  protected ateliers = new Map<string, Atelier>();
  protected atelierNext = 1;
  protected atelierRetryBaseMs = 3_000;
  protected atelierLocks = new Map<string, Mutex>();
  protected drivingAtelier = new Set<string>();

  protected atelierTaskOfConversation(cid: number): { a: Atelier; task: AtelierTask; kind: "worker" | "review" } | undefined {
    for (const a of this.ateliers.values()) {
      for (const task of a.usine?.tasks ?? []) {
        if (task.workerConversationId === cid) return { a, task, kind: "worker" };
        if (task.review?.conversationId === cid) return { a, task, kind: "review" };
      }
    }
    return undefined;
  }

  // ================================================================ atelier d'assets

  listAteliers(): Atelier[] {
    return [...this.ateliers.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  getAtelier(id: string): Atelier {
    const a = this.ateliers.get(id);
    if (!a) throw new Error(`Atelier introuvable : ${id}`);
    return a;
  }

  protected async saveAtelier(a: Atelier) {
    a.updatedAt = Date.now();
    this.ateliers.set(a.id, a);
    await this.harness.commit(async (tx) => {
      const d = await tx.doc(AtelierDoc);
      d.items[a.id] = clone(a);
      d.next = Math.max(d.next, this.atelierNext);
    }, ctx);
    this.emitChanged();
  }

  /** Ouvre un atelier : copie de travail du jeu, agent « asset » en conversation avec l'humain, premier message. */
  async createAtelier(o: {
    titre: string;
    description: string;
    kind: string;
    cible?: string | null;
    usage?: string;
    images?: string[];
    deleguePar?: "humain" | "pilote";
    sourceTicketId?: string | null;
    initialTasks?: { titre: string; piece: string; description: string; criteres?: string[]; dependances?: string[]; priorite?: number }[];
  }) {
    if (!this.atelierNode) throw new Error("Plugin atelier désactivé");
    if (!o.titre.trim() || !o.description.trim()) throw new Error("Titre et description obligatoires");
    if (o.cible && !existsSync(join(this.m.root, o.cible))) throw new Error(`Asset introuvable : ${o.cible}`);
    const id = `A-${this.atelierNext++}`;
    const now = Date.now();
    const a: Atelier = {
      id, titre: o.titre.trim(), description: o.description.trim(), kind: o.kind || "modele", cible: o.cible ?? null, usage: (o.usage ?? "").trim(),
      statut: "preparation", conversationId: 0, worktree: "", versions: [], ticketId: null, createdAt: now, updatedAt: now,
      images: [...(o.images ?? [])],
      ...(o.deleguePar ? { deleguePar: o.deleguePar } : {}),
      ...(o.sourceTicketId ? { sourceTicketId: o.sourceTicketId } : {}),
    };
    const hasInitialTasks = (o.initialTasks ?? []).length > 0;
    const u = this.usineOf(a);
    u.phase = hasInitialTasks ? "production" : "conception";
    u.timeline = [];
    const mappedElements: AtelierConceptionElement[] = [];
    const pieceToTid = new Map<string, string>();
    for (const t of o.initialTasks ?? []) {
      const piece = slugPiece(t.piece);
      if (!t.titre.trim() || !piece) continue;
      const tid = `AT-${u.nextTask++}`;
      pieceToTid.set(piece, tid);
      const deps = (t.dependances ?? []).map((x) => x.trim()).filter(Boolean);
      mappedElements.push({
        piece,
        titre: t.titre.trim(),
        description: t.description.trim(),
        criteres: (t.criteres ?? []).map((x) => x.trim()).filter(Boolean),
        dependances: deps,
        priorite: Math.max(1, Math.min(3, Math.round(t.priorite ?? 2))),
      });
      u.tasks.push({
        id: tid,
        title: t.titre.trim(),
        piece,
        description: t.description.trim(),
        criteres: (t.criteres ?? []).map((x) => x.trim()).filter(Boolean),
        depends: deps.map((x) => x.toUpperCase()),
        priority: Math.max(1, Math.min(3, Math.round(t.priorite ?? 2))),
        status: "pret",
        phase: null,
        failedPhase: null,
        phaseTimes: {},
        gates: [],
        apercu: null,
        runs: [],
        attempts: 0,
        maxAttempts: this.m.factory.maxAttempts,
        workerConversationId: null,
        review: null,
        producedVersion: null,
        snapshotId: null,
        feedback: null,
        error: null,
        images: [...(o.images ?? [])],
        journal: [{ at: now, by: o.deleguePar ?? "humain", text: `mini-ticket créé (${tid})` }],
        createdBy: o.deleguePar ?? "humain",
        createdAt: now,
        updatedAt: now,
        startedAt: null,
        endedAt: null,
      });
    }
    u.conception = {
      statut: hasInitialTasks ? "approuvee" : "brouillon",
      resume: a.description,
      dimensions: "",
      style: "",
      couleurs: "Couleur unie distincte par pièce (aucune texture sans demande explicite)",
      animations: "",
      points: "",
      elements: mappedElements,
      noteValidation: null,
      updatedAt: now,
      approvedAt: hasInitialTasks ? now : null,
    };
    this.atelierLog(
      a,
      "atelier",
      "info",
      hasInitialTasks
        ? `atelier ouvert avec ${u.tasks.length} mini-ticket(s) prêt(s) (${o.deleguePar ?? "humain"})`
        : "atelier ouvert en phase de conception",
    );
    await this.saveAtelier(a);
    this.event(null, "atelier", "info", `atelier ${id} ouvert : ${a.titre} (${o.deleguePar === "pilote" ? "délégué par le pilote" : "préparation de la copie de travail"})`);
    // La préparation du worktree prend du temps : en arrière-plan.
    void (async () => {
      try {
        a.worktree = await this.git.prepareWorktree(id, await this.git.head(), true);
        const modeleCfg = this.resolveAtelierRoleConfig(a, "chef_modele");
        await this.newConversation({
          role: "atelier", spec: { type: "asset", atelier: true, atelierDomain: "modele" },
          title: `Atelier ${id} (Chef Modèle 3D) : ${a.titre}`, ticketId: null, cwd: a.worktree,
          provider: modeleCfg.provider, model: modeleCfg.model, thinking: modeleCfg.thinking,
          attach: (cid) => {
            a.conversationId = cid;
            a.chefs = { ...(a.chefs ?? {}), modele: cid };
          },
        });
        const piloteCfg = this.resolveAtelierRoleConfig(a, "pilote");
        await this.newConversation({
          role: "atelier", spec: { type: "asset", atelier: true, atelierDomain: "pilote" },
          title: `Atelier ${id} (Pilote) : ${a.titre}`, ticketId: null, cwd: a.worktree,
          provider: piloteCfg.provider, model: piloteCfg.model, thinking: piloteCfg.thinking,
          attach: (cid) => {
            a.pilotConversationId = cid;
          },
        });
        a.statut = "en_cours";
        await this.saveAtelier(a);
        const src = a.cible ? this.sourceOf(a.cible) : null;
        const taskNote = a.usine?.tasks.length
          ? `\n\nLa sous-factory a déjà ${a.usine.tasks.length} ticket(s) prêt(s) (${a.usine.tasks.map((t) => `${t.id}:${t.piece}`).join(", ")}) qui partent sur les ouvriers libres ; coordonne la suite et crée les tickets d'assemblage / test_humain quand les pièces sont prêtes.`
          : `\nTu es le PILOTE de la factory d'assets (${a.worktree}) : tu ne modifies jamais les fichiers du modèle directement. Pour un asset multi-pièces, définis d'abord le découpage des pièces avec definir_conception_atelier puis appelle soumettre_conception_atelier pour validation humaine et lancement des ouvriers 3D. Tu peux aussi recevoir des demandes formalisées des 3 Chefs (Modèle 3D, Textures, Animations).`;
        const head =
          `Atelier ${id} — ${a.cible ? `MODIFIER l'asset existant ${a.cible}${src ? ` (source : ${src})` : ""}` : `CRÉER un nouvel asset (${a.kind})`} : « ${a.titre} »` +
          (a.deleguePar === "pilote" ? ` (délégué par le pilote${a.sourceTicketId ? ` pour ${a.sourceTicketId}` : ""}).\n\n` : ".\n\n") +
          `Demande :\n${a.description}\n\n` +
          (a.usage ? `Usage prévu : ${a.usage}\n\n` : "") +
          taskNote +
          this.referencesNote(a);
        a.imagesAnnoncees = this.syncReferenceImages(a).length;
        await this.saveAtelier(a);
        void this.tick();
        const c = await this.conversation(a.pilotConversationId!);
        await c.submit({
          type: "input",
          content: o.images?.length ? await this.withMedia(head, o.images, { supportsVideo: this.conversationSupportsVideo(a.pilotConversationId!) }) : head,
          requestId: `atelier:${id}:debut`,
          whenBusy: "followUp",
        }, ctx);
      } catch (e) {
        a.statut = "abandonne";
        await this.saveAtelier(a);
        this.event(null, "atelier", "error", `atelier ${id} : ${e instanceof Error ? e.message : String(e)}`);
      }
    })();
    return a;
  }

  /** Source probable d'un asset (ex. game/assets/models/x.glb → game/assets/sculta/x.sculta). */
  protected sourceOf(path: string): string | null {
    const name = basename(path).replace(/\.[^.]+$/, "");
    for (const cand of [`game/assets/sculta/${name}.sculta`, path.replace(/\.[^.]+$/, ".sculta")]) if (existsSync(join(this.m.root, cand))) return cand;
    return null;
  }

  async messageAtelier(
    id: string,
    text: string,
    images: string[] = [],
    opts?: { cible?: "assemblage" | "piece"; piece?: string; captureContexts?: { image: string; vue: string }[]; chef?: AtelierAgentRole },
  ) {
    const a = this.getAtelier(id);
    if (a.statut !== "en_cours") throw new Error(`Atelier ${id} : ${a.statut === "preparation" ? "encore en préparation" : "fermé"}`);
    const domain: AtelierAgentRole = opts?.chef ?? "modele";
    const cid = await this.ensureAtelierChef(a, domain);
    if (a.versions.length > 0) {
      await this.createAtelierSnapshot(id, { source: "auto", label: "Avant demande à l'agent" });
    }
    const imgOnly = images.filter((p) => !isVideoPath(p));
    const vidOnly = images.filter((p) => isVideoPath(p));
    const body = text || (vidOnly.length && !imgOnly.length ? "(voir la vidéo jointe)" : "(voir les images)");
    let scopeHead = "";
    if (domain === "pilote") {
      scopeHead = `[Rôle : PILOTE D'ASSETS — coordonne la conception et découpe/ajuste les tickets pour les ouvriers 3D sans toucher directement au modèle.]\n\n`;
    } else if (domain === "texture") {
      if (opts?.cible === "piece" && opts.piece) {
        const targetPiece = slugPiece(opts.piece) || opts.piece;
        scopeHead = `[Domaine : Chef TEXTURES (consultatif) · Pièce « ${targetPiece} » — recueille le besoin de matériaux/textures et formalise la demande au Pilote via transmettre_au_pilote_atelier.]\n\n`;
      } else {
        scopeHead = `[Domaine : Chef TEXTURES (consultatif) — recueille les spécifications PBR/textures/UV et transmets-les au Pilote via transmettre_au_pilote_atelier.]\n\n`;
      }
    } else if (domain === "animation") {
      scopeHead = `[Domaine : Chef ANIMATIONS (consultatif) — consulte au besoin les exemples Three.js locaux (lister_exemples_three / lire_exemple_three), recueille les clips/pivots/points et transmets au Pilote via transmettre_au_pilote_atelier.]\n\n`;
    } else if (opts?.cible === "piece" && opts.piece) {
      const targetPiece = slugPiece(opts.piece) || opts.piece;
      const v = this.pieceVersion(a, targetPiece);
      scopeHead = `[Domaine : Chef MODÈLE 3D (consultatif) · Pièce « ${targetPiece} » (v${v?.n ?? "?"}, fichier ${v?.fichier ?? "?"}) — analyse la demande sur cette pièce et transmets la spécification géométrique au Pilote via transmettre_au_pilote_atelier.]\n\n`;
    } else if (opts?.cible === "assemblage") {
      scopeHead = `[Domaine : Chef MODÈLE 3D (consultatif) · Assemblage complet — recueille les besoins de géométrie/placements (couleurs unies uniquement) et transmets-les au Pilote via transmettre_au_pilote_atelier.]\n\n`;
    }
    let head = `${scopeHead}Retour de l'humain : ${body}`;
    if (a.lastRollback) {
      const rb = a.lastRollback;
      head +=
        `\n\nL'humain a restauré le snapshot ${rb.snapId} (« ${rb.label} »). Repars IMPÉRATIVEMENT de cet état exact ` +
        `(versions de pièces, placements, matières/textures, animations) et ne réutilise pas les versions ultérieures rejetées.` +
        (domain === "modele" && rb.sources?.length ? `\nSources .sculta de l'état restauré (copies figées) :\n${rb.sources.map((s) => `- ${s}`).join("\n")}` : "");
      a.lastRollback = null;
      await this.saveAtelier(a);
    }
    const descOpts = { includeUnplaced: domain === "modele" || domain === "pilote", includeMaterials: domain !== "animation" };
    if (a.assemblage?.parHumain) {
      head += `\n\nL'humain a modifié l'assemblage dans l'interface (repars de cet état, ne l'écrase pas) :\n${this.describeAssemblage(a, descOpts)}`;
      a.assemblage.parHumain = false;
      await this.saveAtelier(a);
    } else if (a.assemblage && (opts?.cible === "assemblage" || domain !== "modele")) {
      head += `\n\nÉtat actuel de l'assemblage :\n${this.describeAssemblage(a, descOpts)}`;
    }
    // Images pas encore signalées à l'agent (nouvelles, ou d'avant la copie dans son dossier) : leurs chemins chez lui.
    if (images.length) a.images = [...(a.images ?? []), ...images];
    const synced = this.syncReferenceImages(a);
    if (synced.length > (a.imagesAnnoncees ?? 0)) {
      head += this.referencesNote(a, synced.slice(a.imagesAnnoncees ?? 0), "retouche");
      a.imagesAnnoncees = synced.length;
    }
    if (images.length) {
      if (imgOnly.length) {
        const ctxLines = (opts?.captureContexts ?? [])
          .filter((c) => c?.vue && c?.image)
          .map((c) => `- .cache/references/${basename(c.image)} : ${c.vue}`);
        head +=
          `\n\nConsignes visuelles STRICTES sur ${imgOnly.length > 1 ? "les images jointes" : "l'image jointe"} :\n` +
          (ctxLines.length ? `Angle de vue et repère de caméra :\n${ctxLines.join("\n")}\n` : "") +
          `1. Examine attentivement ce qui est dessiné ou annoté (zones encadrées/entourées, traits, flèches, croquis, numéros 1, 2, 3…).\n` +
          `2. Décris d'abord brièvement dans ta réflexion/réponse ce que tu vois sur chaque zone ou numéro (position, orientation, proportions par rapport aux pièces voisines).\n` +
          `3. Suis exactement le plan et la forme dessinés par l'humain : son tracé prime sur les anciennes vues de référence pour la zone concernée.\n` +
          `4. Après modification, rends le modèle sous le même angle que la capture et vérifie point par point que chaque tracé/numéro est respecté avant de proposer.`;
      }
      if (vidOnly.length) {
        head +=
          `\n\nConsignes STRICTES sur ${vidOnly.length > 1 ? "les vidéos jointes" : "la vidéo jointe"} (${vidOnly.map((v) => basename(v)).join(", ")}) :\n` +
          `- Observe attentivement le mouvement, le timing, les déformations et les défauts signalés tout au long de la séquence.\n` +
          `- Transcris ces observations temporelles avec précision dans la spécification envoyée au Pilote / aux ouvriers.`;
      }
    }
    a.updatedAt = Date.now();
    await this.saveAtelier(a);
    await this.submitAtelierConversation(
      a,
      cid,
      domain,
      images.length ? await this.withMedia(head, images, { supportsVideo: this.conversationSupportsVideo(cid) }) : head,
      `atelier:${id}:${domain}:${Date.now()}`,
    );
  }

  protected atelierLock(id: string) {
    let lock = this.atelierLocks.get(id);
    if (!lock) this.atelierLocks.set(id, (lock = new Mutex()));
    return lock;
  }

  protected async checkScultaContacts(srcAbs: string, cwd: string, allowSeparate = false): Promise<{ multi: string[] }> {
    const sculta = `"${process.env.USINE_SCULTA ?? join(this.m.usine, "factory/node_modules/.bin/sculta")}"`;
    const ev = await run(`${sculta} eval --scene --json "${srcAbs}"`, { cwd, timeoutMs: 60_000 });
    let info: Record<string, { components?: number }> = {};
    try { info = JSON.parse(ev.out.slice(ev.out.indexOf("{"))).parts ?? {}; } catch { /* sortie illisible */ }
    const parts = Object.keys(info);
    const multi = Object.entries(info).filter(([, v]) => (v.components ?? 1) > 1).map(([k, v]) => `${k} (${v.components})`);
    if (allowSeparate || parts.length <= 1) return { multi };
    const r = await run(`${sculta} lint --scene --critique "${srcAbs}"`, { cwd, timeoutMs: 60_000 });
    const contacts = /^contacts:\s*(.*)$/m.exec(r.out)?.[1] ?? "";
    const links = [...contacts.matchAll(/([\w]+)<->([\w]+)=(INTERSECTING|CONTACT|TOUCHING)/g)];
    const comp = new Map(parts.map((x) => [x, x]));
    const find = (x: string): string => (comp.get(x) === x ? x : find(comp.get(x)!));
    for (const [, x, y] of links) if (comp.has(x!) && comp.has(y!)) comp.set(find(x!), find(y!));
    const groups = new Map<string, string[]>();
    for (const x of parts) groups.set(find(x), [...(groups.get(find(x)) ?? []), x]);
    if (groups.size > 1) {
      const sorted = [...groups.values()].sort((x, y) => y.length - x.length);
      throw new Error(
        `Refusé : pièces flottantes (sans contact avec le reste) : ${sorted.slice(1).map((g) => g.join("+")).join(" ; ")}. ` +
          "Rattache-les (chevauchement léger ou contact), regénère, regarde l'aperçu sous plusieurs angles, puis reproposer. " +
          "Si elles doivent vraiment être séparées, rappelle proposer_version avec pieces_separees=true.",
      );
    }
    return { multi };
  }

  protected requireAtelierWorker(cid: number, actionLabel: string) {
    const chef = this.atelierChefOfConversation(cid);
    if (chef) {
      throw new Error(`${actionLabel} : les Chefs et le Pilote ne modifient pas le modèle directement ; seuls les Ouvriers 3D exécutent les tickets.`);
    }
  }

  /** Appelé par l'outil proposer_version : fige une copie de la version (fichier, source, aperçu) hors de la copie de travail. */
  async proposeVersion(cid: number, p: ProposeArgs, cwd: string): Promise<string> {
    this.requireAtelierWorker(cid, "Proposer une version géométrique");
    const a = this.atelierOfConversation(cid);
    const inside = (rel: string) => {
      const abs = resolve(cwd, rel);
      if (!abs.startsWith(cwd + "/") || !existsSync(abs) || !statSync(abs).isFile()) throw new Error(`Fichier introuvable dans ton dossier : ${rel}`);
      return abs;
    };
    const file = inside(p.fichier);
    const piece = p.piece ? slugPiece(p.piece) : PRINCIPAL;
    if (!piece) throw new Error("Nom de pièce invalide : lettres, chiffres, _ ou - (ex. coque, aile, train_avant).");
    // Contrôles du code : l'agent ne peut pas montrer un rendu périmé ni un modèle aux pièces flottantes.
    if (/\.(glb|gltf)$/i.test(file)) {
      const guess = resolve(cwd, p.apercu ?? `.cache/assets/${basename(file).replace(/\.[^.]+$/, "")}.png`);
      if (!existsSync(guess)) throw new Error("Refusé : aucun aperçu. Lance three_asset, REGARDE l'aperçu (outil read), compare-le à la demande, puis reproposer.");
      if (statSync(guess).mtimeMs + 1500 < statSync(file).mtimeMs)
        throw new Error("Refusé : l'aperçu est plus ancien que le .glb (tu ne l'as pas regardé après ta dernière modification). Régénère-le avec three_asset, regarde-le, puis reproposer.");
    }
    const { multi } = p.source && /\.sculta$/i.test(p.source)
      ? await this.checkScultaContacts(inside(p.source), cwd, !!p.pieces_separees)
      : { multi: [] };
    return this.atelierLock(a.id).lock(async () => {
      const n = a.versions.length + 1;
      const dir = join(this.m.factory.data, "atelier", a.id, `v${n}`);
      mkdirSync(dir, { recursive: true });
      const keep = (abs: string) => {
        const dest = join(dir, basename(abs));
        copyFileSync(abs, dest);
        return relative(this.m.root, dest);
      };
      let apercu: string | null = null;
      const guess = p.apercu ?? (/\.(glb|gltf)$/i.test(file) ? `.cache/assets/${basename(file).replace(/\.[^.]+$/, "")}.png` : null);
      if (guess && existsSync(resolve(cwd, guess))) apercu = keep(inside(guess));
      else if (/\.(png|jpe?g|webp)$/i.test(file)) apercu = null;
      const before = new Set(a.versions.map(pieceOf));
      const v: AtelierVersion = { n, ...(piece !== PRINCIPAL ? { piece } : {}), fichier: keep(file), source: p.source ? keep(inside(p.source)) : null, apercu, note: p.note.trim(), at: Date.now() };
      a.versions.push(v);
      // Deuxième pièce : l'asset devient un assemblage (la première pièce reste à l'origine).
      if (!a.assemblage && before.size && !before.has(piece)) {
        const as = this.assemblageOf(a);
        for (const x of before) as.placements.push({ id: `${x}-1`, piece: x, position: [0, 0, 0], rotation: [0, 0, 0], echelle: [1, 1, 1] });
      }
      if (a.assemblage) await this.rebuildAssemblage(a);
      await this.saveAtelier(a);
      this.event(null, "atelier", "ok", `atelier ${a.id} : version ${n} proposée (pièce ${piece})`);
      const budgetWarn = /\.glb$/i.test(v.fichier) ? this.checkGlbBudget(join(this.m.root, v.fichier)) : null;
      if (budgetWarn) this.event(null, "atelier", "warn", `atelier ${a.id} : ${budgetWarn}`);
      const unplaced = a.assemblage && !a.assemblage.placements.some((x) => x.piece === piece);
      return `Version ${n} de la pièce « ${piece} » montrée à l'humain. Attends son retour.` +
        (budgetWarn ? `\nAvertissement performance : ${budgetWarn} Pense à simplifier ou alléger le maillage.` : "") +
        (unplaced ? `\nLa pièce « ${piece} » n'est pas encore dans l'assemblage : place-la avec assembler (et regarde le rendu) avant de finir ton tour.` : "") +
        (multi.length ? `\nAttention : ces pièces contiennent des morceaux non reliés entre eux : ${multi.join(", ")}. Si ce sont des morceaux flottants, c'est un défaut à corriger à la prochaine version.` : "");
    });
  }

  protected checkGlbBudget(absPath: string): string | null {
    try {
      const st = glbStats(readFileSync(absPath));
      const { maxTriangles, maxGlbKb } = this.m.budgets.assets;
      const msgs: string[] = [];
      if (st.triangles > maxTriangles) msgs.push(`${st.triangles} triangles (budget max ${maxTriangles})`);
      if (st.bytes > maxGlbKb * 1024) msgs.push(`${Math.round(st.bytes / 1024)} Ko (budget max ${maxGlbKb} Ko)`);
      return msgs.length ? `dépassement budget asset (${msgs.join(", ")})` : null;
    } catch { return null; }
  }

  // ---------------------------------------------------------------- bibliothèque de textures d'un atelier

  protected hashes = new Map<string, { mtime: number; size: number; hash: string }>();
  /** Empreinte d'un fichier (gardée tant qu'il ne change pas). */
  protected fileHash(abs: string): string | null {
    try {
      const st = statSync(abs);
      const hit = this.hashes.get(abs);
      if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit.hash;
      const hash = createHash("sha1").update(readFileSync(abs)).digest("hex");
      this.hashes.set(abs, { mtime: st.mtimeMs, size: st.size, hash });
      return hash;
    } catch { return null; }
  }

  /**
   * Ateliers d'avant l'enregistrement des images : retrouve les images que l'humain a jointes à la discussion en
   * comparant leur contenu aux fichiers reçus (pièces jointes, assets_utilisateur).
   */
  protected async backfillAtelierImages(a: Atelier) {
    if (a.images || !a.conversationId) return;
    const conv = await this.harness.conversation(a.conversationId as ConversationId, ctx).catch(() => null);
    if (!conv) return;
    const w = await conv.watch(ctx, { min: 200, max: 400 });
    const wanted: string[] = [];
    try {
      const raw = w.value as unknown as { entries: readonly { model?: readonly { role?: string; content?: unknown }[] }[] };
      for (const e of raw.entries) for (const m of e.model ?? []) {
        if (m.role !== "user" || !Array.isArray(m.content)) continue;
        for (const p of m.content as { type?: string; data?: string }[])
          if (p.type === "image" && p.data) wanted.push(createHash("sha1").update(Buffer.from(p.data, "base64")).digest("hex"));
      }
    } finally {
      await w.stop();
    }
    const byHash = new Map<string, string>();
    for (const dir of [join(this.m.factory.data, "pieces"), join(this.m.root, "assets_utilisateur")]) {
      if (!existsSync(dir)) continue;
      for (const f of readdirSync(dir)) {
        if (!/\.(png|jpe?g|webp)$/i.test(f)) continue;
        const h = this.fileHash(join(dir, f));
        if (h && !byHash.has(h)) byHash.set(h, relative(this.m.root, join(dir, f)));
      }
    }
    a.images = [...new Set(wanted.map((h) => byHash.get(h)).filter((x): x is string => !!x))];
    await this.saveAtelier(a);
    this.event(null, "atelier", "info", `atelier ${a.id} : ${a.images.length} image(s) de la discussion retrouvée(s)`);
  }

  /**
   * Textures proposées pour cet atelier, sans doublon de contenu : d'abord les images envoyées dans la discussion
   * (références et textures de l'asset), puis les textures déjà posées dans l'atelier.
   */
  atelierBibliotheque(a: Atelier): { chemin: string; source: "discussion" | "atelier" }[] {
    const seen = new Set<string>();
    const out: { chemin: string; source: "discussion" | "atelier" }[] = [];
    const add = (rel: string, source: "discussion" | "atelier") => {
      if (!/\.(png|jpe?g)$/i.test(rel)) return;
      const h = this.fileHash(join(this.m.root, rel));
      if (!h || seen.has(h)) return;
      seen.add(h);
      out.push({ chemin: rel, source });
    };
    for (const p of a.images ?? []) add(p, "discussion");
    const dir = join(this.m.factory.data, "atelier", a.id, "textures");
    if (existsSync(dir))
      for (const f of readdirSync(dir).map((x) => ({ x, t: statSync(join(dir, x)).mtimeMs })).sort((p, q) => q.t - p.t))
        add(relative(this.m.root, join(dir, f.x)), "atelier");
    return out;
  }

  protected normalizeUsine(a: Atelier): AtelierMiniFactory {
    const raw = a.usine;
    const defaultPhase: AtelierUsinePhase =
      raw?.phase ?? ((a.versions.length > 0 || (raw?.tasks?.length ?? 0) > 0) ? "production" : "conception");
    const tasks = (raw?.tasks ?? []).map((t) => ({
      ...t,
      type: (t.type ?? "piece") as AtelierTaskType,
      status: normalizeAtelierTaskStatus(t.status),
      assignee: t.assignee ?? (t.type === "test_humain" ? "humain" : "ouvrier"),
    }));
    return {
      paused: raw?.paused ?? false,
      autoSnapshot: raw?.autoSnapshot ?? true,
      autoReview: raw?.autoReview ?? true,
      phase: defaultPhase,
      cycle: raw?.cycle ?? 1,
      cycles: raw?.cycles ?? [],
      milestones: raw?.milestones ?? [],
      conception: raw?.conception
        ? { ...raw.conception, jalons: raw.conception.jalons ?? [] }
        : {
            statut: defaultPhase === "production" ? "approuvee" : defaultPhase === "validation_conception" ? "soumise" : "brouillon",
            resume: a.description,
            dimensions: "",
            style: "",
            couleurs: "Couleur unie distincte par pièce (aucune texture sans demande explicite)",
            animations: "",
            points: "",
            elements: [],
            jalons: [],
            noteValidation: null,
            updatedAt: a.updatedAt,
            approvedAt: defaultPhase === "production" ? a.updatedAt : null,
          },
      timeline: raw?.timeline ?? [],
      staff: raw?.staff,
      demandes: raw?.demandes ?? [],
      nextDemand: raw?.nextDemand ?? 1,
      nextTask: raw?.nextTask ?? 1,
      tasks,
    };
  }

  protected atelierMetrics(a: Atelier) {
    const tasks = a.usine?.tasks ?? [];
    const work = tasks.filter((t) => t.type !== "test_humain");
    const done = work.filter((t) => t.status === "termine");
    const failed = work.filter((t) => t.status === "bloque").length;
    const firstTry = done.filter((t) => t.attempts <= 1).length;
    const durs = done
      .filter((t) => t.startedAt && t.endedAt && t.endedAt >= t.startedAt)
      .map((t) => (t.endedAt! - t.startedAt!) / 60_000)
      .sort((p, q) => p - q);
    const mid = durs.length ? durs[Math.floor(durs.length / 2)]! : null;
    return {
      done: done.length,
      failed,
      firstTryRate: done.length ? firstTry / done.length : null,
      medianMinutes: mid,
      versions: a.versions.length,
      snapshots: a.snapshots?.length ?? 0,
    };
  }

  /** Vue d'un atelier pour l'interface : l'atelier, son usine d'assets, ses métriques, le pool d'ouvriers et l'empreinte courante. */
  atelierView(id: string) {
    const a = this.getAtelier(id);
    if (!a.images && a.conversationId) void this.backfillAtelierImages(a).catch(() => {});
    const usine = this.normalizeUsine(a);
    const isBusy = (t: AtelierTask) => ATELIER_FACTORY_STATUSES.includes(normalizeAtelierTaskStatus(t.status));
    const activeHere = usine.tasks.filter(isBusy).length;
    const activeRuns = this.allRuns().filter((r) => r.status === "running").length;
    const activeAllAtelier = [...this.ateliers.values()].flatMap((x) => x.usine?.tasks ?? []).filter(isBusy).length;
    const ownPar = usine.staff?.parallel && usine.staff.parallel > 0 ? usine.staff.parallel : null;
    const effPar = ownPar ?? this.parallel;
    const freeLocal = ownPar ? Math.max(0, ownPar - activeHere) : Math.max(0, this.parallel - activeRuns - activeAllAtelier);
    const curCycle = usine.cycle ?? 1;
    const rawMs = usine.milestones ?? [];
    const milestonesView = rawMs.map((ms) => {
      const msTasks = usine.tasks.filter((t) => t.milestone === ms.id);
      const work = msTasks.filter((t) => t.type !== "test_humain" && t.status !== "abandonne");
      const done = work.filter((t) => t.status === "termine").length;
      const inFactory = work.filter((t) => ATELIER_FACTORY_STATUSES.includes(normalizeAtelierTaskStatus(t.status))).length;
      const blocked = work.filter((t) => t.status === "bloque").length;
      const pending = work.filter((t) => t.status !== "termine");
      const blocker = ms.status === "valide"
        ? null
        : pending.length
          ? `${pending.length} ticket(s) non terminé(s) (${pending.slice(0, 3).map((t) => t.id).join(", ")})`
          : null;
      const testTask = (ms.testTicketId ? usine.tasks.find((t) => t.id === ms.testTicketId) : null)
        ?? usine.tasks.find((t) => t.milestone === ms.id && t.type === "test_humain")
        ?? null;
      return {
        ...ms,
        done,
        total: work.length,
        inFactory,
        blocked,
        canValidate: ms.status !== "valide" && !blocker,
        readyForSheet: work.length > 0 && !pending.length && ms.status !== "valide",
        testTicketId: testTask?.id ?? ms.testTicketId ?? null,
        autoCheck: ms.autoCheck ?? null,
        prefill: testTask?.prefill ?? null,
        blocker,
      };
    });
    const rawCycles = usine.cycles?.length
      ? usine.cycles
      : [{ n: 1, intent: a.description || usine.conception?.resume || "Création de l'asset", startedAt: a.createdAt, approvedAt: usine.conception?.approvedAt ?? null, validatedAt: a.statut === "valide" ? a.updatedAt : null, ticketId: a.ticketId ?? null }];
    const cyclesView = [...rawCycles].sort((p, q) => p.n - q.n).map((cy) => {
      const cyMsIds = rawMs.filter((m) => (m.cycle ?? 1) === cy.n).map((m) => m.id);
      if (cy.n === curCycle && (usine.phase ?? "production") !== "production") {
        for (const j of usine.conception?.jalons ?? []) {
          if ((j.cycle ?? curCycle) === cy.n && !cyMsIds.includes(j.id)) cyMsIds.push(j.id);
        }
      }
      const cyTasks = usine.tasks.filter((t) => (t.cycle ?? 1) === cy.n);
      const cyWork = cyTasks.filter((t) => t.type !== "test_humain" && t.status !== "abandonne");
      const cyDone = cyWork.filter((t) => t.status === "termine").length;
      const allMsValid = cyMsIds.length > 0 && cyMsIds.every((id) => rawMs.find((m) => m.id === id)?.status === "valide");
      const etat = a.statut === "valide" || (allMsValid && !(cy.n === curCycle && (usine.phase ?? "production") !== "production"))
        ? "termine"
        : (cy.n === curCycle && (usine.phase ?? "production") !== "production")
          ? usine.phase
          : "production";
      return {
        ...cy,
        courant: cy.n === curCycle,
        etat,
        milestones: cyMsIds,
        tasks: cyTasks.map((t) => t.id),
        progress: { done: cyDone, total: cyWork.length },
      };
    });
    return {
      ...a,
      usine: { ...usine, milestones: milestonesView, cycles: cyclesView },
      metrics: this.atelierMetrics({ ...a, usine }),
      workers: {
        active: activeHere,
        busyTotal: activeRuns + activeAllAtelier,
        free: freeLocal,
        parallel: effPar,
        independent: !!ownPar,
      },
      bibliotheque: this.atelierBibliotheque(a),
      currentFingerprint: a.versions.length ? this.buildAtelierSnapshotState(a).fingerprint : null,
      pilotConversationId: a.pilotConversationId || null,
      chefs: {
        pilote: a.pilotConversationId || null,
        modele: a.conversationId || null,
        texture: a.chefs?.texture ?? null,
        animation: a.chefs?.animation ?? null,
      },
    };
  }

  // ---------------------------------------------------------------- Personnel indépendant, Pilote d'assets & 3 Chefs consultatifs

  protected staffRoleForAtelierAgent(domain: AtelierAgentRole): AtelierStaffRole {
    if (domain === "pilote") return "pilote";
    if (domain === "texture") return "chef_texture";
    if (domain === "animation") return "chef_animation";
    return "chef_modele";
  }

  protected staffRoleForAtelierTask(taskType: AtelierTaskType | undefined, kind: "worker" | "review"): AtelierStaffRole {
    if (taskType === "texture") return kind === "worker" ? "ouvrier_texture" : "valideur_texture";
    if (taskType === "animation") return kind === "worker" ? "ouvrier_animation" : "valideur_animation";
    return kind === "worker" ? "ouvrier_modele" : "valideur_modele";
  }

  protected resolveAtelierRoleConfig(a: Atelier, role: AtelierStaffRole): { provider: string; model: string; thinking: Thinking; maxTokens: number } {
    const fallbackGlobalRole: Role =
      role === "pilote" ? "pilote" : role.startsWith("ouvrier") ? "ouvrier" : role.startsWith("valideur") ? "relecteur" : "atelier";
    const base = this.m.models.roles[fallbackGlobalRole];
    const legacyKey = role.startsWith("ouvrier") ? "ouvrier" : role.startsWith("valideur") ? "valideur" : null;
    const own = a.usine?.staff?.roles?.[role] ?? (legacyKey ? a.usine?.staff?.roles?.[legacyKey] : undefined);
    return {
      provider: base.provider ?? PROVIDER,
      model: own?.model?.trim() || base.model,
      thinking: (own?.thinking as Thinking | undefined) ?? base.thinking,
      maxTokens: own?.maxTokens && own.maxTokens > 0 ? own.maxTokens : roleMaxTokens(this.m, fallbackGlobalRole),
    };
  }

  protected atelierMaxTokensFor(cid: number): number | undefined {
    const chef = this.atelierChefOfConversation(cid);
    if (chef) return this.resolveAtelierRoleConfig(chef.a, this.staffRoleForAtelierAgent(chef.domain)).maxTokens;
    const wt = this.atelierTaskOfConversation(cid);
    if (wt) return this.resolveAtelierRoleConfig(wt.a, this.staffRoleForAtelierTask(wt.task.type, wt.kind === "worker" ? "worker" : "review")).maxTokens;
    return undefined;
  }

  async atelierStaffView(id: string) {
    const a = this.getAtelier(id);
    const u = this.normalizeUsine(a);
    const roleUsage = async (cid: number | null | undefined) => (cid ? await this.usage(cid).catch(() => ({ input: 0, output: 0 })) : { input: 0, output: 0 });
    const workerSum = (kind: "worker" | "review", group: AtelierChefDomain) => {
      const cids = new Set<number>();
      for (const t of u.tasks) {
        if (domainForAtelierTaskType(t.type) !== group) continue;
        if (kind === "worker" && t.workerConversationId) cids.add(t.workerConversationId);
        if (kind === "review" && t.review?.conversationId) cids.add(t.review.conversationId);
        for (const r of t.runs ?? []) {
          if (kind === "worker" && r.workerConversationId) cids.add(r.workerConversationId);
          if (kind === "review" && r.review?.conversationId) cids.add(r.review.conversationId);
        }
      }
      return Promise.all([...cids].map((c) => roleUsage(c))).then((arr) =>
        arr.reduce((acc, x) => ({ input: acc.input + x.input, output: acc.output + x.output }), { input: 0, output: 0 }),
      );
    };
    const [uPilote, uModele, uTexture, uAnim, uOuvMod, uOuvTex, uOuvAnim, uValMod, uValTex, uValAnim] = await Promise.all([
      roleUsage(a.pilotConversationId),
      roleUsage(a.conversationId),
      roleUsage(a.chefs?.texture),
      roleUsage(a.chefs?.animation),
      workerSum("worker", "modele"),
      workerSum("worker", "texture"),
      workerSum("worker", "animation"),
      workerSum("review", "modele"),
      workerSum("review", "texture"),
      workerSum("review", "animation"),
    ]);
    const usages: Record<AtelierStaffRole, { input: number; output: number }> = {
      pilote: uPilote,
      chef_modele: uModele,
      chef_texture: uTexture,
      chef_animation: uAnim,
      ouvrier_modele: uOuvMod,
      ouvrier_texture: uOuvTex,
      ouvrier_animation: uOuvAnim,
      valideur_modele: uValMod,
      valideur_texture: uValTex,
      valideur_animation: uValAnim,
    };
    const convByRole: Record<AtelierStaffRole, number | null> = {
      pilote: a.pilotConversationId ?? null,
      chef_modele: a.conversationId || null,
      chef_texture: a.chefs?.texture ?? null,
      chef_animation: a.chefs?.animation ?? null,
      ouvrier_modele: null,
      ouvrier_texture: null,
      ouvrier_animation: null,
      valideur_modele: null,
      valideur_texture: null,
      valideur_animation: null,
    };
    return {
      atelierId: a.id,
      endpoint: this.m.models.endpoint,
      available: this.model.models,
      modelOk: this.model.ok,
      contextWindow: this.m.models.contextWindow,
      maxTokens: this.m.models.maxTokens,
      parallel: u.staff?.parallel ?? null,
      parallelEffective: u.staff?.parallel ?? this.parallel,
      maxAttempts: u.staff?.maxAttempts ?? null,
      maxAttemptsEffective: u.staff?.maxAttempts ?? this.m.factory.maxAttempts,
      roles: ATELIER_STAFF_ROLES.map((role) => {
        const res = this.resolveAtelierRoleConfig(a, role);
        const legacyKey = role.startsWith("ouvrier") ? "ouvrier" : role.startsWith("valideur") ? "valideur" : null;
        const own = u.staff?.roles?.[role] ?? (legacyKey ? u.staff?.roles?.[legacyKey] : undefined);
        const fallbackRole: Role = role === "pilote" ? "pilote" : role.startsWith("ouvrier") ? "ouvrier" : role.startsWith("valideur") ? "relecteur" : "atelier";
        return {
          role,
          provider: res.provider,
          available: this.providers[res.provider]?.models ?? [],
          model: res.model,
          thinking: res.thinking,
          maxTokens: res.maxTokens,
          maxTokensOwn: own?.maxTokens ?? null,
          inherited: !own?.model && !own?.thinking && !own?.maxTokens,
          defaultModel: this.m.models.roles[fallbackRole].model,
          conversationId: convByRole[role],
          usage: usages[role],
        };
      }),
    };
  }

  async updateAtelierStaff(
    id: string,
    patch: {
      parallel?: number | null;
      maxAttempts?: number | null;
      roles?: Partial<Record<AtelierStaffRole | "ouvrier" | "valideur", AtelierStaffRoleConfig>>;
    },
  ) {
    const a = this.getAtelier(id);
    const u = this.usineOf(a);
    const cur: AtelierStaffConfig = { ...(u.staff ?? {}), roles: { ...(u.staff?.roles ?? {}) } };
    if (patch.parallel !== undefined) {
      if (patch.parallel === null) cur.parallel = null;
      else {
        const n = Number(patch.parallel);
        if (!Number.isInteger(n) || n < 1 || n > 8) throw new Error("Ouvriers en parallèle (atelier) : entier de 1 à 8.");
        cur.parallel = n;
      }
    }
    if (patch.maxAttempts !== undefined) {
      if (patch.maxAttempts === null) cur.maxAttempts = null;
      else {
        const n = Number(patch.maxAttempts);
        if (!Number.isInteger(n) || n < 1 || n > 6) throw new Error("Tentatives max (atelier) : entier de 1 à 6.");
        cur.maxAttempts = n;
      }
    }
    if (patch.roles) {
      const THINKING = ["off", "minimal", "low", "medium", "high", "xhigh"] as const;
      const expanded: Array<[AtelierStaffRole, AtelierStaffRoleConfig]> = [];
      for (const [k, v] of Object.entries(patch.roles)) {
        if (!v) throw new Error(`Rôle d'atelier inconnu : ${k}`);
        if (k === "ouvrier") {
          delete cur.roles?.ouvrier;
          for (const sub of ["ouvrier_modele", "ouvrier_texture", "ouvrier_animation"] as const) expanded.push([sub, v]);
        } else if (k === "valideur") {
          delete cur.roles?.valideur;
          for (const sub of ["valideur_modele", "valideur_texture", "valideur_animation"] as const) expanded.push([sub, v]);
        } else if ((ATELIER_STAFF_ROLES as readonly string[]).includes(k)) {
          expanded.push([k as AtelierStaffRole, v]);
        } else {
          throw new Error(`Rôle d'atelier inconnu : ${k}`);
        }
      }
      for (const [rk, v] of expanded) {
        const prev = { ...(cur.roles?.[rk] ?? {}) };
        if (v.model !== undefined) {
          const mod = String(v.model).trim();
          if (!mod) delete prev.model;
          else prev.model = mod;
        }
        if (v.thinking !== undefined) {
          if (!(THINKING as readonly string[]).includes(v.thinking)) throw new Error(`Réflexion invalide pour ${rk}`);
          prev.thinking = v.thinking;
        }
        if (v.maxTokens !== undefined) {
          if (v.maxTokens === null) delete prev.maxTokens;
          else {
            const mt = Number(v.maxTokens);
            if (!Number.isInteger(mt) || mt < 512 || mt > Math.floor(this.m.models.contextWindow / 2)) {
              throw new Error(`maxTokens invalide pour ${rk} (512..${Math.floor(this.m.models.contextWindow / 2)})`);
            }
            prev.maxTokens = mt;
          }
        }
        if (!prev.model && !prev.thinking && !prev.maxTokens) delete cur.roles![rk];
        else cur.roles![rk] = prev;
      }
    }
    u.staff = cur;
    await this.saveAtelier(a);
    this.registerStaffModels();

    if (a.statut === "en_cours") {
      for (const e of this.atelierChefEntries(a)) {
        const cfg = this.resolveAtelierRoleConfig(a, this.staffRoleForAtelierAgent(e.domain));
        const c = await this.harness.conversation(e.cid as ConversationId, ctx).catch(() => null);
        await c?.configure({
          model: { provider: cfg.provider, modelId: cfg.model },
          thinkingLevel: cfg.thinking,
        }, ctx);
      }
    }
    this.atelierLog(a, "staff", "info", "personnel de l'atelier mis à jour");
    void this.tick();
    return this.atelierStaffView(id);
  }

  protected atelierChefEntries(a: Atelier): Array<{ domain: AtelierAgentRole; cid: number }> {
    const out: Array<{ domain: AtelierAgentRole; cid: number }> = [];
    if (a.pilotConversationId) out.push({ domain: "pilote", cid: a.pilotConversationId });
    const modeleCid = a.chefs?.modele || a.conversationId;
    if (modeleCid) out.push({ domain: "modele", cid: modeleCid });
    if (a.chefs?.texture) out.push({ domain: "texture", cid: a.chefs.texture });
    if (a.chefs?.animation) out.push({ domain: "animation", cid: a.chefs.animation });
    return out;
  }

  protected atelierChefOfConversation(cid: number): { a: Atelier; domain: AtelierAgentRole } | null {
    for (const a of this.ateliers.values()) {
      for (const e of this.atelierChefEntries(a)) {
        if (e.cid === cid) return { a, domain: e.domain };
      }
    }
    return null;
  }

  protected requireAtelierDomain(cid: number, allowed: AtelierAgentRole, actionLabel: string) {
    const chef = this.atelierChefOfConversation(cid);
    if (chef && chef.domain !== allowed) {
      const lbl = allowed === "pilote" ? "Pilote d'assets" : allowed === "modele" ? "Chef Modèle 3D" : allowed === "texture" ? "Chef Textures" : "Chef Animations";
      throw new Error(`${actionLabel} : réservé au ${lbl}.`);
    }
  }

  protected async ensureAtelierChef(a: Atelier, domain: AtelierAgentRole): Promise<number> {
    if (domain === "pilote") {
      if (a.pilotConversationId) return a.pilotConversationId;
      const cfg = this.resolveAtelierRoleConfig(a, "pilote");
      let created = 0;
      await this.newConversation({
        role: "atelier",
        spec: { type: "asset", atelier: true, atelierDomain: "pilote" },
        title: `Atelier ${a.id} (Pilote) : ${a.titre}`,
        ticketId: null,
        cwd: a.worktree,
        provider: cfg.provider, model: cfg.model,
        thinking: cfg.thinking,
        attach: (cid) => {
          created = cid;
          a.pilotConversationId = cid;
        },
      });
      await this.saveAtelier(a);
      this.atelierLog(a, "chef", "info", "Pilote d'assets activé");
      return created;
    }
    if (domain === "modele") {
      if (!a.conversationId) throw new Error(`Atelier ${a.id} : conversation Modèle 3D non initialisée.`);
      return a.conversationId;
    }
    const existing = a.chefs?.[domain];
    if (existing) return existing;
    const staffRole = this.staffRoleForAtelierAgent(domain);
    const cfg = this.resolveAtelierRoleConfig(a, staffRole);
    const label = domain === "texture" ? "Textures" : "Animations";
    let created = 0;
    await this.newConversation({
      role: "atelier",
      spec: { type: "asset", atelier: true, atelierDomain: domain },
      title: `Atelier ${a.id} (Chef ${label}) : ${a.titre}`,
      ticketId: null,
      cwd: a.worktree,
      provider: cfg.provider, model: cfg.model,
      thinking: cfg.thinking,
      attach: (cid) => {
        created = cid;
        a.chefs = { ...(a.chefs ?? {}), [domain]: cid };
      },
    });
    await this.saveAtelier(a);
    this.atelierLog(a, "chef", "info", `Chef ${label} activé`);
    return created;
  }

  /** L'humain vide le contexte d'un agent de l'atelier (Pilote ou Chef), le tableau de bord fait foi. */
  async resetAtelierChef(id: string, domain?: AtelierAgentRole) {
    const a = this.getAtelier(id);
    const entries = this.atelierChefEntries(a).filter((e) => !domain || e.domain === domain);
    if (!entries.length) throw new Error(domain ? `Atelier ${id} : aucun agent ${domain} à vider.` : `Atelier ${id} : aucun agent à vider.`);
    for (const { cid } of entries) {
      const c = await this.conversation(cid);
      await c.reset(
        "L'humain vient de vider ton contexte : tu repars d'une page blanche. Ton tableau de bord (recalculé avant chaque requête) fait foi ; ne présume plus rien de nos échanges passés.",
        ctx,
      );
    }
    this.atelierLog(a, "chef", "info", domain ? `contexte de ${domain} vidé par l'humain` : "contextes atelier vidés par l'humain");
    this.emitChanged();
    return this.atelierView(id);
  }

  protected atelierPilotBoardOf(cid: number): string | undefined {
    const hit = this.atelierChefOfConversation(cid);
    if (hit && hit.a.statut === "en_cours") return this.atelierPilotBoard(hit.a, hit.domain);
    return undefined;
  }

  protected atelierPilotBoard(a: Atelier, domain: AtelierAgentRole = "pilote"): string {
    const u = this.normalizeUsine(a);
    const tasks = u.tasks;
    const pieces = [...new Set(a.versions.map(pieceOf))];
    const matCount = Object.keys(a.assemblage?.materiaux ?? {}).length;
    const texCount = Object.values(a.assemblage?.materiaux ?? {}).filter((m) => !!m.texture || !!m.projection).length;
    const animCount = a.assemblage?.animations?.length ?? 0;
    const ptCount = a.assemblage?.points?.length ?? 0;
    const efCount = a.assemblage?.effets?.length ?? 0;
    const iou = a.comparaison ? ` · Dernier IoU moyen ${a.comparaison.moyenne.toFixed(2)}` : "";
    const invLines = [
      `Placements actuels (${a.assemblage?.placements.length ?? 0}) : ${(a.assemblage?.placements ?? []).map((p) => p.id).join(", ") || "aucun"}`,
      `Points d'attache (${ptCount}) : ${(a.assemblage?.points ?? []).map((p) => p.id).join(", ") || "aucun"}`,
      `Effets d'animation (${efCount}) : ${(a.assemblage?.effets ?? []).map((e) => e.id).join(", ") || "aucun"}`,
      `Animations (${animCount}) : ${(a.assemblage?.animations ?? []).map((c) => `${c.nom} [${c.mode}]`).join(", ") || "aucune"}`,
      `Seuls les éléments listés ci-dessus existent (ne mentionne et ne réclame jamais une pièce ou animation absente/supprimée).`,
    ];
    const line = (t: AtelierTask) => `- ${t.id} (${t.type ?? "piece"} · ${t.piece}) ${t.title.slice(0, 80)}${t.error ? ` — ${t.error.slice(0, 70)}` : ""}`;
    const list = (title: string, ts: AtelierTask[], max = 10) =>
      ts.length ? [`${title} (${ts.length}) :`, ...ts.slice(0, max).map(line), ...(ts.length > max ? [`- … et ${ts.length - max} autres (lister_taches_atelier)`] : [])] : [];

    if (domain === "pilote") {
      const work = tasks.filter((t) => t.type !== "test_humain");
      const count = (st: AtelierTaskStatus) => work.filter((t) => t.status === st).length;
      const openDemands = (u.demandes ?? []).filter((d) => d.status === "nouvelle");
      const curCycle = u.cycle ?? 1;
      const activeCycle = u.cycles?.find((x) => x.n === curCycle);
      const cycleInfo = activeCycle ? ` · Cycle ${curCycle} (${activeCycle.intent.slice(0, 70)})` : (curCycle > 1 ? ` · Cycle ${curCycle}` : "");
      const msList = u.milestones ?? [];
      const curMs = msList.find((m) => m.status === "en_cours" || m.status === "test_humain") ?? msList.find((m) => m.status === "a_venir");
      const msLine = msList.length
        ? [`Jalons : ${msList.map((m) => `${m.id} (${m.title} · ${m.status}${m.locked ? " · figé" : ""})`).join(" ; ")}${curMs ? ` — courant : ${curMs.id}` : ""}`]
        : [];
      return [
        `Tu es le PILOTE de la factory d'assets « ${a.titre} » (${a.id}, type ${a.kind}${a.cible ? `, cible ${a.cible}` : ""}${cycleInfo}).`,
        `Tu coordonnes conception, jalons, tickets (piece, retouche, assemblage, texture, animation, test_humain) et blocages. Tu ne touches jamais directement aux fichiers du modèle (ce sont les Ouvriers 3D).`,
        `Ce tableau est recalculé avant chacune de tes requêtes : il fait foi. Utilise lire_tache_atelier ou inspecter_assemblage_atelier avant de planifier ou relancer un ticket.`,
        "",
        `Phase sous-factory : ${u.phase} (${u.paused ? "en pause" : "en marche"}). Conception : ${u.conception?.statut ?? "brouillon"} (${u.conception?.elements.length ?? 0} élément(s)).`,
        ...msLine,
        `Tickets : ${count("termine")} terminés, ${count("en_cours") + count("verification") + count("revue")} dans la factory, ${count("pret")} prêts, ` +
          `${count("brouillon")} brouillons, ${count("bloque")} bloqués, ${count("abandonne")} abandonnés.`,
        `Asset : ${a.versions.length} version(s) (${pieces.join(", ") || "aucune pièce"}) · ` +
          `${a.assemblage ? `${a.assemblage.placements.length} placement(s), ${texCount} tex, ${animCount} anim, ${efCount} effets, ${ptCount} pts` : "pas encore d'assemblage"} · ${a.snapshots?.length ?? 0} snapshot(s)${iou}.`,
        ...invLines,
        ...(openDemands.length ? [`Demandes des Chefs en attente (${openDemands.length}) :`, ...openDemands.slice(0, 6).map((d) => `- ${d.id} [${d.from}] ${d.titre} — ${d.resume}`)] : []),
        ...list("Attendent l'humain (test_humain)", tasks.filter((t) => t.status === "test_humain")),
        ...list("Bloqués : à diagnostiquer et replanifier par toi", work.filter((t) => t.status === "bloque")),
        ...list("Dans la factory", work.filter((t) => ATELIER_FACTORY_STATUSES.includes(t.status))),
        ...list("Brouillons à compléter", work.filter((t) => t.status === "brouillon"), 6),
      ].join("\n");
    }

    const domainTypes = ATELIER_DOMAIN_TASK_TYPES[domain];
    const domainTasks = tasks.filter((t) => domainTypes.includes((t.type ?? "piece") as AtelierTaskType));
    const roleHeader =
      domain === "texture"
        ? `Tu es le CHEF D'ATELIER — TEXTURES (Consultatif) de « ${a.titre} » (${a.id}).\nTu recueilles les besoins matériaux/textures de l'humain et formalises pour le Pilote via transmettre_au_pilote_atelier. Tu ne modifies jamais les fichiers ni les tickets directement.`
        : domain === "animation"
          ? `Tu es le CHEF D'ATELIER — ANIMATIONS (Consultatif) de « ${a.titre} » (${a.id}).\nTu recueilles les besoins d'animations, points d'attache et effets visuels animables (cônes, cylindres, sphères, anneaux, plans), inspectes l'assemblage réel (inspecter_assemblage_atelier) et t'appuies sur les exemples Three.js (lister_exemples_three / lire_exemple_three) avant de formaliser pour le Pilote via transmettre_au_pilote_atelier.`
          : `Tu es le CHEF D'ATELIER — MODÈLE 3D (Consultatif) de « ${a.titre} » (${a.id}).\nTu recueilles les besoins de géométrie, proportions et assemblage (couleurs unies uniquement) et formalises pour le Pilote via transmettre_au_pilote_atelier. Tu ne modifies jamais les fichiers ni les tickets directement.`;
    const domainAssetLine =
      domain === "texture"
        ? `Matières réglées : ${matCount} matériau(x), ${texCount} texture(s)/projection(s) sur ${pieces.length} pièce(s) (${pieces.join(", ") || "aucune"}).`
        : domain === "animation"
          ? `Assemblage actuel : ${a.assemblage?.placements.length ?? 0} placement(s) · ${animCount} animation(s) · ${efCount} effet(s) · ${ptCount} point(s) d'attache.\n${invLines.join("\n")}`
          : `Asset : ${a.versions.length} version(s) (${pieces.join(", ") || "aucune pièce"}) · ` +
            `${a.assemblage ? `${a.assemblage.placements.length} placement(s)` : "pas encore d'assemblage"} · ${a.snapshots?.length ?? 0} snapshot(s)${iou}.`;
    return [
      roleHeader,
      `Phase sous-factory : ${u.phase}. Tickets de ton domaine (${domain}) : ${domainTasks.filter((t) => t.status === "termine").length}/${domainTasks.length} terminés.`,
      domainAssetLine,
      ...list("Tickets en cours / récents de ton domaine", domainTasks.slice(-8)),
    ].join("\n");
  }

  protected async tellAtelierChef(a: Atelier, requestId: string, content: string | UserInput, domain: AtelierAgentRole = "pilote") {
    if (a.statut !== "en_cours") return;
    // Tous les événements d'orchestration (conception, blocages, validation) sont routés vers le Pilote d'assets.
    const targetDomain: AtelierAgentRole = domain === "pilote" || !a.pilotConversationId ? domain : "pilote";
    const targetCid = targetDomain === "pilote"
      ? (a.pilotConversationId || await this.ensureAtelierChef(a, "pilote"))
      : (targetDomain === "modele" ? a.conversationId : (a.chefs?.[targetDomain] || a.conversationId));
    if (!targetCid) return;
    await this.submitAtelierConversation(a, targetCid, targetDomain, content, requestId);
  }

  protected async submitAtelierDemandFromAgent(cid: number, input: SubmitAtelierDemandArgs): Promise<string> {
    const chef = this.atelierChefOfConversation(cid);
    if (!chef || chef.domain === "pilote") {
      throw new Error("transmettre_au_pilote_atelier est réservé aux 3 Chefs consultatifs (Modèle 3D, Textures, Animations).");
    }
    const { a, domain } = chef;
    if (a.statut !== "en_cours") throw new Error(`Atelier ${a.id} : ${a.statut}`);
    const u = this.usineOf(a);
    u.demandes ??= [];
    u.nextDemand ??= 1;
    const did = `D-${u.nextDemand++}`;
    const allowedTypes: readonly AtelierTaskType[] = ATELIER_DOMAIN_TASK_TYPES[domain].filter((t) => t !== "test_humain");
    const forcedType: AtelierTaskType =
      domain === "animation"
        ? "animation"
        : domain === "texture"
          ? "texture"
          : (input.type_suggere && allowedTypes.includes(input.type_suggere) ? input.type_suggere : "piece");
    const forcedPieces = domain === "animation"
      ? ["assemblage"]
      : (input.pieces ?? []).map((p) => p.trim()).filter(Boolean);
    const demand: AtelierDemand = {
      id: did,
      from: domain,
      titre: (input.titre ?? "").trim() || "Demande sans titre",
      resume: (input.resume ?? "").trim() || input.titre.trim(),
      details: (input.details ?? "").trim(),
      pieces: forcedPieces.length ? forcedPieces : (domain === "animation" ? ["assemblage"] : []),
      typeSuggere: forcedType,
      criteres: (input.criteres ?? []).map((c) => c.trim()).filter(Boolean),
      ...(input.exemples_three?.length ? { exemplesThree: input.exemples_three } : {}),
      images: [...(a.images ?? [])].slice(-4),
      status: "nouvelle",
      createdAt: Date.now(),
    };
    u.demandes.push(demand);
    this.atelierLog(a, "demande", "info", `${did} transmise par Chef ${domain} au Pilote : ${demand.titre}`);
    await this.saveAtelier(a);

    const pilotCid = await this.ensureAtelierChef(a, "pilote");
    const msg =
      `Nouvelle demande formalisée ${did} (provenance : Chef ${domain.toUpperCase()}) :\n` +
      `Titre : ${demand.titre}\n` +
      `Périmètre STRICT de l'émetteur : type(s) autorisé(s) UNIQUEMENT = ${allowedTypes.join(", ")} (type suggéré : ${forcedType}).\n` +
      `Pièces : ${demand.pieces.join(", ") || "à préciser"}\n\n` +
      `Synthèse : ${demand.resume}\n\n` +
      `Spécifications détaillées :\n${demand.details}\n\n` +
      (demand.criteres.length ? `Critères vérifiables :\n${demand.criteres.map((c) => `- ${c}`).join("\n")}\n\n` : "") +
      (demand.exemplesThree?.length ? `Exemples Three.js consultés : ${demand.exemplesThree.join(", ")}\n\n` : "") +
      `Appelle creer_tache_atelier(..., demande_id="${did}") uniquement dans le périmètre [${allowedTypes.join(", ")}] (ne crée jamais de pièce 3D ni de texture sur une demande d'animation).`;
    await this.submitAtelierConversation(
      a,
      pilotCid,
      "pilote",
      demand.images.length ? await this.withMedia(msg, demand.images, { supportsVideo: this.conversationSupportsVideo(pilotCid) }) : msg,
      `atelier:${a.id}:demand:${did}`,
    );
    return `Demande ${did} enregistrée et transmise au Pilote d'assets.`;
  }

  protected async submitAtelierConversation(
    a: Atelier,
    cid: number,
    domain: AtelierAgentRole,
    content: string | UserInput,
    requestId: string,
  ) {
    const c = await this.conversation(cid);
    const sub = await c.submit({ type: "input", content, requestId, whenBusy: "followUp" }, ctx);
    this.emitChanged();
    if (sub && typeof sub.wait === "function") {
      const logKind = domain === "pilote" ? "pilote" : "chef";
      const label = domain === "pilote" ? "Pilote d'assets" : domain === "texture" ? "Chef Textures" : domain === "animation" ? "Chef Animations" : "Chef Modèle 3D";
      const expectedTool = domain === "pilote"
        ? "definir_conception_atelier / soumettre_conception_atelier / creer_tache_atelier"
        : "transmettre_au_pilote_atelier";
      void (async () => {
        let cur = await sub.wait(ctx) as { status?: string; reason?: string; detail?: string };
        let k = 0;
        while (cur?.status === "unanswered" && cur.reason !== "aborted" && a.statut === "en_cours" && k < 2) {
          k++;
          const detail = cur.detail || cur.reason || "erreur moteur";
          this.atelierLog(a, logKind, "warn", `${label} interrompu (${detail}) — relance auto ${k}/2`);
          this.event(null, "atelier", "warn", `atelier ${a.id} · ${label} : panne moteur (${detail}), relance auto ${k}/2`);
          await this.saveAtelier(a).catch(() => {});
          this.emitChanged();
          await new Promise((r) => setTimeout(r, this.atelierRetryBaseMs * k));
          if (this.closing || a.statut !== "en_cours") return;
          const retrySub = await c.submit({
            type: "input",
            content:
              `Le moteur du modèle s'est interrompu en cours de réponse (${detail}). ` +
              `Reprends immédiatement la demande précédente sans repartir de zéro, conclus clairement et appelle l'outil attendu (${expectedTool}) si ce n'est pas encore fait.`,
            requestId: `${requestId}:moteur${k}`,
            whenBusy: "followUp",
          }, ctx);
          this.emitChanged();
          if (!retrySub || typeof retrySub.wait !== "function") return;
          cur = await retrySub.wait(ctx) as { status?: string; reason?: string; detail?: string };
        }
        if (cur?.status === "unanswered" && cur.reason !== "aborted") {
          const detail = cur.detail || cur.reason || "erreur moteur";
          this.atelierLog(a, logKind, "error", `${label} sans réponse après ${k} relance(s) : ${detail}`);
          this.event(null, "atelier", "error", `atelier ${a.id} · ${label} en échec (${detail}) — renvoie ton message`);
          await this.saveAtelier(a).catch(() => {});
          this.emitChanged();
        }
      })().catch(() => {});
    }
  }

  protected listThreeExamplesForAgent(query?: string, category?: string): string {
    const list = listThreeExamples(this.m.root, { query, category });
    if (!list.length) return "Aucun exemple Three.js trouvé dans la bibliothèque locale.";
    return list.map((e) => `- ${e.id} [${e.category} · ${e.source}] : ${e.title} — ${e.summary}`).join("\n");
  }

  protected readThreeExampleForAgent(id: string): string {
    const ex = readThreeExample(this.m.root, id);
    return `// ${ex.title} (${ex.url})\n// ${ex.summary}\n\n${ex.code}`;
  }

  protected listModelLibraryForAgent(query?: string): string {
    const list = listModelLibrary(this.m.root, query);
    if (!list.length) return "La bibliothèque locale de modèles acceptés est encore vide.";
    return list.map((m) =>
      `- ${m.id} (« ${m.titre} », ${m.kind}, ${m.atelierId}) : ${m.fichier} · ${m.triangles} tris · pièces [${m.pieces.join(", ") || "unique"}]` +
      (m.animations.length ? ` · anims [${m.animations.map((a) => `${a.nom}/${a.mode}/${a.duree}s`).join(", ")}]` : ""),
    ).join("\n");
  }

  protected listTextureLibraryForAgent(query?: string, category?: string, source?: string): string {
    const extra: { fichier: string; source: "jeu"; createdAt?: number }[] = [];
    try {
      for (const a of listAssets(this.m, this.m.tickets.prefix)) {
        if (a.kind === "texture") extra.push({ fichier: a.path, source: "jeu", createdAt: a.mtime });
      }
    } catch { /* ignore */ }
    const list = listTextureLibrary(this.m.root, { query, category, source, extra });
    if (!list.length) return "Aucune texture trouvée dans la bibliothèque.";
    return list.map((t) => {
      const dims = t.largeur && t.hauteur ? `, ${t.largeur}×${t.hauteur}` : "";
      const pbr = (t.metal !== undefined || t.rugosite !== undefined)
        ? `, metal=${t.metal ?? "?"}, rugosite=${t.rugosite ?? "?"}`
        : "";
      const tags = t.tags.length ? `, tags=${t.tags.join("|")}` : "";
      return `- [${t.source}/${t.categorie}] ${t.nom} — ${t.fichier} (${t.id}${dims}${pbr}${tags})`;
    }).join("\n");
  }

  protected usineOf(a: Atelier): AtelierMiniFactory {
    if (!a.usine) {
      a.usine = this.normalizeUsine(a);
    } else {
      a.usine.phase ??= (a.versions.length > 0 || a.usine.tasks.length > 0) ? "production" : "conception";
      a.usine.timeline ??= [];
      if (a.usine.conception === undefined) a.usine.conception = this.normalizeUsine(a).conception;
    }
    return a.usine;
  }

  protected atelierLog(a: Atelier, kind: string, level: AtelierTimelineEvent["level"], message: string, taskId: string | null = null) {
    const u = this.usineOf(a);
    u.timeline ??= [];
    u.timeline.push({ at: Date.now(), kind, level, ...(taskId ? { taskId } : {}), message });
    if (u.timeline.length > 120) u.timeline.splice(0, u.timeline.length - 120);
  }

  protected currentAtelierTaskRun(task: AtelierTask): AtelierTaskRun | undefined {
    const runs = task.runs ?? [];
    for (let i = runs.length - 1; i >= 0; i--) {
      if (runs[i]!.attempt === task.attempts) return runs[i];
    }
    return runs.at(-1);
  }

  protected setAtelierTaskPhase(task: AtelierTask, phase: AtelierTaskPhase, now = Date.now()) {
    task.phase = phase;
    task.phaseTimes ??= {};
    task.phaseTimes[phase] ??= now;
    task.updatedAt = now;
    const runRec = this.currentAtelierTaskRun(task);
    if (runRec) {
      runRec.phase = phase;
      runRec.phaseTimes[phase] ??= now;
      runRec.workerConversationId = task.workerConversationId;
    }
  }

  protected normalizeConceptionElements(raw: NonNullable<DefineAtelierConceptionArgs["elements"]>): AtelierConceptionElement[] {
    const out: AtelierConceptionElement[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
      const piece = slugPiece(item.piece ?? "");
      if (!piece) throw new Error(`Nom de pièce invalide dans la conception : « ${item.piece ?? ""} ».`);
      if (seen.has(piece)) throw new Error(`La pièce « ${piece} » apparaît deux fois dans le découpage.`);
      seen.add(piece);
      const titre = (item.titre ?? "").trim() || `Modéliser ${piece}`;
      const description = (item.description ?? "").trim() || titre;
      out.push({
        piece,
        titre,
        description,
        ...(item.dimensions?.trim() ? { dimensions: item.dimensions.trim() } : {}),
        ...(item.couleur?.trim() ? { couleur: item.couleur.trim() } : {}),
        criteres: (item.criteres ?? []).map((x) => x.trim()).filter(Boolean),
        dependances: (item.dependances ?? []).map((x) => x.trim()).filter(Boolean),
        priorite: Math.max(1, Math.min(3, Math.round(item.priorite ?? 2))),
        ...(item.jalon?.trim() ? { jalon: item.jalon.trim().toUpperCase() } : {}),
      });
    }
    return out;
  }

  protected suggestAtelierMilestoneId(existing: { id: string }[]): string {
    const used = new Set(existing.map((m) => m.id.toUpperCase()));
    let n = 1;
    while (used.has(`J${n}`)) n++;
    return `J${n}`;
  }

  protected defaultAtelierMilestoneId(u: AtelierMiniFactory): string | null {
    const ms = u.milestones ?? [];
    if (!ms.length) return null;
    const curCycle = u.cycle ?? 1;
    const cur = ms.find((m) => m.status === "en_cours");
    if (cur) return cur.id;
    const inCycle = ms.find((m) => (m.cycle ?? 1) === curCycle && m.status !== "valide");
    if (inCycle) return inCycle.id;
    const next = ms.find((m) => m.status !== "valide");
    return next?.id ?? null;
  }

  protected syncAtelierMilestones(a: Atelier): { readyForHuman: AtelierMilestone[]; activated: AtelierMilestone | null } {
    const u = this.usineOf(a);
    const msList = u.milestones ?? [];
    if (!msList.length || u.phase !== "production") return { readyForHuman: [], activated: null };
    const readyForHuman: AtelierMilestone[] = [];
    let activated: AtelierMilestone | null = null;

    const promoteNextIfIdle = () => {
      if (msList.some((m) => m.status === "en_cours" || m.status === "test_humain")) return;
      const next = msList.find((m) => m.status === "a_venir");
      if (!next) return;
      next.status = "en_cours";
      activated = next;
      this.atelierLog(a, "jalon", "info", `jalon ${next.id} (« ${next.title} ») en cours`, null);
    };

    promoteNextIfIdle();
    const cur = msList.find((m) => m.status === "en_cours");
    if (cur) {
      const work = u.tasks.filter((t) => t.milestone === cur.id && t.type !== "test_humain" && t.status !== "abandonne");
      if (work.length > 0 && work.every((t) => t.status === "termine")) {
        cur.status = "test_humain";
        readyForHuman.push(cur);
        this.atelierLog(a, "jalon", "ok", `jalon ${cur.id} (« ${cur.title} ») prêt pour validation humaine`);
        this.event(null, "atelier", "ok", `${a.id} · jalon ${cur.id} prêt pour validation humaine`);
      }
    }
    return { readyForHuman, activated };
  }

  protected notifyAtelierMilestonesReady(a: Atelier, ready: AtelierMilestone[]) {
    for (const ms of ready) {
      // Ne consulte pas le Pilote automatiquement à la fin d'un jalon : l'humain génère la fiche à la demande depuis l'Arbre.
      this.atelierLog(a, "jalon", "ok", `jalon ${ms.id} prêt : génère la fiche de test dans l'Arbre quand tu veux valider.`);
    }
  }

  protected ensureAtelierConception(a: Atelier): AtelierConception {
    const u = this.usineOf(a);
    const now = Date.now();
    if (!u.conception) {
      u.conception = {
        statut: u.phase === "production" ? "approuvee" : u.phase === "validation_conception" ? "soumise" : "brouillon",
        resume: a.description,
        dimensions: "",
        style: "",
        couleurs: "Couleur unie distincte par pièce (aucune texture sans demande explicite)",
        animations: "",
        points: "",
        elements: [],
        jalons: [],
        noteValidation: null,
        updatedAt: now,
        approvedAt: u.phase === "production" ? now : null,
      };
    }
    u.conception.jalons ??= [];
    return u.conception;
  }

  async updateAtelierConception(id: string, patch: DefineAtelierConceptionArgs, by: "humain" | "atelier" = "humain") {
    const a = this.getAtelier(id);
    if (a.statut !== "en_cours" && a.statut !== "preparation") throw new Error(`Atelier ${id} : ${a.statut}`);
    const u = this.usineOf(a);
    const c = this.ensureAtelierConception(a);
    const curCycle = u.cycle ?? 1;
    if (patch.resume !== undefined) c.resume = patch.resume.trim();
    if (patch.dimensions !== undefined) c.dimensions = patch.dimensions.trim();
    if (patch.style !== undefined) c.style = patch.style.trim();
    if (patch.couleurs !== undefined) c.couleurs = patch.couleurs.trim();
    if (patch.animations !== undefined) c.animations = patch.animations.trim();
    if (patch.points !== undefined) c.points = patch.points.trim();
    if (patch.jalons !== undefined) {
      const existingById = new Map((c.jalons ?? []).map((j) => [j.id.toUpperCase(), j]));
      const lockedExisting = (u.milestones ?? []).filter((m) => m.locked || m.status !== "a_venir");
      const nextJalons: AtelierMilestoneDef[] = [];
      const seenIds = new Set<string>();
      for (const m of lockedExisting) {
        seenIds.add(m.id.toUpperCase());
        nextJalons.push({
          id: m.id,
          title: m.title,
          ...(m.objectif ? { objectif: m.objectif } : {}),
          ...(m.sortie?.length ? { sortie: [...m.sortie] } : {}),
          cycle: m.cycle ?? 1,
        });
      }
      for (const raw of patch.jalons) {
        const title = (raw.title ?? "").trim();
        if (!title) continue;
        let jid = (raw.id ?? "").trim().toUpperCase();
        if (!jid || seenIds.has(jid)) {
          if (jid && seenIds.has(jid)) {
            const lockedHit = lockedExisting.find((m) => m.id.toUpperCase() === jid);
            if (lockedHit) continue; // jalon figé déjà conservé tel quel
          }
          jid = this.suggestAtelierMilestoneId([...nextJalons, ...(u.milestones ?? [])]);
        }
        seenIds.add(jid);
        const prev = existingById.get(jid);
        nextJalons.push({
          id: jid,
          title,
          ...(raw.objectif?.trim() ? { objectif: raw.objectif.trim() } : {}),
          ...(raw.sortie?.length ? { sortie: raw.sortie.map((x) => x.trim()).filter(Boolean) } : {}),
          cycle: prev?.cycle ?? curCycle,
        });
      }
      c.jalons = nextJalons;
    }
    if (patch.elements !== undefined) {
      const prevByPiece = new Map(c.elements.map((e) => [e.piece, e]));
      const nextEls = this.normalizeConceptionElements(patch.elements);
      for (const el of nextEls) {
        const prev = prevByPiece.get(el.piece);
        if (!prev) {
          el.cycle = curCycle;
        } else if ((prev.cycle ?? 1) === curCycle) {
          el.cycle = curCycle;
        } else {
          const same =
            prev.titre === el.titre &&
            prev.description === el.description &&
            (prev.dimensions ?? "") === (el.dimensions ?? "") &&
            (prev.couleur ?? "") === (el.couleur ?? "") &&
            (prev.jalon ?? "") === (el.jalon ?? "") &&
            JSON.stringify(prev.criteres) === JSON.stringify(el.criteres);
          el.cycle = same ? (prev.cycle ?? 1) : curCycle;
        }
      }
      c.elements = nextEls;
    }
    c.updatedAt = Date.now();
    if (by === "atelier" && u.phase === "validation_conception") {
      c.statut = "brouillon";
      u.phase = "conception";
    }
    this.atelierLog(a, "conception", "info", `conception mise à jour par ${by} (${c.elements.length} élément(s))`);
    await this.saveAtelier(a);
    return this.atelierView(id);
  }

  async submitAtelierConception(id: string, note: string | null = null, by: "humain" | "atelier" = "atelier") {
    const a = this.getAtelier(id);
    if (a.statut !== "en_cours" && a.statut !== "preparation") throw new Error(`Atelier ${id} : ${a.statut}`);
    const u = this.usineOf(a);
    const c = this.ensureAtelierConception(a);
    if (!c.elements.length) {
      throw new Error("Ajoute au moins un élément dans le découpage avant de soumettre la conception.");
    }
    c.statut = "soumise";
    c.noteValidation = note?.trim() || null;
    c.updatedAt = Date.now();
    u.phase = "validation_conception";
    this.atelierLog(a, "conception", "info", `conception soumise pour validation par ${by} (${c.elements.length} élément(s))`);
    await this.saveAtelier(a);
    this.event(null, "atelier", "info", `${a.id} : conception soumise à validation (${c.elements.length} élément(s))`);
    return this.atelierView(id);
  }

  async approveAtelierConception(id: string, note: string | null = null) {
    const a = this.getAtelier(id);
    if (a.statut !== "en_cours" && a.statut !== "preparation") throw new Error(`Atelier ${id} : ${a.statut}`);
    const u = this.usineOf(a);
    const c = this.ensureAtelierConception(a);
    if (!c.elements.length) {
      throw new Error("Aucun élément à produire dans la conception. Ajoute au moins une pièce.");
    }
    const now = Date.now();
    const curCycle = u.cycle ?? 1;
    c.statut = "approuvee";
    c.approvedAt ??= now;
    c.noteValidation = note?.trim() || c.noteValidation || null;
    c.updatedAt = now;
    u.phase = "production";
    u.paused = false;
    u.cycles ??= [];
    const curCycleRec = u.cycles.find((x) => x.n === curCycle);
    if (curCycleRec) {
      curCycleRec.approvedAt ??= now;
    } else if (curCycle === 1 && !u.cycles.length) {
      u.cycles.push({ n: 1, intent: a.description || c.resume || "Cycle initial", startedAt: a.createdAt, approvedAt: now, validatedAt: null, ticketId: null });
    }

    // Matérialisation des jalons de ce cycle (les jalons figés/démarrés des cycles précédents restent intacts)
    u.milestones ??= [];
    const byMsId = new Map(u.milestones.map((m) => [m.id.toUpperCase(), m]));
    for (const j of c.jalons ?? []) {
      const jid = j.id.trim().toUpperCase();
      if (!jid) continue;
      const existingMs = byMsId.get(jid);
      if (existingMs) {
        if (!existingMs.locked && existingMs.status === "a_venir") {
          existingMs.title = j.title;
          existingMs.objectif = j.objectif;
          existingMs.sortie = [...(j.sortie ?? [])];
        }
      } else {
        const created: AtelierMilestone = {
          id: jid,
          title: j.title,
          ...(j.objectif ? { objectif: j.objectif } : {}),
          sortie: [...(j.sortie ?? [])],
          cycle: j.cycle ?? curCycle,
          status: "a_venir",
        };
        u.milestones.push(created);
        byMsId.set(jid, created);
      }
    }
    if (!u.milestones.some((m) => (m.cycle ?? 1) === curCycle)) {
      const defId = this.suggestAtelierMilestoneId(u.milestones);
      const defMs: AtelierMilestone = {
        id: defId,
        title: curCycle === 1 ? "Réalisation & assemblage" : (curCycleRec?.intent.slice(0, 60) || `Cycle ${curCycle}`),
        sortie: [],
        cycle: curCycle,
        status: "a_venir",
      };
      u.milestones.push(defMs);
      byMsId.set(defId, defMs);
      c.jalons ??= [];
      c.jalons.push({ id: defId, title: defMs.title, cycle: curCycle });
    }
    const defaultMsForCycle =
      u.milestones.find((m) => (m.cycle ?? 1) === curCycle && m.status !== "valide")?.id ??
      this.defaultAtelierMilestoneId(u);

    const pieceToTaskId = new Map<string, string>();
    const pieceAnyTask = new Set<string>();
    const pieceInCurCycle = new Set<string>();
    for (const existing of u.tasks) {
      pieceToTaskId.set(existing.piece, existing.id);
      pieceAnyTask.add(existing.piece);
      if ((existing.cycle ?? 1) === curCycle) pieceInCurCycle.add(existing.piece);
    }

    const newlyCreated: { task: AtelierTask; rawDeps: string[] }[] = [];
    for (const el of c.elements) {
      const elCycle = el.cycle ?? 1;
      if (pieceInCurCycle.has(el.piece)) continue;
      if (pieceAnyTask.has(el.piece) && elCycle < curCycle) continue;
      const tid = `AT-${u.nextTask++}`;
      const hasVersions = a.versions.some((v) => pieceOf(v) === el.piece);
      const taskType: AtelierTaskType = curCycle > 1 && hasVersions ? "retouche" : "piece";
      const targetMs = el.jalon && byMsId.has(el.jalon.trim().toUpperCase()) ? el.jalon.trim().toUpperCase() : defaultMsForCycle;
      const descParts = [
        el.description,
        el.dimensions ? `Dimensions cibles : ${el.dimensions}` : "",
        el.couleur ? `Couleur unie imposée : ${el.couleur}` : "",
        c.style ? `Style global : ${c.style}` : "",
        c.couleurs ? `Palette / consigne couleur : ${c.couleurs}` : "",
      ].filter(Boolean);
      const task: AtelierTask = {
        id: tid,
        title: el.titre,
        type: taskType,
        piece: el.piece,
        description: descParts.join("\n"),
        criteres: [...el.criteres],
        depends: [],
        priority: el.priorite,
        status: "pret",
        phase: null,
        failedPhase: null,
        phaseTimes: {},
        gates: [],
        apercu: null,
        runs: [],
        attempts: 0,
        maxAttempts: this.m.factory.maxAttempts,
        workerConversationId: null,
        review: null,
        producedVersion: null,
        snapshotId: null,
        feedback: null,
        error: null,
        images: [...(a.images ?? [])],
        journal: [{ at: now, by: "humain", text: `généré depuis la conception (${el.piece}, cycle ${curCycle}${targetMs ? `, jalon ${targetMs}` : ""})` }],
        createdBy: "humain",
        milestone: targetMs ?? null,
        cycle: curCycle,
        createdAt: now,
        updatedAt: now,
        startedAt: null,
        endedAt: null,
      };
      u.tasks.push(task);
      pieceToTaskId.set(el.piece, tid);
      pieceInCurCycle.add(el.piece);
      pieceAnyTask.add(el.piece);
      newlyCreated.push({ task, rawDeps: el.dependances });
    }

    for (const { task, rawDeps } of newlyCreated) {
      const resolved: string[] = [];
      for (const dep of rawDeps) {
        const up = dep.trim().toUpperCase();
        if (/^AT-\d+$/.test(up)) {
          if (up !== task.id && !resolved.includes(up)) resolved.push(up);
          continue;
        }
        const slug = slugPiece(dep);
        const mapped = slug ? pieceToTaskId.get(slug) : undefined;
        if (mapped && mapped !== task.id && !resolved.includes(mapped)) resolved.push(mapped);
      }
      task.depends = resolved;
    }

    this.syncAtelierMilestones(a);

    this.atelierLog(
      a,
      "conception",
      "ok",
      newlyCreated.length
        ? `conception approuvée : ${newlyCreated.length} ticket(s) généré(s) (${newlyCreated.map((x) => `${x.task.id}:${x.task.piece}`).join(", ")})`
        : "conception approuvée : tous les éléments ont déjà leur ticket",
    );
    await this.saveAtelier(a);
    this.event(null, "atelier", "ok", `${a.id} : conception approuvée (${newlyCreated.length} ticket(s) créé(s))`);
    void this.tick();
    if (newlyCreated.length) {
      void this.tellAtelierChef(
        a,
        `conception-approuvee:${a.id}:${now}`,
        `La conception de ${a.id} est approuvée par l'humain. ${newlyCreated.length} ticket(s) viennent de passer « pret » pour les ouvriers 3D (${newlyCreated.map((x) => `${x.task.id}:${x.task.piece}`).join(", ")}). ` +
          `Supervise l'avancement ; si besoin crée des tickets « assemblage » ou « animation » dépendant des pièces, puis à la fin vérifie le rendu global et crée un ticket « test_humain ».`,
      );
    }
    return this.atelierView(id);
  }

  async rejectAtelierConception(id: string, note: string) {
    const clean = (note ?? "").trim();
    if (!clean) throw new Error("Indique les ajustements attendus.");
    const a = this.getAtelier(id);
    if (a.statut !== "en_cours" && a.statut !== "preparation") throw new Error(`Atelier ${id} : ${a.statut}`);
    const u = this.usineOf(a);
    const c = this.ensureAtelierConception(a);
    c.statut = "brouillon";
    c.noteValidation = clean;
    c.updatedAt = Date.now();
    u.phase = "conception";
    this.atelierLog(a, "conception", "warn", `ajustements demandés sur la conception : ${clean}`);
    await this.saveAtelier(a);
    if (a.statut === "en_cours") {
      await this.messageAtelier(
        id,
        `Ajustements demandés sur la conception et le découpage de la sous-factory :\n${clean}\n\n` +
          `Mets à jour la conception avec definir_conception_atelier puis soumets-la à nouveau avec soumettre_conception_atelier.`,
        [],
        { chef: "pilote" },
      );
    }
    return this.atelierView(id);
  }

  /**
   * Ouvre un nouveau cycle de développement sur un asset (depuis « production » ou en réouvrant un atelier « valide »).
   * Toutes les versions, textures, animations, snapshots et tâches existants sont conservés.
   */
  async continueAtelierCycle(id: string, intent: string) {
    const clean = (intent ?? "").trim();
    if (!clean) throw new Error("Décris l'objectif du nouveau cycle.");
    const a = this.getAtelier(id);
    if (a.statut === "preparation" || a.statut === "abandonne") {
      throw new Error(`Atelier ${id} : impossible d'ouvrir un nouveau cycle (${a.statut}).`);
    }
    const u = this.usineOf(a);
    const c = this.ensureAtelierConception(a);
    if (a.statut === "en_cours" && u.phase !== "production") {
      throw new Error("Termine ou approuve d'abord la conception en cours avant d'ouvrir un nouveau cycle.");
    }

    const wasValidated = a.statut === "valide";
    const prevUpdatedAt = a.updatedAt;
    const now = Date.now();
    const prevN = u.cycle ?? 1;
    const nextN = prevN + 1;

    if (a.versions.length > 0) {
      await this.createAtelierSnapshot(a.id, { source: "auto", label: `Avant cycle ${nextN}`, force: false }).catch(() => null);
    }

    if (wasValidated) {
      if (!a.worktree || !existsSync(a.worktree)) {
        a.worktree = await this.git.prepareWorktree(a.id, await this.git.head(), true);
      }
      a.statut = "en_cours";
      this.syncReferenceImages(a);
      for (const e of this.atelierChefEntries(a)) {
        const conv = await this.harness.conversation(e.cid as ConversationId, ctx).catch(() => null);
        await conv?.configure({ cwd: a.worktree }, ctx).catch(() => {});
      }
    }

    u.cycles ??= [];
    if (!u.cycles.length) {
      u.cycles.push({
        n: 1,
        intent: a.description || c.resume || "Cycle initial",
        startedAt: a.createdAt,
        approvedAt: c.approvedAt,
        validatedAt: wasValidated ? prevUpdatedAt : null,
        ticketId: a.ticketId ?? null,
      });
    } else if (wasValidated) {
      const prevEntry = u.cycles.find((x) => x.n === prevN);
      if (prevEntry) {
        prevEntry.validatedAt ??= prevUpdatedAt;
        prevEntry.ticketId ??= a.ticketId ?? null;
      }
    }
    u.cycles.push({ n: nextN, intent: clean, startedAt: now, approvedAt: null, validatedAt: null, ticketId: null });
    u.cycle = nextN;
    u.phase = "conception";
    c.statut = "brouillon";
    c.noteValidation = null;
    c.updatedAt = now;
    u.milestones ??= [];
    for (const m of u.milestones) {
      if (m.status !== "a_venir") m.locked = true;
    }
    if (!c.jalons?.length && u.milestones.length) {
      c.jalons = u.milestones.map((m) => ({
        id: m.id,
        title: m.title,
        ...(m.objectif ? { objectif: m.objectif } : {}),
        ...(m.sortie?.length ? { sortie: [...m.sortie] } : {}),
        cycle: m.cycle ?? 1,
      }));
    }

    this.atelierLog(a, "cycle", "info", `cycle ${nextN} ouvert${wasValidated ? " (atelier réouvert)" : ""} : ${clean}`);
    await this.saveAtelier(a);
    this.event(null, "atelier", "ok", `${a.id} : cycle ${nextN} ouvert`);

    const inv = [
      `Pièces existantes : ${[...new Set(a.versions.map(pieceOf))].join(", ") || "aucune"}`,
      `Placements : ${(a.assemblage?.placements ?? []).map((p) => p.id).join(", ") || "aucun"}`,
      `Animations : ${(a.assemblage?.animations ?? []).map((an) => `${an.nom} [${an.mode}]`).join(", ") || "aucune"}`,
      `Points d'attache : ${(a.assemblage?.points ?? []).map((pt) => pt.id).join(", ") || "aucun"}`,
      ...(u.milestones.length ? [`Jalons existants : ${u.milestones.map((m) => `${m.id} « ${m.title} » (${m.status}${m.locked ? ", figé" : ""})`).join(" ; ")}`] : []),
    ].join("\n");
    void this.tellAtelierChef(
      a,
      `cycle:${a.id}:${nextN}`,
      `Nouveau cycle de développement (Cycle ${nextN}) ouvert par l'humain pour « ${a.titre} » (${a.id})${wasValidated ? " — l'atelier a été réouvert avec toutes ses versions, textures et animations intactes" : ""}.\n\n` +
        `Objectif du cycle ${nextN} :\n${clean}\n\n` +
        `Inventaire conservé (ne recrée pas ce qui existe déjà et convient ; les jalons figés ne sont plus modifiés) :\n${inv}\n\n` +
        `Mets à jour la conception avec definir_conception_atelier (propose de nouveaux jalons dans jalons[] pour le cycle ${nextN}, et ajoute uniquement les nouvelles pièces ou retouches nécessaires dans elements[] avec leur jalon) puis soumets-la à l'humain via soumettre_conception_atelier.`,
      "pilote",
    ).catch(() => {});

    return this.atelierView(id);
  }

  /**
   * Insère un nouveau jalon (J1, J2…) juste après `afterId` (défaut : après le jalon courant ou en fin ; `null` = au début).
   */
  async insertAtelierMilestone(
    id: string,
    input: { id?: string; title: string; objectif?: string; sortie?: string[]; afterId?: string | null },
    by: "humain" | "pilote" = "humain",
  ) {
    const cleanTitle = (input.title ?? "").trim();
    if (!cleanTitle) throw new Error("Titre du jalon obligatoire.");
    const a = this.getAtelier(id);
    if (a.statut === "abandonne") throw new Error(`Atelier ${id} abandonné.`);
    const u = this.usineOf(a);
    const c = this.ensureAtelierConception(a);
    u.milestones ??= [];
    c.jalons ??= [];

    const existingAll: { id: string }[] = [...u.milestones, ...c.jalons];
    const reqId = (input.id ?? "").trim().toUpperCase();
    const jid = reqId || this.suggestAtelierMilestoneId(existingAll);
    if (!/^J\d+$|^M\d+$|^[A-Z0-9_-]{1,12}$/.test(jid)) throw new Error(`Identifiant de jalon invalide : ${jid}`);
    if (u.milestones.some((m) => m.id.toUpperCase() === jid) || c.jalons.some((j) => j.id.toUpperCase() === jid)) {
      throw new Error(`Le jalon ${jid} existe déjà dans ${a.id}.`);
    }

    const sortie = (input.sortie ?? []).map((s) => s.trim()).filter(Boolean);
    const objectif = input.objectif?.trim() || undefined;
    const cycle = u.cycle ?? 1;

    const resolveInsertIdx = <T extends { id: string }>(list: T[], fallbackCurrentId?: string | null): number => {
      if (input.afterId === null) return 0;
      const target = (input.afterId?.trim() || fallbackCurrentId || "").toUpperCase();
      if (target) {
        const idx = list.findIndex((x) => x.id.toUpperCase() === target);
        if (idx >= 0) return idx + 1;
        if (input.afterId !== undefined) throw new Error(`Jalon introuvable : ${input.afterId}`);
      }
      return list.length;
    };

    const activeMsId = u.milestones.find((m) => m.status === "en_cours" || m.status === "test_humain")?.id ?? null;
    if (u.milestones.length > 0 || u.phase === "production") {
      const idx = resolveInsertIdx(u.milestones, activeMsId);
      const next = u.milestones[idx];
      if (next && (next.locked || next.status !== "a_venir")) {
        throw new Error(`Impossible d'insérer avant ${next.id} (déjà ${next.locked ? "figé" : next.status}).`);
      }
      u.milestones.splice(idx, 0, {
        id: jid,
        title: cleanTitle,
        ...(objectif ? { objectif } : {}),
        sortie,
        cycle,
        status: "a_venir",
      });
    }

    const cIdx = resolveInsertIdx(c.jalons, activeMsId);
    c.jalons.splice(cIdx, 0, {
      id: jid,
      title: cleanTitle,
      ...(objectif ? { objectif } : {}),
      ...(sortie.length ? { sortie } : {}),
      cycle,
    });
    c.updatedAt = Date.now();

    const syncRes = this.syncAtelierMilestones(a);
    this.atelierLog(a, "jalon", "info", `jalon ${jid} (« ${cleanTitle} ») inséré par ${by}`);
    await this.saveAtelier(a);
    this.notifyAtelierMilestonesReady(a, syncRes.readyForHuman);
    void this.tick();
    if (by === "humain" && a.statut === "en_cours") {
      void this.tellAtelierChef(
        a,
        `jalon-insere:${a.id}:${jid}:${Date.now()}`,
        `L'humain a ajouté le jalon ${jid} « ${cleanTitle} »${objectif ? ` (objectif : ${objectif})` : ""}. ` +
          `Tu peux y rattacher des tickets via creer_tache_atelier(..., jalon="${jid}") ou definir_conception_atelier.`,
        "pilote",
      ).catch(() => {});
    }
    return this.atelierView(id);
  }

  protected async insertAtelierMilestoneFromAgent(cid: number, input: InsertAtelierMilestoneArgs): Promise<string> {
    this.requireAtelierDomain(cid, "pilote", "Insérer un jalon d'atelier");
    const a = this.atelierOfConversation(cid);
    const view = await this.insertAtelierMilestone(a.id, input, "pilote");
    const created = view.usine.milestones.find((m) => m.title === input.title.trim())
      ?? view.usine.conception?.jalons?.find((j) => j.title === input.title.trim());
    return `Jalon ${created?.id ?? ""} « ${input.title.trim()} » ajouté à l'atelier ${a.id}.`;
  }

  /** Valide un jalon d'atelier (tous ses tickets de travail doivent être terminés), prend un snapshot et démarre le jalon suivant. */
  async validateAtelierMilestone(id: string, milestoneId: string, note: string | null = null) {
    const a = this.getAtelier(id);
    const u = this.usineOf(a);
    u.milestones ??= [];
    const target = milestoneId.trim().toUpperCase();
    const ms = u.milestones.find((m) => m.id.toUpperCase() === target);
    if (!ms) throw new Error(`Jalon introuvable : ${milestoneId}`);
    if (ms.status === "valide") throw new Error(`Le jalon ${ms.id} est déjà validé.`);

    const work = u.tasks.filter((t) => t.milestone === ms.id && t.type !== "test_humain" && t.status !== "abandonne");
    const pending = work.filter((t) => t.status !== "termine");
    if (pending.length) {
      throw new Error(`Impossible de valider ${ms.id} : ${pending.length} ticket(s) non terminé(s) (${pending.slice(0, 3).map((t) => t.id).join(", ")}).`);
    }

    let snapId: string | null = null;
    if (a.versions.length > 0) {
      const snap = await this.createAtelierSnapshot(a.id, { source: "auto", label: `Jalon ${ms.id} validé : ${ms.title}`, force: false }).catch(() => null);
      if (snap) snapId = snap.id;
    }

    const now = Date.now();
    ms.status = "valide";
    ms.locked = true;
    ms.validatedAt = now;
    ms.note = note?.trim() || null;
    if (snapId) ms.snapshotId = snapId;

    for (const t of u.tasks) {
      if (t.milestone === ms.id && t.type === "test_humain" && t.status === "test_humain") {
        t.status = "termine";
        t.phase = "fini";
        t.endedAt = now;
        t.updatedAt = now;
        t.journal.push({ at: now, by: "humain", text: `validé avec le jalon ${ms.id}${ms.note ? ` : ${ms.note}` : ""}` });
      }
    }

    const syncRes = this.syncAtelierMilestones(a);
    this.atelierLog(a, "jalon", "ok", `jalon ${ms.id} validé par l'humain${snapId ? ` · snapshot ${snapId}` : ""}`);
    await this.saveAtelier(a);
    this.event(null, "atelier", "ok", `${a.id} · jalon ${ms.id} validé`);
    this.notifyAtelierMilestonesReady(a, syncRes.readyForHuman);
    void this.tick();

    const nextMs = syncRes.activated;
    if (a.statut === "en_cours") {
      void this.tellAtelierChef(
        a,
        `jalon-valide:${a.id}:${ms.id}:${now}`,
        `L'humain a VALIDÉ le jalon ${ms.id} « ${ms.title} »${ms.note ? ` (${ms.note})` : ""}. ` +
          (nextMs
            ? `Le jalon suivant ${nextMs.id} « ${nextMs.title} » vient de démarrer : ses tickets prêts partent sur les ouvriers.`
            : "Tous les jalons définis sont validés : tu peux proposer l'assemblage final à l'humain pour validation définitive ou attendre un nouveau cycle."),
        "pilote",
      ).catch(() => {});
    }
    return this.atelierView(id);
  }

  /** Refuse un jalon d'atelier et demande des retouches au Pilote d'atelier sur ce jalon. */
  async rejectAtelierMilestone(id: string, milestoneId: string, note: string) {
    const clean = (note ?? "").trim();
    if (!clean) throw new Error("Indique les retouches attendues pour ce jalon.");
    const a = this.getAtelier(id);
    const u = this.usineOf(a);
    u.milestones ??= [];
    const ms = u.milestones.find((m) => m.id.toUpperCase() === milestoneId.trim().toUpperCase());
    if (!ms) throw new Error(`Jalon introuvable : ${milestoneId}`);
    if (ms.status === "valide") throw new Error(`Le jalon ${ms.id} est déjà validé.`);
    ms.status = "en_cours";
    ms.note = clean;
    this.atelierLog(a, "jalon", "warn", `jalon ${ms.id} refusé : ${clean}`);
    await this.saveAtelier(a);
    this.event(null, "atelier", "warn", `${a.id} · jalon ${ms.id} refusé`);
    if (a.statut === "en_cours") {
      void this.tellAtelierChef(
        a,
        `jalon-refuse:${a.id}:${ms.id}:${Date.now()}`,
        `L'humain a REFUSÉ la validation du jalon ${ms.id} « ${ms.title} » :\n« ${clean} »\n` +
          `Crée les tickets de retouche/animation/texture nécessaires dans ce jalon (jalon="${ms.id}").`,
        "pilote",
      ).catch(() => {});
    }
    return this.atelierView(id);
  }

  /** Génère à la demande la fiche de test pré-remplie d'un jalon d'atelier terminé (contrôles structurels + vidéos 360°/animations), sans consulter le pilote. */
  async generateAtelierMilestoneSheet(id: string, milestoneId: string) {
    const a = this.getAtelier(id);
    const u = this.usineOf(a);
    u.milestones ??= [];
    const ms = u.milestones.find((m) => m.id.toUpperCase() === milestoneId.trim().toUpperCase());
    if (!ms) throw new Error(`Jalon introuvable : ${milestoneId}`);
    if (ms.status === "valide") throw new Error(`Le jalon ${ms.id} est déjà validé.`);

    const work = u.tasks.filter((t) => t.milestone === ms.id && t.type !== "test_humain" && t.status !== "abandonne");
    if (!work.length) throw new Error(`Le jalon ${ms.id} n'a aucun ticket de travail.`);
    const pending = work.filter((t) => t.status !== "termine");
    if (pending.length) {
      throw new Error(`Jalon ${ms.id} non terminé : ${pending.slice(0, 4).map((t) => t.id).join(", ")} encore en cours.`);
    }

    const hasTexture = work.some((t) => t.type === "texture") || Boolean(a.assemblage?.materiaux && Object.keys(a.assemblage.materiaux).length);
    const glbAbs = hasTexture
      ? (await this.ensureTexturedAssemblageGlb(a)) ?? (await this.ensureBaseAssemblageGlb(a))
      : (await this.ensureBaseAssemblageGlb(a)) ?? (await this.ensureTexturedAssemblageGlb(a));

    const glbBuf = glbAbs && existsSync(glbAbs) ? readFileSync(glbAbs) : null;
    const stats = glbBuf ? glbStats(glbBuf) : null;
    const anims = glbBuf ? glbAnimationSummary(glbBuf) : [];
    const needsAnim = work.some((t) => t.type === "animation");
    const animOk = !needsAnim || anims.length > 0;
    const unitOk = Boolean(stats && stats.triangles > 0 && animOk);
    const unitDetail = stats
      ? `GLB : ${stats.triangles} tris · ${stats.materials} matériau(x) · ${anims.length} clip(s) d'animation` +
        (needsAnim && !anims.length ? " (animation attendue manquante)" : "")
      : "Aucun .glb assemblé trouvé pour ce jalon";

    const videos: AutoVideoReport[] = [];
    const captures: AtelierValidationCapture[] = [];
    if (glbAbs && existsSync(glbAbs) && findFfmpeg()) {
      const vidDir = join(this.m.factory.data, "atelier", a.id, "jalons", ms.id);
      mkdirSync(vidDir, { recursive: true });
      const turnMp4 = join(vidDir, "turntable_360.mp4");
      const turnRes = await renderVideoGlb(this.m.root, glbAbs, turnMp4, {
        mode: "turntable",
        frames: 24,
        fps: 10,
        size: 384,
      }).catch((e) => ({ ok: false, mp4: null, frames: 0, error: String(e) }));
      if (turnRes.ok && existsSync(turnMp4)) {
        const rel = relative(this.m.root, turnMp4);
        videos.push({ scenario: "Turntable 360°", mp4: rel, ok: true, detail: `Turntable 360° (${turnRes.frames ?? 24} images)`, at: Date.now() });
        captures.push({ label: "Turntable 360°", path: rel });
      }
      if (anims.length > 0) {
        for (let i = 0; i < Math.min(2, anims.length); i++) {
          const clipName = anims[i]?.name || `clip_${i}`;
          const animMp4 = join(vidDir, `anim_${i}.mp4`);
          const aRes = await renderVideoGlb(this.m.root, glbAbs, animMp4, {
            mode: "animation",
            clipIndex: i,
            split: true,
            frames: 28,
            fps: 10,
            size: 320,
          }).catch((e) => ({ ok: false, mp4: null, frames: 0, error: String(e) }));
          if (aRes.ok && existsSync(animMp4)) {
            const rel = relative(this.m.root, animMp4);
            videos.push({ scenario: `Animation ${clipName}`, mp4: rel, ok: true, detail: `Clip ${clipName} (${anims[i].duration.toFixed(2)}s)`, at: Date.now() });
            captures.push({ label: `Animation ${clipName}`, path: rel });
          }
        }
      }
    }

    const autoCheck: AutoCheckReport = {
      at: Date.now(),
      unitTests: { checked: true, ok: unitOk, command: "glbStats + glbAnimationSummary", detail: unitDetail, at: Date.now() },
      videos,
    };

    const criteresSet = new Set<string>();
    for (const s of ms.sortie ?? []) if (s.trim()) criteresSet.add(s.trim());
    for (const t of work) {
      for (const c of t.criteres ?? []) if (c.trim()) criteresSet.add(`${t.id} · ${c.trim()}`);
      if (!(t.criteres?.length)) criteresSet.add(`${t.id} · ${t.title}`);
    }
    const criteres = [...criteresSet];
    const extra = [
      {
        id: "STRUCT",
        text: `Vérification structurelle GLB (${unitDetail})`,
        verification: "auto_test" as const,
        verdict: (unitOk ? "ok" : "ko") as "ok" | "ko",
        preuve: unitDetail,
      },
    ];
    const allCriteres = [extra[0].text, ...criteres];
    const prefill = buildAtelierPrefill(allCriteres, autoCheck, extra);

    const now = Date.now();
    let testTask = (ms.testTicketId ? u.tasks.find((t) => t.id === ms.testTicketId) : null)
      ?? u.tasks.find((t) => t.milestone === ms.id && t.type === "test_humain")
      ?? null;

    const descLines = [
      `Fiche de test du jalon ${ms.id} (${ms.title}) générée à la demande.`,
      `- Contrôle automatique GLB : ${unitOk ? "OK" : "KO"} — ${unitDetail}`,
      videos.length ? `- Vidéos auto-générées : ${videos.map((v) => v.scenario).join(", ")}` : "- Aucune vidéo auto-générée.",
      "",
      "Critères :",
      ...allCriteres.map((c) => `- [ ] ${c}`),
    ];

    const curApercu = a.assemblage?.apercu ?? a.versions.at(-1)?.apercu ?? null;

    if (!testTask) {
      const idNum = Math.max(0, ...u.tasks.map((t) => Number(t.id.replace(/^AT-/, "")) || 0)) + 1;
      testTask = {
        id: `AT-${idNum}`,
        title: `Test humain ${ms.id} : ${ms.title}`,
        type: "test_humain",
        piece: work[0]?.piece ?? "assemblage",
        description: descLines.join("\n"),
        criteres: allCriteres,
        depends: work.map((t) => t.id),
        priority: 1,
        assignee: "humain",
        status: "test_humain",
        phase: null,
        apercu: curApercu,
        validationCaptures: captures,
        prefill,
        attempts: 0,
        maxAttempts: u.staff?.maxAttempts ?? 3,
        workerConversationId: null,
        review: null,
        producedVersion: a.versions.at(-1)?.n ?? null,
        snapshotId: ms.snapshotId ?? null,
        feedback: null,
        error: null,
        images: [],
        journal: [{ at: now, by: "usine", text: `Fiche pré-remplie générée : ${prefill.summary.autoOk} auto OK, ${prefill.summary.autoKo} KO, ${prefill.summary.manual} à confirmer.` }],
        createdBy: "humain",
        milestone: ms.id,
        cycle: ms.cycle ?? u.cycle ?? 1,
        createdAt: now,
        updatedAt: now,
        startedAt: now,
        endedAt: null,
      };
      u.tasks.push(testTask);
    } else {
      testTask.status = "test_humain";
      testTask.assignee = "humain";
      testTask.description = descLines.join("\n");
      testTask.criteres = allCriteres;
      testTask.prefill = prefill;
      testTask.validationCaptures = captures.length ? captures : testTask.validationCaptures;
      testTask.apercu = curApercu ?? testTask.apercu;
      testTask.updatedAt = now;
      testTask.journal.push({ at: now, by: "usine", text: `Fiche régénérée : ${prefill.summary.autoOk} auto OK, ${prefill.summary.autoKo} KO, ${prefill.summary.manual} à confirmer.` });
    }

    ms.testTicketId = testTask.id;
    ms.autoCheck = autoCheck;
    ms.status = "test_humain";
    this.atelierLog(a, "jalon", "ok", `fiche de test ${ms.id} (${testTask.id}) générée : ${prefill.summary.autoOk} auto OK, ${prefill.summary.manual} à confirmer`, testTask.id);
    await this.saveAtelier(a);
    this.event(null, "atelier", "ok", `${a.id} · fiche de test ${ms.id} (${testTask.id}) prête`);
    return { atelier: this.atelierView(id), task: testTask, autoCheck };
  }

  protected async defineAtelierConceptionFromAgent(cid: number, input: DefineAtelierConceptionArgs): Promise<string> {
    this.requireAtelierDomain(cid, "pilote", "Définir la conception");
    const a = this.atelierOfConversation(cid);
    const view = await this.updateAtelierConception(a.id, input, "atelier");
    const c = view.usine.conception!;
    return `Conception de ${a.id} enregistrée (${c.elements.length} élément(s) : ${c.elements.map((e) => e.piece).join(", ") || "aucun"}). Appelle soumettre_conception_atelier pour la soumettre à l'humain.`;
  }

  protected async submitAtelierConceptionFromAgent(cid: number, input: SubmitAtelierConceptionArgs): Promise<string> {
    this.requireAtelierDomain(cid, "pilote", "Soumettre la conception");
    const a = this.atelierOfConversation(cid);
    const view = await this.submitAtelierConception(a.id, input.note ?? null, "atelier");
    return `Conception de ${a.id} soumise à l'humain (${view.usine.conception?.elements.length ?? 0} élément(s)). Attends sa validation dans Mini-usine → Conception.`;
  }

  protected isAtelierWorker(cid: number): boolean {
    const at = this.atelierTaskOfConversation(cid);
    return !!at && at.kind === "worker";
  }

  async setAtelierUsine(id: string, patch: { paused?: boolean; autoSnapshot?: boolean; autoReview?: boolean }) {
    const a = this.getAtelier(id);
    if (a.statut !== "en_cours" && a.statut !== "preparation") throw new Error(`Atelier ${id} : ${a.statut}`);
    const u = this.usineOf(a);
    if (typeof patch.paused === "boolean") u.paused = patch.paused;
    if (typeof patch.autoSnapshot === "boolean") u.autoSnapshot = patch.autoSnapshot;
    if (typeof patch.autoReview === "boolean") u.autoReview = patch.autoReview;
    await this.saveAtelier(a);
    this.event(null, "atelier", "info", `atelier ${a.id} : sous-factory ${u.paused ? "en pause" : "active"}`);
    void this.tick();
    return this.atelierView(id);
  }

  async createAtelierTask(
    id: string,
    input: {
      titre: string;
      type?: AtelierTaskType;
      piece: string;
      description?: string;
      dimensions?: string;
      couleur?: string;
      criteres?: string[];
      dependances?: string[];
      priorite?: number;
      reflexion?: "low" | "medium" | "high" | null;
      statut?: "brouillon" | "pret";
      images?: string[];
      sourceDemandId?: string | null;
      milestone?: string | null;
      jalon?: string | null;
    },
    createdBy: "humain" | "atelier" | "pilote" = "humain",
  ): Promise<AtelierTask> {
    const a = this.getAtelier(id);
    if (a.statut !== "en_cours" && a.statut !== "preparation") throw new Error(`Atelier ${id} : ${a.statut}`);
    const type: AtelierTaskType = input.type ?? "piece";
    const title = (input.titre ?? "").trim();
    const rawPiece = (input.piece ?? "").trim() || (type === "assemblage" || type === "animation" || type === "test_humain" ? "assemblage" : "");
    const piece = slugPiece(rawPiece);
    if (!title) throw new Error("Titre du ticket obligatoire.");
    if (!piece) throw new Error("Nom de pièce invalide (lettres, chiffres, _ ou -).");
    if ((type === "piece" || type === "retouche") && piece === "assemblage" && a.versions.some((v) => pieceOf(v) !== "assemblage")) {
      throw new Error("piece='assemblage' est réservé aux tickets de type 'assemblage' ou 'animation' (nomme la pièce réelle à créer/retoucher).");
    }
    const u = this.usineOf(a);
    const tid = `AT-${u.nextTask++}`;
    const now = Date.now();
    const depends = (input.dependances ?? []).map((x) => x.trim().toUpperCase()).filter((x) => x && x !== tid);
    const status: AtelierTaskStatus = type === "test_humain" ? "test_humain" : (input.statut === "brouillon" ? "brouillon" : "pret");
    const rawMs = input.milestone !== undefined ? input.milestone : input.jalon;
    const msTarget = rawMs === null
      ? null
      : (rawMs?.trim()
          ? (u.milestones?.find((m) => m.id.toUpperCase() === rawMs.trim().toUpperCase())?.id ?? rawMs.trim().toUpperCase())
          : this.defaultAtelierMilestoneId(u));
    const task: AtelierTask = {
      id: tid,
      title,
      type,
      piece,
      description: (input.description ?? "").trim() || title,
      ...(input.dimensions?.trim() ? { dimensions: input.dimensions.trim() } : {}),
      ...(input.couleur?.trim() ? { couleur: input.couleur.trim() } : {}),
      criteres: (input.criteres ?? []).map((x) => x.trim()).filter(Boolean),
      depends,
      priority: Math.max(1, Math.min(3, Math.round(input.priorite ?? 2))),
      thinking: input.reflexion ?? null,
      assignee: status === "test_humain" ? "humain" : "ouvrier",
      status,
      phase: null,
      failedPhase: null,
      phaseTimes: {},
      gates: [],
      apercu: null,
      runs: [],
      attempts: 0,
      maxAttempts: u.staff?.maxAttempts && u.staff.maxAttempts > 0 ? u.staff.maxAttempts : this.m.factory.maxAttempts,
      workerConversationId: null,
      review: null,
      producedVersion: null,
      snapshotId: null,
      feedback: null,
      error: null,
      images: [...(input.images ?? [])],
      journal: [{ at: now, by: createdBy, text: `créé (${type} · ${status}) pour « ${piece} »${msTarget ? ` · jalon ${msTarget}` : ""}` }],
      createdBy,
      ...(input.sourceDemandId ? { sourceDemandId: input.sourceDemandId } : {}),
      milestone: msTarget,
      cycle: u.cycle ?? 1,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      endedAt: null,
    };
    if (createdBy === "atelier" && status === "pret") {
      const problems = atelierReadinessProblems(task, u.tasks, { strict: true });
      if (problems.length) {
        u.nextTask--;
        throw new Error(`Ticket non créé, corrige :\n- ${problems.join("\n- ")}\n(ou crée-le en « brouillon »)`);
      }
    }
    u.tasks.push(task);
    if (createdBy === "atelier" && u.demandes?.length) {
      if (input.sourceDemandId) {
        const hit = u.demandes.find((d) => d.id === input.sourceDemandId);
        if (hit) hit.status = "prise_en_charge";
      } else {
        const targetDomain = domainForAtelierTaskType(type);
        for (const d of u.demandes) {
          if (d.status === "nouvelle" && d.from === targetDomain) {
            d.status = "prise_en_charge";
          }
        }
      }
    }
    if ((status === "pret" || status === "test_humain") && u.phase !== "production") u.phase = "production";
    this.atelierLog(a, "ticket", "info", `${tid} (${type}) créé par ${createdBy} (${piece} · ${task.status})`, tid);
    await this.saveAtelier(a);
    this.event(null, "atelier", "info", `${a.id}/${tid} créé (${type} · ${piece} · ${task.status})`);
    void this.tick();
    return task;
  }

  async updateAtelierTask(
    id: string,
    taskId: string,
    patch: {
      titre?: string;
      type?: AtelierTaskType;
      piece?: string;
      description?: string;
      dimensions?: string;
      couleur?: string;
      criteres?: string[];
      dependances?: string[];
      priorite?: number;
      thinking?: "low" | "medium" | "high" | null;
      status?: AtelierTaskStatus;
      action?: "relancer" | "arreter";
      note?: string;
      milestone?: string | null;
    },
    by = "humain",
  ) {
    const a = this.getAtelier(id);
    const u = this.usineOf(a);
    const task = u.tasks.find((t) => t.id === taskId);
    if (!task) throw new Error(`Ticket introuvable : ${taskId}`);
    task.status = normalizeAtelierTaskStatus(task.status);
    const active = ATELIER_FACTORY_STATUSES.includes(task.status);

    if (patch.action === "arreter") return this.actionAtelierTask(id, taskId, "arreter", patch.note ?? null, by);
    if (patch.action === "relancer") return this.actionAtelierTask(id, taskId, "relancer", patch.note ?? null, by);

    if (active && Object.keys(patch).some((k) => k !== "priorite" && k !== "note")) {
      throw new Error(`${task.id} est en cours (${task.status}) : seule la priorité se modifie. Utilise l'action « arreter » d'abord.`);
    }
    const candidate = { ...task };
    if (patch.titre !== undefined) {
      if (!patch.titre.trim()) throw new Error("Titre vide.");
      candidate.title = patch.titre.trim();
    }
    if (patch.type !== undefined) candidate.type = patch.type;
    if (patch.piece !== undefined) {
      const p = slugPiece(patch.piece);
      if (!p) throw new Error("Nom de pièce invalide.");
      candidate.piece = p;
    }
    if (patch.description !== undefined) candidate.description = patch.description.trim();
    if (patch.dimensions !== undefined) candidate.dimensions = patch.dimensions.trim() || undefined;
    if (patch.couleur !== undefined) candidate.couleur = patch.couleur.trim() || undefined;
    if (patch.criteres !== undefined) candidate.criteres = patch.criteres.map((x) => x.trim()).filter(Boolean);
    if (patch.dependances !== undefined) candidate.depends = patch.dependances.map((x) => x.trim().toUpperCase()).filter((x) => x && x !== task.id);
    if (patch.priorite !== undefined) candidate.priority = Math.max(1, Math.min(3, Math.round(patch.priorite)));
    if (patch.thinking !== undefined) candidate.thinking = patch.thinking;
    if (patch.status !== undefined) candidate.status = normalizeAtelierTaskStatus(patch.status);
    if (patch.milestone !== undefined) {
      candidate.milestone = patch.milestone === null ? null : (patch.milestone.trim().toUpperCase() || null);
    }

    if (by === "atelier" && candidate.status === "pret") {
      const problems = atelierReadinessProblems(candidate, u.tasks, { strict: true });
      if (problems.length) throw new Error(`Ticket refusé en « pret » :\n- ${problems.join("\n- ")}`);
    }

    Object.assign(task, candidate);
    if (task.status === "pret" && u.phase !== "production") u.phase = "production";
    if (patch.note) task.journal.push({ at: Date.now(), by, text: patch.note });
    task.updatedAt = Date.now();
    const msRes = this.syncAtelierMilestones(a);
    await this.saveAtelier(a);
    this.notifyAtelierMilestonesReady(a, msRes.readyForHuman);
    void this.tick();
    return this.atelierView(id);
  }

  async commentAtelierTask(id: string, taskId: string, text: string, by: "humain" | "atelier" = "humain", media: string[] = []) {
    const clean = (text ?? "").trim() || (media.length ? "(médias joints)" : "");
    if (!clean) throw new Error("Commentaire vide.");
    const a = this.getAtelier(id);
    const u = this.usineOf(a);
    const task = u.tasks.find((t) => t.id === taskId);
    if (!task) throw new Error(`Ticket introuvable : ${taskId}`);
    const now = Date.now();
    task.journal.push({ at: now, by, text: clean });
    task.updatedAt = now;
    this.atelierLog(a, "commentaire", "info", `${task.id} commenté par ${by} : ${clean}`, task.id);
    await this.saveAtelier(a);
    if (by === "humain") {
      const paths = this.collectMediaPaths(media, text);
      const pilotCid = a.pilotConversationId || await this.ensureAtelierChef(a, "pilote");
      const prompt =
        `Commentaire de l'humain sur ${task.id} (« ${task.title} », statut ${task.status}) :\n« ${clean} »\n` +
        `Agis si nécessaire (lire_tache_atelier, modifier_tache_atelier, creer_tache_atelier ou commenter_tache_atelier).`;
      const content = paths.length
        ? await this.withMedia(prompt, paths, { supportsVideo: this.conversationSupportsVideo(pilotCid) })
        : prompt;
      void this.tellAtelierChef(a, `comment:${task.id}:${now}`, content);
    }
    return this.atelierView(id);
  }

  async actionAtelierTask(id: string, taskId: string, action: string, note: string | null = null, by = "humain", media: string[] = []) {
    const a = this.getAtelier(id);
    const u = this.usineOf(a);
    const task = u.tasks.find((t) => t.id === taskId);
    if (!task) throw new Error(`Ticket introuvable : ${taskId}`);
    task.status = normalizeAtelierTaskStatus(task.status);
    const active = ATELIER_FACTORY_STATUSES.includes(task.status);
    const now = Date.now();

    if (action === "arreter") {
      if (!active) throw new Error(`${task.id} n'est pas en cours d'exécution.`);
      for (const cid of [task.workerConversationId, task.review?.conversationId]) {
        if (cid) await (await this.conversation(cid)).abort(ctx).catch(() => {});
      }
      const prevPhase = task.phase ?? "preparation";
      task.status = "bloque";
      task.failedPhase = prevPhase;
      task.phase = "echec";
      task.error = `arrêté par ${by}`;
      task.endedAt = now;
      task.updatedAt = now;
      const runRec = this.currentAtelierTaskRun(task);
      if (runRec && runRec.status === "running") {
        runRec.status = "aborted";
        runRec.failedPhase = prevPhase;
        runRec.phase = "echec";
        runRec.error = task.error;
        runRec.endedAt = now;
      }
      task.journal.push({ at: now, by, text: note ? `arrêté : ${note}` : "arrêté" });
      this.atelierLog(a, "run", "warn", `${task.id} arrêté par ${by}`, task.id);
      await this.saveAtelier(a);
      this.event(null, "atelier", "warn", `${a.id}/${task.id} arrêté`);
      return this.atelierView(id);
    }

    if (action === "relancer") {
      if (active) throw new Error(`${task.id} est en cours d'exécution : arrête-le d'abord.`);
      task.status = "pret";
      task.assignee = "ouvrier";
      task.phase = null;
      task.failedPhase = null;
      task.attempts = 0;
      task.error = null;
      task.review = null;
      task.endedAt = null;
      task.updatedAt = now;
      if (u.phase !== "production") u.phase = "production";
      task.journal.push({ at: now, by, text: note ? `relancé : ${note}` : "relancé" });
      this.atelierLog(a, "ticket", "info", `${task.id} relancé par ${by}`, task.id);
      await this.saveAtelier(a);
      this.event(null, "atelier", "info", `${a.id}/${task.id} relancé`);
      void this.tick();
      return this.atelierView(id);
    }

    if (action === "abandonner") {
      if (active) throw new Error(`${task.id} est en cours : arrête-le avant de l'abandonner.`);
      task.status = "abandonne";
      task.endedAt = now;
      task.updatedAt = now;
      task.journal.push({ at: now, by, text: note ? `abandonné : ${note}` : "abandonné" });
      this.atelierLog(a, "ticket", "warn", `${task.id} abandonné par ${by}`, task.id);
      await this.saveAtelier(a);
      return this.atelierView(id);
    }

    if (action === "chef") {
      if (task.status !== "bloque" && task.status !== "brouillon") {
        throw new Error(`${task.id} : la remontée au chef d'atelier ne s'applique qu'aux tickets bloqués ou brouillons.`);
      }
      task.journal.push({ at: now, by, text: note ? `remonté au chef d'atelier : ${note}` : "remonté au chef d'atelier" });
      task.updatedAt = now;
      this.atelierLog(a, "chef", "info", `${task.id} remonté au chef d'atelier`, task.id);
      await this.saveAtelier(a);
      await this.tellAtelierChef(
        a,
        `escalade:${task.id}:${now}`,
        `L'humain te remonte le ticket ${task.id} (« ${task.title} », pièce « ${task.piece} », statut ${task.status}).\n` +
          (task.error ? `Dernier échec : ${task.error}\n` : "") +
          (note ? `Consigne de l'humain : ${note}\n` : "") +
          `Inspecte-le avec lire_tache_atelier, corrige les critères/dimensions ou découpe en plus petits tickets, puis repasse en « pret ».`,
        domainForAtelierTaskType(task.type),
      );
      return this.atelierView(id);
    }

    if (action === "valider") {
      if (task.status !== "test_humain") throw new Error(`${task.id} n'attend pas de validation humaine.`);
      task.status = "termine";
      task.phase = "fini";
      task.endedAt = now;
      task.updatedAt = now;
      task.journal.push({ at: now, by, text: note ? `validé par l'humain : ${note}` : "validé par l'humain" });
      this.atelierLog(a, "validation", "ok", `${task.id} validé par l'humain`, task.id);
      const msRes = this.syncAtelierMilestones(a);
      await this.saveAtelier(a);
      this.notifyAtelierMilestonesReady(a, msRes.readyForHuman);
      void this.tellAtelierChef(
        a,
        `test-ok:${task.id}:${now}`,
        `L'humain a VALIDÉ ${task.id} (« ${task.title} »)${note ? ` : « ${note} »` : ""}. L'asset est prêt pour validation finale ou nouveau cycle si besoin.`,
        domainForAtelierTaskType(task.type),
      );
      return this.atelierView(id);
    }

    if (action === "refuser") {
      if (task.status !== "test_humain") throw new Error(`${task.id} n'attend pas de validation humaine.`);
      if (!note?.trim()) throw new Error("Explique ce qui ne va pas pour que le chef d'atelier crée les retouches.");
      task.status = "bloque";
      task.error = `refus humain : ${note.trim()}`;
      task.endedAt = now;
      task.updatedAt = now;
      task.journal.push({ at: now, by, text: `refusé par l'humain : ${note.trim()}` });
      this.atelierLog(a, "validation", "warn", `${task.id} refusé : ${note.trim()}`, task.id);
      await this.saveAtelier(a);
      const refMedia = this.collectMediaPaths(media, note.trim());
      const domain = domainForAtelierTaskType(task.type);
      const targetCid = a.pilotConversationId || a.conversationId || await this.ensureAtelierChef(a, domain);
      const prompt =
        `L'humain a REFUSÉ ${task.id} (« ${task.title} ») :\n« ${note.trim()} »\n` +
        `Transforme chaque remarque en tickets de ton domaine avec des critères chiffrés, puis crée un nouveau ticket « test_humain » une fois livrés.`;
      await this.tellAtelierChef(
        a,
        `test-ko:${task.id}:${now}`,
        refMedia.length ? await this.withMedia(prompt, refMedia, { supportsVideo: this.conversationSupportsVideo(targetCid) }) : prompt,
        domain,
      );
      return this.atelierView(id);
    }

    throw new Error(`Action inconnue : ${action}`);
  }

  async deleteAtelierTask(id: string, taskId: string) {
    const a = this.getAtelier(id);
    const u = this.usineOf(a);
    const idx = u.tasks.findIndex((t) => t.id === taskId);
    if (idx < 0) throw new Error(`Ticket introuvable : ${taskId}`);
    const task = u.tasks[idx]!;
    if (ATELIER_FACTORY_STATUSES.includes(normalizeAtelierTaskStatus(task.status))) {
      throw new Error(`${task.id} est en cours : arrête-le avant de le supprimer.`);
    }
    u.tasks.splice(idx, 1);
    for (const other of u.tasks) other.depends = other.depends.filter((d) => d !== taskId);
    const msRes = this.syncAtelierMilestones(a);
    await this.saveAtelier(a);
    this.notifyAtelierMilestonesReady(a, msRes.readyForHuman);
    return this.atelierView(id);
  }

  protected async createAtelierTaskFromAgent(cid: number, input: CreateAtelierTaskArgs): Promise<string> {
    this.requireAtelierDomain(cid, "pilote", "Créer un ticket d'atelier");
    const a = this.atelierOfConversation(cid);
    const u = this.usineOf(a);
    const demandes = u.demandes ?? [];
    let demand: AtelierDemand | undefined;
    if (input.demande_id?.trim()) {
      const want = input.demande_id.trim().toUpperCase();
      demand = demandes.find((d) => d.id === want);
      if (!demand) throw new Error(`Demande introuvable : ${want}`);
    } else {
      const openDemands = demandes.filter((d) => d.status === "nouvelle");
      const senders = [...new Set(openDemands.map((d) => d.from))];
      if (senders.length === 1) demand = openDemands[openDemands.length - 1];
    }
    const requestedType: AtelierTaskType = input.type ?? (demand?.from === "animation" ? "animation" : demand?.from === "texture" ? "texture" : "piece");
    if (demand) {
      const allowed = ATELIER_DOMAIN_TASK_TYPES[demand.from];
      if (!allowed.includes(requestedType)) {
        const chefName = demand.from === "animation" ? "Chef Animations" : demand.from === "texture" ? "Chef Textures" : "Chef Modèle 3D";
        throw new Error(
          `Refusé : la demande ${demand.id} émane du ${chefName} (types autorisés : ${allowed.filter((t) => t !== "test_humain").join(", ")}). ` +
          `Impossible de créer un ticket « ${requestedType} » hors périmètre.`,
        );
      }
    }
    const forcedPiece = requestedType === "animation" ? "assemblage" : input.piece;
    if (["retouche", "texture", "assemblage"].includes(requestedType)) {
      const targetPiece = slugPiece(forcedPiece);
      const activePieces = new Set(a.versions.map(pieceOf));
      const wasDeleted = !!(targetPiece && targetPiece !== "assemblage" && !activePieces.has(targetPiece) && (a.archivedVersions ?? []).some((v) => pieceOf(v) === targetPiece));
      if (wasDeleted) {
        throw new Error(
          `Refusé : la pièce « ${targetPiece} » a été supprimée par l'humain. N'y fais plus référence ; travaille uniquement avec les pièces actuelles : ${[...activePieces].join(", ") || "aucune"}.`,
        );
      }
    }
    const task = await this.createAtelierTask(a.id, {
      ...input,
      type: requestedType,
      piece: forcedPiece,
      ...(demand?.images?.length ? { images: [...demand.images] } : {}),
      sourceDemandId: demand?.id ?? null,
    }, "atelier");
    return `Ticket ${task.id} (${task.type ?? "piece"}) créé (${task.status}) pour « ${task.piece} ».`;
  }

  protected listAtelierTasksForAgent(cid: number, filters: ListAtelierTasksArgs = {}): string {
    const a = this.atelierOfConversation(cid);
    let tasks = (a.usine?.tasks ?? []).map((t) => ({ ...t, status: normalizeAtelierTaskStatus(t.status) }));
    if (filters.statut) tasks = tasks.filter((t) => t.status === normalizeAtelierTaskStatus(filters.statut!));
    if (filters.type) tasks = tasks.filter((t) => (t.type ?? "piece") === filters.type);
    if (filters.piece) tasks = tasks.filter((t) => t.piece === slugPiece(filters.piece!));
    if (!tasks.length) return "Aucun ticket dans cet atelier.";
    return tasks.map((t) =>
      `- ${t.id} [${t.status}${t.phase ? `/${t.phase}` : ""}] (${t.type ?? "piece"}, p${t.priority}, pièce ${t.piece}${t.milestone ? `, jalon ${t.milestone}` : ""}) : ${t.title}` +
      (t.depends.length ? ` — dépend de ${t.depends.join(", ")}` : "") +
      (t.producedVersion ? ` → v${t.producedVersion}` : "") +
      (t.snapshotId ? ` (snapshot ${t.snapshotId})` : "") +
      (t.error ? ` · erreur : ${t.error}` : ""),
    ).join("\n");
  }

  protected readAtelierTaskForAgent(cid: number, taskId: string): string {
    const a = this.atelierOfConversation(cid);
    const task = (a.usine?.tasks ?? []).find((t) => t.id === taskId);
    if (!task) throw new Error(`Ticket introuvable : ${taskId}`);
    const rv = task.review;
    return [
      `${task.id} [${normalizeAtelierTaskStatus(task.status)}${task.phase ? `/${task.phase}` : ""}] (${task.type ?? "piece"}, p${task.priority}${task.milestone ? `, jalon ${task.milestone}` : ""}) — ${task.title}`,
      `pièce : ${task.piece}${task.dimensions ? ` · dimensions : ${task.dimensions}` : ""}${task.couleur ? ` · couleur : ${task.couleur}` : ""}`,
      `dépendances : ${task.depends.join(", ") || "aucune"} · tentatives : ${task.attempts}/${task.maxAttempts}`,
      `version produite : ${task.producedVersion ? `v${task.producedVersion}` : "—"} · snapshot : ${task.snapshotId ?? "—"}`,
      "",
      `## Objectif\n${task.description}`,
      task.criteres.length ? `\n## Critères\n${task.criteres.map((c) => `- ${c}`).join("\n")}` : "",
      task.error ? `\n## Erreur\n${task.error}` : "",
      task.feedback ? `\n## Retour\n${task.feedback}` : "",
      task.gates?.length ? `\n## Contrôles\n${task.gates.map((g) => `- ${g.ok ? "OK" : "KO"} ${g.name}${g.detail ? ` : ${g.detail}` : ""}`).join("\n")}` : "",
      rv ? `\n## Relecture (${rv.verdict ?? rv.status})\n${rv.summary ?? ""}\n${rv.points.map((p) => `- [${p.ok ? "OK" : p.bloquant ? "BLOQUANT" : "KO"}] ${p.texte}`).join("\n")}` : "",
      task.journal.length ? `\n## Journal récent\n${task.journal.slice(-10).map((j) => `- [${j.by}] ${j.text}`).join("\n")}` : "",
    ].filter(Boolean).join("\n");
  }

  protected async commentAtelierTaskFromAgent(cid: number, input: CommentAtelierTaskArgs): Promise<string> {
    const a = this.atelierOfConversation(cid);
    await this.commentAtelierTask(a.id, input.id, input.texte, "atelier");
    return `Commentaire ajouté à ${input.id}.`;
  }

  protected async updateAtelierTaskFromAgent(cid: number, input: UpdateAtelierTaskArgs): Promise<string> {
    this.requireAtelierDomain(cid, "pilote", "Modifier un ticket d'atelier");
    const a = this.atelierOfConversation(cid);
    await this.updateAtelierTask(a.id, input.id, {
      ...(input.titre !== undefined ? { titre: input.titre } : {}),
      ...(input.type !== undefined ? { type: input.type } : {}),
      ...(input.piece !== undefined ? { piece: input.piece } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.dimensions !== undefined ? { dimensions: input.dimensions } : {}),
      ...(input.couleur !== undefined ? { couleur: input.couleur } : {}),
      ...(input.criteres !== undefined ? { criteres: input.criteres } : {}),
      ...(input.dependances !== undefined ? { dependances: input.dependances } : {}),
      ...(input.priorite !== undefined ? { priorite: input.priorite } : {}),
      ...(input.reflexion !== undefined ? { thinking: input.reflexion } : {}),
      ...(input.statut !== undefined ? { status: input.statut } : {}),
      ...(input.jalon !== undefined ? { milestone: input.jalon } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
    }, "atelier");
    return `Ticket ${input.id} mis à jour.`;
  }

  async delegateAtelierFromPilot(args: DelegateAtelierArgs): Promise<string> {
    if (args.ticket_id && !this.tickets.get(args.ticket_id)) {
      throw new Error(`Ticket lié introuvable : ${args.ticket_id}`);
    }
    const a = await this.createAtelier({
      titre: args.titre,
      description: args.description,
      kind: args.kind ?? "modele",
      cible: args.cible ?? null,
      usage: args.usage ?? "",
      deleguePar: "pilote",
      sourceTicketId: args.ticket_id ?? null,
      initialTasks: args.taches,
    });
    if (args.ticket_id) {
      this.tickets.appendJournal(args.ticket_id, "pilote", `asset délégué à l'atelier ${a.id} (« ${a.titre} »)`);
    }
    return `Atelier ${a.id} ouvert (« ${a.titre} »)${args.taches?.length ? ` avec ${args.taches.length} mini-ticket(s) prêt(s) pour les ouvriers libres` : ""}. Tu peux suivre sa progression via lister_ateliers.`;
  }

  listAteliersForPilot(): string {
    const list = this.listAteliers();
    if (!list.length) return "Aucun atelier ouvert.";
    return list.map((a) => {
      const tasks = a.usine?.tasks ?? [];
      const done = tasks.filter((t) => t.status === "termine").length;
      const busy = tasks.filter((t) => ATELIER_FACTORY_STATUSES.includes(normalizeAtelierTaskStatus(t.status))).length;
      const snaps = a.snapshots?.length ?? 0;
      return `- ${a.id} [${a.statut}] « ${a.titre} » (${a.kind}${a.deleguePar === "pilote" ? ", délégué par pilote" : ""})` +
        ` · ${a.versions.length} version(s) · ${tasks.length} tâche(s) (${done} finie(s), ${busy} active(s)) · ${snaps} snapshot(s)` +
        (a.ticketId ? ` → ticket ${a.ticketId}` : "");
    }).join("\n");
  }

  protected async startAtelierTask(a: Atelier, task: AtelierTask) {
    const now = Date.now();
    task.attempts++;
    task.status = "en_cours";
    task.phase = "preparation";
    task.failedPhase = null;
    task.phaseTimes = { preparation: now };
    task.gates = [];
    task.apercu = null;
    task.error = null;
    task.review = null;
    task.startedAt ??= now;
    task.endedAt = null;
    task.updatedAt = now;
    task.runs ??= [];
    task.runs.push({
      attempt: task.attempts,
      status: "running",
      phase: "preparation",
      failedPhase: null,
      phaseTimes: { preparation: now },
      gates: [],
      review: null,
      workerConversationId: task.workerConversationId,
      apercu: null,
      producedVersion: null,
      snapshotId: null,
      error: null,
      startedAt: now,
      endedAt: null,
    });
    if (task.runs.length > 20) task.runs.splice(0, task.runs.length - 20);
    task.journal.push({ at: now, by: "usine", text: `tentative ${task.attempts}/${task.maxAttempts}` });
    this.atelierLog(a, "run", "info", `${task.id} lancé (${task.piece}, tentative ${task.attempts}/${task.maxAttempts})`, task.id);
    await this.saveAtelier(a);
    this.event(null, "atelier", "info", `${a.id}/${task.id} lancé (${task.piece}, tentative ${task.attempts}/${task.maxAttempts})`);
    void this.driveAtelierTask(a.id, task.id);
  }

  protected async failAtelierTask(a: Atelier, task: AtelierTask, error: string, feedback: string | null) {
    const now = Date.now();
    const prevPhase = task.phase && task.phase !== "fini" && task.phase !== "echec" ? task.phase : "travail";
    task.feedback = feedback;
    task.error = error;
    task.failedPhase = prevPhase;
    task.phase = "echec";
    task.updatedAt = now;
    const runRec = this.currentAtelierTaskRun(task);
    if (runRec) {
      runRec.status = "ko";
      runRec.failedPhase = prevPhase;
      runRec.phase = "echec";
      runRec.error = error;
      runRec.review = task.review ? clone(task.review) : runRec.review;
      runRec.gates = task.gates ? clone(task.gates) : runRec.gates;
      runRec.apercu = task.apercu ?? runRec.apercu;
      runRec.endedAt = now;
    }
    task.journal.push({ at: now, by: "usine", text: `échec (tentative ${task.attempts}/${task.maxAttempts}) : ${error}` });
    if (task.attempts >= task.maxAttempts) {
      task.status = "bloque";
      task.endedAt = now;
      this.atelierLog(a, "run", "error", `${task.id} bloqué (${prevPhase}) : ${error}`, task.id);
      this.event(null, "atelier", "error", `${a.id}/${task.id} bloqué : ${error}`);
      void this.tellAtelierChef(
        a,
        `bloque:${task.id}:${task.attempts}:${now}`,
        `${task.id} (${task.type ?? "piece"} · pièce « ${task.piece} ») est BLOQUÉ après ${task.attempts} tentatives (${prevPhase}) : ${error}.\n` +
          (feedback ? `Dernier retour :\n${feedback}\n` : "") +
          `Lis le ticket (lire_tache_atelier), corrige les critères/dimensions ou découpe, puis repasse-le « pret ».`,
        domainForAtelierTaskType(task.type),
      );
    } else {
      task.status = "pret";
      this.atelierLog(a, "run", "warn", `${task.id} en échec (${prevPhase}) : ${error}`, task.id);
      this.event(null, "atelier", "warn", `${a.id}/${task.id} en échec : ${error}`);
    }
    await this.saveAtelier(a);
    void this.tick();
  }

  protected findAtelierTextureArtifact(a: Atelier, piece: string, cwd: string) {
    const slug = slugPiece(a.titre.normalize("NFD").replace(/[\u0300-\u036f]/g, "")) || a.id.toLowerCase();
    const texCands = [
      `game/assets/textures/${slug}_${piece}.png`,
      `game/assets/textures/${piece}.png`,
      `.cache/assets/${slug}_${piece}.png`,
      `.cache/assets/${piece}.png`,
    ];
    for (const dirRel of ["game/assets/textures", ".cache/assets"]) {
      const absDir = join(cwd, dirRel);
      if (!existsSync(absDir)) continue;
      for (const f of readdirSync(absDir)) {
        if (/\.(png|jpe?g|webp)$/i.test(f) && (f.startsWith(`${piece}.`) || f.includes(`_${piece}.`))) {
          const rel = `${dirRel}/${f}`;
          if (!texCands.includes(rel)) texCands.push(rel);
        }
      }
    }
    const found = texCands
      .map((rel) => ({ rel, abs: join(cwd, rel) }))
      .filter((x) => existsSync(x.abs) && statSync(x.abs).isFile())
      .sort((p, q) => statSync(q.abs).mtimeMs - statSync(p.abs).mtimeMs)[0] ?? null;
    return { tex: found, expectedTex: texCands[0]! };
  }

  protected findAtelierTaskArtifacts(a: Atelier, piece: string, cwd: string) {
    const slug = slugPiece(a.titre.normalize("NFD").replace(/[\u0300-\u036f]/g, "")) || a.id.toLowerCase();
    const glbCands = [`game/assets/models/${slug}_${piece}.glb`, `game/assets/models/${piece}.glb`];
    const modelsDir = join(cwd, "game/assets/models");
    if (existsSync(modelsDir)) {
      for (const f of readdirSync(modelsDir)) {
        if (/\.glb$/i.test(f) && (f === `${piece}.glb` || f.endsWith(`_${piece}.glb`))) {
          const rel = `game/assets/models/${f}`;
          if (!glbCands.includes(rel)) glbCands.push(rel);
        }
      }
    }
    const existingGlbs = glbCands
      .map((rel) => ({ rel, abs: join(cwd, rel) }))
      .filter((x) => existsSync(x.abs) && statSync(x.abs).isFile())
      .sort((p, q) => statSync(q.abs).mtimeMs - statSync(p.abs).mtimeMs);
    const glb = existingGlbs[0] ?? null;

    const scultaCands = [`game/assets/sculta/${slug}/${piece}.sculta`, `game/assets/sculta/${piece}.sculta`];
    const sculta = scultaCands.map((rel) => ({ rel, abs: join(cwd, rel) })).find((x) => existsSync(x.abs) && statSync(x.abs).isFile()) ?? null;

    const pngCands = [
      ...(glb ? [`.cache/assets/${basename(glb.rel, ".glb")}.png`] : []),
      `.cache/assets/${slug}_${piece}.png`,
      `.cache/assets/${piece}.png`,
    ];
    const png = pngCands.map((rel) => ({ rel, abs: join(cwd, rel) })).find((x) => existsSync(x.abs) && statSync(x.abs).isFile()) ?? null;
    return { glb, sculta, png, expectedGlb: glbCands[0]!, expectedSculta: scultaCands[1]!, expectedPng: pngCands[0]! };
  }

  protected async driveAtelierTask(atelierId: string, taskId: string) {
    const key = `${atelierId}:${taskId}`;
    if (this.drivingAtelier.has(key)) return;
    this.drivingAtelier.add(key);
    try {
      for (;;) {
        if (this.closing) return;
        const a = this.ateliers.get(atelierId);
        const task = a?.usine?.tasks.find((t) => t.id === taskId);
        if (!a || !task) return;
        task.status = normalizeAtelierTaskStatus(task.status);
        if (!ATELIER_FACTORY_STATUSES.includes(task.status)) return;
        if (a.statut !== "en_cours") {
          task.status = "bloque"; task.phase = "echec"; task.error = `atelier ${a.statut}`; task.endedAt = Date.now();
          await this.saveAtelier(a);
          return;
        }
        const taskType: AtelierTaskType = task.type ?? "piece";

        if (task.phase === "preparation") {
          if (!a.worktree || !existsSync(a.worktree)) throw new Error("copie de travail introuvable");
          this.syncReferenceImages(a);
          this.setAtelierTaskPhase(task, "travail");
          await this.saveAtelier(a);
        }

        if (task.phase === "travail") {
          const runRec = this.currentAtelierTaskRun(task);
          if (runRec && runRec.startAssemblageRev === undefined) {
            runRec.startAssemblageRev = a.assemblage?.rev ?? 0;
            await this.saveAtelier(a);
          }
          if (!task.workerConversationId) {
            const wCfg = this.resolveAtelierRoleConfig(a, this.staffRoleForAtelierTask(taskType, "worker"));
            await this.newConversation({
              role: "ouvrier", title: `Atelier ${a.id} · ${task.id} (${taskType} · ${task.piece})`, ticketId: null, cwd: a.worktree,
              provider: wCfg.provider, model: wCfg.model,
              thinking: task.thinking ?? wCfg.thinking,
              spec: { type: "asset", atelierWorker: true, atelierTaskType: taskType },
              attach: (cid) => (task.workerConversationId = cid),
            });
            if (runRec) runRec.workerConversationId = task.workerConversationId;
            await this.saveAtelier(a);
          }
          const prevV = this.pieceVersion(a, task.piece);
          const slug = slugPiece(a.titre.normalize("NFD").replace(/[\u0300-\u036f]/g, "")) || a.id.toLowerCase();
          const outGlb = `game/assets/models/${slug}_${task.piece}.glb`;
          const outSculta = `game/assets/sculta/${slug}/${task.piece}.sculta`;
          const outPng = `.cache/assets/${slug}_${task.piece}.png`;
          const outTex = `game/assets/textures/${slug}_${task.piece}.png`;
          const ruleLines = taskType === "texture"
            ? [
                `- Périmètre STRICT : tu ne modifies AUCUNE géométrie, aucun placement ni aucune animation.`,
                `- Écris une texture PNG raccordable dans \`${outTex}\`, puis applique-la avec \`assembler\` (champ \`materiaux\` uniquement).`,
                `- Ouvre \`${outTex}\` avec \`read\` pour vérifier visuellement le rendu, puis appelle \`rapport\`.`,
              ]
            : taskType === "animation"
              ? [
                  `- Périmètre STRICT : tu NE CRÉES et NE MODIFIES AUCUNE pièce 3D (\`.sculta\`/\`.glb\`), AUCUN placement ni AUCUNE texture/matière de pièce.`,
                  `- Commence par \`inspecter_assemblage_atelier\` pour vérifier les placements, points et effets exacts disponibles.`,
                  `- Utilise \`definir_animation_atelier\` (outil recommandé non destructif) pour ajouter/mettre à jour un \`clip\`, des \`points\` et/ou des \`effets\` (ex. cône/cylindre/sphère/anneau avec \`ancre: "base_avant"\`, \`visibleAuRepos: false\`) sans écraser les autres clips.`,
                  `- Tu peux aussi utiliser \`previsualiser_animation\` pour contrôler la séquence sous un angle précis avant \`rapport\`.`,
                ]
              : taskType === "assemblage"
                ? [
                    `- Périmètre STRICT : placements, versions et couleurs unies uniquement (aucune texture ni animation).`,
                    `- Appelle \`assembler\`, vérifie la planche 4 vues renvoyée, puis appelle \`rapport\`.`,
                  ]
                : [
                    `- Si la pièce « ${task.piece} » existe déjà, appelle d'abord \`lire_source_piece_atelier\` (et \`inspecter_assemblage_atelier\`) et pars de ce script .sculta réel (ne recrée pas une autre forme !).`,
                    `- Écris/édite le script sculta dans \`${outSculta}\` puis construis \`${outGlb}\` et l'aperçu \`${outPng}\` avec \`three_asset\` (ou utilise \`generer_piece\` si des références ont été mesurées).`,
                    `- Couleur unie distincte : n'applique AUCUNE texture sans demande explicite.`,
                    `- Appelle \`mesurer_chevauchements_atelier\` puis \`previsualiser_dans_assemblage\` (4 vues et l'angle de la capture annotée) pour vérifier en situation qu'il n'y a ni morceau dans le vide ni traversement.`,
                    `- Ouvre \`${outPng}\` avec \`read\` pour vérifier visuellement avant de terminer, puis appelle \`rapport\`.`,
                    `- Ne touche qu'aux fichiers de la pièce « ${task.piece} ».`,
                  ];
          let sourceBlock = "";
          if ((taskType === "retouche" || taskType === "piece") && prevV?.source) {
            const prevSrcAbs = join(this.m.root, prevV.source);
            const wtSrcAbs = join(a.worktree, outSculta);
            if (existsSync(prevSrcAbs)) {
              if (!existsSync(wtSrcAbs)) {
                mkdirSync(dirname(wtSrcAbs), { recursive: true });
                copyFileSync(prevSrcAbs, wtSrcAbs);
              }
              try {
                const rawSrc = readFileSync(prevSrcAbs, "utf8");
                const clipped = rawSrc.length > 4000 ? `${rawSrc.slice(0, 4000)}\n# … (tronqué)` : rawSrc;
                sourceBlock =
                  `\n## Code source .sculta actuel de « ${task.piece} » (v${prevV.n}, copié dans \`${outSculta}\`)\n` +
                  `Pars impérativement de ce code existant et modifie uniquement la zone demandée sans remplacer la silhouette par une forme arbitraire :\n` +
                  `\`\`\`sculta\n${clipped}\n\`\`\`\n`;
              } catch { /* ignore */ }
            }
          }
          const brief =
            `# Ticket d'atelier ${task.id} (${taskType}) : ${task.title}\n` +
            `Atelier : ${a.id} (« ${a.titre} ») · Pièce cible : « ${task.piece} » · Tentative ${task.attempts}/${task.maxAttempts}\n` +
            (task.dimensions ? `Dimensions cibles : ${task.dimensions}\n` : "") +
            (task.couleur ? `Couleur unie imposée : ${task.couleur}\n` : "") +
            `\n## Objectif\n${task.description}\n\n` +
            (task.criteres.length ? `## Critères à respecter\n${task.criteres.map((c) => `- ${c}`).join("\n")}\n\n` : "") +
            (task.feedback ? `## Retour à corriger impérativement\n${task.feedback}\n\n` : "") +
            (prevV?.source ? `Source actuelle de la pièce : ${prevV.source} (version v${prevV.n})\n` : "") +
            sourceBlock +
            `## État actuel de l'assemblage\n${this.describeAssemblage(a, { includeUnplaced: taskType === "piece" || taskType === "retouche" || taskType === "assemblage", includeMaterials: taskType === "texture" })}\n\n` +
            `## Règles de fabrication\n- Dossier de travail : ${a.worktree}\n${ruleLines.join("\n")}`;
          const imgs = task.images.length ? task.images : (a.images ?? []);
          const content: UserInput = imgs.length
            ? await this.withMedia(brief, imgs, { supportsVideo: this.conversationSupportsVideo(task.workerConversationId!) })
            : brief;
          const timeoutMs = this.m.factory.workerTimeoutMin * 60_000;
          const res = await this.ask(task.workerConversationId!, content, `at:${a.id}:${task.id}:w:${task.attempts}`, timeoutMs);
          if (this.closing || (task.status as string) === "bloque") return;
          if (res === "timeout") {
            await this.failAtelierTask(a, task, `délai ouvrier dépassé (${this.m.factory.workerTimeoutMin} min)`, null);
            return;
          }
          task.status = "verification";
          this.setAtelierTaskPhase(task, "controles");
          await this.saveAtelier(a);
        }

        if (task.phase === "controles") {
          const gates: AtelierTaskGate[] = [];
          const runRec = this.currentAtelierTaskRun(task);
          const syncGates = () => {
            task.gates = gates;
            if (runRec) runRec.gates = clone(gates);
          };
          const freezePreview = (pngAbs: string | null) => {
            if (!pngAbs || !existsSync(pngAbs)) return false;
            const snapDir = join(this.m.factory.data, "atelier", a.id, "tasks");
            mkdirSync(snapDir, { recursive: true });
            const frozenAbs = join(snapDir, `${task.id}-a${task.attempts}.png`);
            copyFileSync(pngAbs, frozenAbs);
            task.apercu = relative(this.m.root, frozenAbs);
            if (runRec) runRec.apercu = task.apercu;
            return true;
          };

          if (taskType === "texture") {
            const tTex = Date.now();
            const foundTex = this.findAtelierTextureArtifact(a, task.piece, a.worktree);
            if (!foundTex.tex) {
              gates.push({ name: "Texture PNG", ok: false, durationMs: Date.now() - tTex, detail: `absente (${foundTex.expectedTex})` });
              syncGates();
              await this.failAtelierTask(a, task, `aucune texture produite pour « ${task.piece} »`, `Attendu ${foundTex.expectedTex}`);
              return;
            }
            freezePreview(foundTex.tex.abs);
            gates.push({ name: "Texture PNG", ok: true, durationMs: Date.now() - tTex, detail: foundTex.tex.rel });
            syncGates();
          } else if (taskType === "assemblage" || taskType === "animation") {
            const tAsm = Date.now();
            const baseGlbAbs = await this.ensureBaseAssemblageGlb(a);
            if (!baseGlbAbs || !existsSync(baseGlbAbs)) {
              gates.push({ name: "Assemblage .glb", ok: false, durationMs: Date.now() - tAsm, detail: "assemblage absent" });
              syncGates();
              await this.failAtelierTask(a, task, "assemblage .glb manquant", "Appelle l'outil assembler pour construire et vérifier l'assemblage.");
              return;
            }
            gates.push({ name: "Assemblage .glb", ok: true, durationMs: Date.now() - tAsm, detail: a.assemblage!.fichierBase ?? a.assemblage!.fichier ?? "assemblage" });
            if (taskType === "animation") {
              const tAn = Date.now();
              if (runRec?.startAssemblageRev !== undefined && a.assemblage!.rev <= runRec.startAssemblageRev) {
                gates.push({ name: "Animations glTF", ok: false, durationMs: Date.now() - tAn, detail: "aucune modification de l'assemblage (révision inchangée)" });
                syncGates();
                await this.failAtelierTask(
                  a,
                  task,
                  "aucune modification de l'assemblage : révision inchangée",
                  "Appelle definir_animation_atelier (ou assembler) avec le nouveau clip et/ou ses effets avant d'appeler rapport.",
                );
                return;
              }
              let glbAnims: ReturnType<typeof glbAnimationSummary> = [];
              try { glbAnims = glbAnimationSummary(readFileSync(baseGlbAbs)); } catch { /* ignore */ }
              const memAnimCount = a.assemblage!.animations?.length ?? 0;
              const targetIdx = this.targetAnimationClipIndex(a, task);
              const targetAnim = glbAnims[targetIdx] ?? glbAnims.at(-1);
              if (!glbAnims.length || memAnimCount <= 0) {
                gates.push({ name: "Animations glTF", ok: false, durationMs: Date.now() - tAn, detail: "aucun clip d'animation glTF exporté" });
                syncGates();
                await this.failAtelierTask(a, task, "aucune animation produite", "Appelle l'outil assembler avec au moins un clip valide dans animations[].");
                return;
              }
              if (!targetAnim || targetAnim.movingChannels <= 0) {
                gates.push({ name: "Animations glTF", ok: false, durationMs: Date.now() - tAn, detail: `animation statique (${targetAnim?.name ?? "?"} : aucun mouvement détecté)` });
                syncGates();
                await this.failAtelierTask(a, task, "animation statique : aucun mouvement détecté", `Le clip « ${targetAnim?.name ?? "?"} » ne bouge pas entre t=0 et t=1. Vérifie les clés de rotation/position/échelle.`);
                return;
              }
              gates.push({
                name: "Animations glTF",
                ok: true,
                durationMs: Date.now() - tAn,
                detail: `${glbAnims.length} clip(s) glTF · ${targetAnim.name} (${targetAnim.movingChannels} canal(aux) animé(s))`,
              });
            }
            const tPng = Date.now();
            await this.renderAssemblage(a, "base").catch(() => null);
            const pngAbs = a.assemblage!.apercuBase ? join(this.m.root, a.assemblage!.apercuBase) : null;
            const okPng = freezePreview(pngAbs);
            gates.push({ name: "Planche 4 vues", ok: okPng, durationMs: Date.now() - tPng, detail: okPng ? "rendu à jour" : "non généré" });
            syncGates();
          } else {
            const tGlb = Date.now();
            const found = this.findAtelierTaskArtifacts(a, task.piece, a.worktree);
            if (!found.glb) {
              gates.push({ name: "Modèle .glb", ok: false, durationMs: Date.now() - tGlb, detail: `absent (${found.expectedGlb})` });
              syncGates();
              await this.failAtelierTask(a, task, `aucun .glb produit pour « ${task.piece} »`, `Aucun fichier .glb trouvé (attendu ${found.expectedGlb}). Produis le modèle avec three_asset avant d'appeler rapport.`);
              return;
            }
            gates.push({ name: "Modèle .glb", ok: true, durationMs: Date.now() - tGlb, detail: found.glb.rel });

            if (found.sculta) {
              const tSc = Date.now();
              try {
                await this.checkScultaContacts(found.sculta.abs, a.worktree, false);
                gates.push({ name: "Contacts .sculta", ok: true, durationMs: Date.now() - tSc, detail: "toutes les pièces reliées" });
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                gates.push({ name: "Contacts .sculta", ok: false, durationMs: Date.now() - tSc, detail: msg.slice(0, 120) });
                syncGates();
                await this.failAtelierTask(a, task, "pièces flottantes dans .sculta", msg);
                return;
              }
            }

            const tPng = Date.now();
            let pngAbs = found.png?.abs ?? null;
            if (!pngAbs || statSync(pngAbs).mtimeMs + 1500 < statSync(found.glb.abs).mtimeMs) {
              const genPngAbs = join(a.worktree, found.png?.rel ?? found.expectedPng);
              mkdirSync(dirname(genPngAbs), { recursive: true });
              const err = await renderGlb(this.m.root, found.glb.abs, genPngAbs);
              if (!err && existsSync(genPngAbs)) pngAbs = genPngAbs;
            }
            if (freezePreview(pngAbs)) {
              gates.push({ name: "Aperçu PNG", ok: true, durationMs: Date.now() - tPng, detail: basename(task.apercu!) });
            } else {
              gates.push({ name: "Aperçu PNG", ok: false, durationMs: Date.now() - tPng, detail: "non généré" });
            }

            const tBud = Date.now();
            const budgetWarn = this.checkGlbBudget(found.glb.abs);
            let budgetDetail = "";
            try {
              const st = glbStats(readFileSync(found.glb.abs));
              budgetDetail = `${st.triangles} tris · ${Math.round(st.bytes / 1024)} Ko`;
            } catch { /* ignore */ }
            gates.push({ name: "Budget 3D", ok: !budgetWarn, durationMs: Date.now() - tBud, detail: budgetWarn ?? (budgetDetail || "conforme") });
            syncGates();

            if (budgetWarn) {
              task.journal.push({ at: Date.now(), by: "usine", text: `avertissement budget : ${budgetWarn}` });
            }
          }
          task.status = "revue";
          const nextPhase = a.usine?.autoReview !== false ? "relecture" : "integration";
          this.setAtelierTaskPhase(task, nextPhase);
          this.atelierLog(a, "controles", "info", `${task.id} contrôles OK (${gates.filter((g) => g.ok).length}/${gates.length})`, task.id);
          await this.saveAtelier(a);
        }

        if (task.phase === "relecture") {
          const valDir = join(this.m.factory.data, "atelier", a.id, "validation", `${task.id}-try${task.attempts}`);
          let extraPreviewAbs: string | null = null;
          let targetGlbAbs: string | null = null;
          let artifactLines: string[] = [];
          let overlapSummary = "";

          if (taskType === "texture") {
            const ft = this.findAtelierTextureArtifact(a, task.piece, a.worktree);
            if (!ft.tex) { await this.failAtelierTask(a, task, "texture absente en relecture", null); return; }
            extraPreviewAbs = ft.tex.abs;
            targetGlbAbs = await this.resolveValidationGlb(a, task, valDir);
            if (!targetGlbAbs) { await this.failAtelierTask(a, task, "assemblage texturé absent en relecture", null); return; }
            artifactLines = [
              `- Texture : ${ft.tex.rel}`,
              `- Assemblage GLB (texturé) : ${relative(this.m.root, targetGlbAbs)}`,
            ];
          } else if (taskType === "assemblage" || taskType === "animation") {
            targetGlbAbs = await this.resolveValidationGlb(a, task, valDir);
            if (!targetGlbAbs) { await this.failAtelierTask(a, task, "assemblage absent en relecture", null); return; }
            await this.renderAssemblage(a, "base").catch(() => null);
            artifactLines = [`- Assemblage GLB (couleurs d'origine) : ${relative(this.m.root, targetGlbAbs)}`];
          } else {
            const found = this.findAtelierTaskArtifacts(a, task.piece, a.worktree);
            if (!found.glb) { await this.failAtelierTask(a, task, "fichier .glb absent en relecture", null); return; }
            targetGlbAbs = await this.resolveValidationGlb(a, task, valDir);
            if (!targetGlbAbs) { await this.failAtelierTask(a, task, "assemblage candidat absent en relecture", null); return; }
            if (a.assemblage?.placements.length) {
              overlapSummary = this.computePieceOverlapsText(a, task.piece, found.glb.abs);
            }
            artifactLines = [
              `- GLB pièce : ${found.glb.rel}`,
              ...(found.sculta ? [`- Source : ${found.sculta.rel}`] : []),
              `- Assemblage GLB (couleurs d'origine) : ${relative(this.m.root, targetGlbAbs)}`,
            ];
          }

          const valCaptures: { label: string; path: string }[] = [];
          let asmMultiSheetAbs: string | null = null;
          const animClipIdx = taskType === "animation" ? this.targetAnimationClipIndex(a, task) : undefined;
          if (targetGlbAbs && existsSync(targetGlbAbs)) {
            const ma = await renderMultiAngleGlb(this.m.root, targetGlbAbs, valDir, {
              size: 448,
              animFrames: taskType === "animation",
              ...(animClipIdx !== undefined ? { clipIndex: animClipIdx } : {}),
            }).catch(() => ({ captures: [], sheet: null, error: null }));
            if (ma.sheet && existsSync(ma.sheet)) {
              asmMultiSheetAbs = ma.sheet;
              valCaptures.push({ label: "assemblage_6vues", path: relative(this.m.root, ma.sheet) });
            }
            for (const c of ma.captures) {
              if (!existsSync(c.path)) continue;
              const label = c.label.startsWith("anim_") ? c.label : `assemblage_${c.label}`;
              valCaptures.push({ label, path: relative(this.m.root, c.path) });
            }
          }
          const valCfg = this.resolveAtelierRoleConfig(a, this.staffRoleForAtelierTask(taskType, "review"));
          const canVideo = modelSupportsVideo(valCfg.model, valCfg.provider);
          let valVideoAbs: string | null = null;
          if (targetGlbAbs && existsSync(targetGlbAbs) && findFfmpeg()) {
            const vidFile = taskType === "animation" ? "anim_video.mp4" : "turntable_360.mp4";
            const outVidAbs = join(valDir, vidFile);
            const vres = await renderVideoGlb(this.m.root, targetGlbAbs, outVidAbs, {
              mode: taskType === "animation" ? "animation" : "turntable",
              ...(animClipIdx !== undefined ? { clipIndex: animClipIdx } : {}),
              split: taskType === "animation",
              frames: taskType === "animation" ? 28 : 24,
              fps: 10,
              size: taskType === "animation" ? 320 : 448,
            }).catch(() => ({ ok: false, frames: 0, bytes: 0, error: null }));
            if (vres.ok && existsSync(outVidAbs)) {
              valVideoAbs = outVidAbs;
              valCaptures.push({
                label: taskType === "animation" ? "anim_video" : "turntable_360",
                path: relative(this.m.root, outVidAbs),
              });
            }
          }
          task.validationCaptures = valCaptures;
          task.review = { conversationId: null, status: "running", verdict: null, points: [], summary: null };
          await this.newConversation({
            role: "relecteur", title: `Validation ${a.id} · ${task.id} (${taskType} · ${task.piece})`, ticketId: null, cwd: a.worktree,
            provider: valCfg.provider, model: valCfg.model, thinking: valCfg.thinking,
            spec: { atelierReview: true, atelierTaskType: taskType },
            attach: (cid) => (task.review!.conversationId = cid),
          });
          const runRec = this.currentAtelierTaskRun(task);
          if (runRec) {
            runRec.review = clone(task.review);
            runRec.validationCaptures = clone(valCaptures);
          }
          await this.saveAtelier(a);

          const animList = taskType === "animation" && (a.assemblage?.animations?.length ?? 0) > 0
            ? `\n## Clips d'animation dans le .glb (index cible : ${animClipIdx ?? 0})\n` +
              a.assemblage!.animations!.map((c, idx) => `- clip ${idx} : ${c.nom} (id ${c.id}, ${c.mode}, ${c.duree}s${idx === animClipIdx ? " ← CIBLE" : ""})`).join("\n") + "\n"
            : "";
          const report = task.workerConversationId ? this.reports.get(task.workerConversationId) : undefined;
          const reviewText =
            `# Validation visuelle multi-angles sur assemblage ${a.id} · ${task.id} (${taskType}) : ${task.title}\nPièce : ${task.piece}\n\n` +
            `## Objectif et critères\n${task.description}\n` +
            (task.criteres.length ? task.criteres.map((c) => `- ${c}`).join("\n") + "\n" : "") +
            `\n## Fichiers\n${artifactLines.join("\n")}\n` +
            animList +
            (overlapSummary ? `\n## Analyse géométrique dans l'assemblage\n${overlapSummary}\n` : "") +
            (valCaptures.length ? `\n## Captures multi-angles de l'assemblage (${valCaptures.length})\n${valCaptures.map((c) => `- ${c.label} : ${c.path}`).join("\n")}\n` : "") +
            `\n## Rapport de l'ouvrier\n${report ? `${report.fait}\nHypothèses : ${report.hypotheses.join(" ; ") || "aucune"}` : "(aucun rapport)"}\n\n` +
            (taskType === "animation"
              ? `Inspecte la vidéo d'animation${valVideoAbs && canVideo ? " (jointe en MP4)" : ""}, les vues de l'assemblage complet (assemblage_6vues) et les planches séquentielles anim_seq_34_* / anim_seq_arriere_* (0% → 25% → 50% → 75% → 100%). Appelle capturer_video_atelier ou capturer_angle_atelier (toujours sur l'assemblage complet) avec clip=${animClipIdx ?? 0} si besoin avant verdict.`
              : taskType === "texture"
                ? `Inspecte la texture PNG produite${valVideoAbs && canVideo ? ", la vidéo turntable 360° jointe" : ""} ET toutes les vues de l'assemblage complet texturé (assemblage_6vues, assemblage_arriere, assemblage_cote_gauche, assemblage_dessus, assemblage_dessous, assemblage_trois_quarts). Appelle capturer_angle_atelier ou capturer_video_atelier (toujours sur l'assemblage texturé) si un raccord ou angle demande un zoom avant verdict.`
                : `Examine attentivement${valVideoAbs && canVideo ? " la vidéo turntable 360° jointe et" : ""} les vues de l'assemblage complet (assemblage_6vues, assemblage_arriere, assemblage_cote_gauche, assemblage_dessus, assemblage_dessous, assemblage_trois_quarts). Appelle capturer_angle_atelier ou capturer_video_atelier (toujours sur l'assemblage complet) sous l'angle de la capture annotée ou mesurer_chevauchements_atelier, puis appelle verdict.`);

          const parts: UserInput = [{ type: "text", text: reviewText }];
          const attachedPaths = new Set<string>();
          const pushImg = (abs: string | null) => {
            if (!abs || attachedPaths.has(abs) || !existsSync(abs)) return;
            attachedPaths.add(abs);
            parts.push({ type: "image", data: readFileSync(abs).toString("base64"), mimeType: "image/png" });
          };
          if (valVideoAbs && canVideo && existsSync(valVideoAbs) && statSync(valVideoAbs).size <= MAX_VIDEO_BYTES) {
            attachedPaths.add(valVideoAbs);
            parts.push({ type: "image", data: readFileSync(valVideoAbs).toString("base64"), mimeType: "video/mp4" });
          }
          if (asmMultiSheetAbs) pushImg(asmMultiSheetAbs);
          if (extraPreviewAbs) pushImg(extraPreviewAbs);
          for (const c of valCaptures) {
            if (
              c.label.startsWith("anim_") ||
              c.label === "assemblage_arriere" ||
              c.label === "assemblage_cote_gauche" ||
              c.label === "assemblage_dessous" ||
              c.label === "assemblage_dessus" ||
              c.label === "assemblage_trois_quarts"
            ) {
              pushImg(join(this.m.root, c.path));
            }
          }
          const srcDemand = task.sourceDemandId ? a.usine?.demandes?.find((d) => d.id === task.sourceDemandId) : undefined;
          const imgs = task.images.length
            ? task.images
            : (srcDemand?.images?.length ? srcDemand.images : (taskType !== "animation" && a.images?.length ? a.images.slice(-2) : []));
          const timeoutMs = this.m.factory.reviewerTimeoutMin * 60_000;
          const askInput: UserInput = imgs.length
            ? [...parts, ...(await this.withMedia("", imgs, { supportsVideo: this.conversationSupportsVideo(task.review.conversationId!) }) as Exclude<UserInput, string>).slice(1)]
            : parts;
          await this.ask(task.review.conversationId!, askInput, `at:${a.id}:${task.id}:r:${task.attempts}`, timeoutMs);
          if (this.closing || (task.status as string) === "bloque") return;
          if (task.review.status === "running") {
            await this.ask(task.review.conversationId!, "Tu n'as pas appelé l'outil verdict. Appelle-le maintenant.", `at:${a.id}:${task.id}:r:${task.attempts}:relance`, timeoutMs);
          }
          if (task.review.status === "running") {
            task.review.status = "failed";
            task.review.summary = "aucun verdict rendu";
            if (runRec) runRec.review = clone(task.review);
            await this.saveAtelier(a);
            await this.failAtelierTask(a, task, "relecteur sans verdict", null);
            return;
          }
          if (runRec) runRec.review = clone(task.review);
          const blocking = task.review.points.filter((p) => !p.ok && (p.bloquant || this.m.agents.reviewPolicy === "unanime"));
          if (task.review.verdict === "correction" || blocking.length > 0) {
            const detail = blocking.length
              ? blocking.map((p, i) => `- Défaut ${i + 1} : ${p.texte}${p.fichier ? ` (${p.fichier})` : ""}`).join("\n")
              : (task.review.summary ?? "Correction demandée par le relecteur.");
            await this.failAtelierTask(a, task, `relecture : ${blocking.length || 1} point(s) à corriger`, detail);
            return;
          }
          this.setAtelierTaskPhase(task, "integration");
          this.atelierLog(a, "relecture", "ok", `${task.id} accepté en relecture`, task.id);
          await this.saveAtelier(a);
        }

        if (task.phase === "integration") {
          await this.atelierLock(a.id).lock(async () => {
            if (taskType === "texture") {
              const ft = this.findAtelierTextureArtifact(a, task.piece, a.worktree);
              if (!ft.tex) { await this.failAtelierTask(a, task, "texture absente à l'intégration", null); return; }
              const n = a.versions.length + 1;
              const dir = join(this.m.factory.data, "atelier", a.id, `v${n}`);
              mkdirSync(dir, { recursive: true });
              const dest = join(dir, basename(ft.tex.abs));
              copyFileSync(ft.tex.abs, dest);
              const rel = relative(this.m.root, dest);
              a.versions.push({ n, piece: task.piece, fichier: rel, source: null, apercu: rel, note: `${task.id} : ${task.title}`, at: Date.now() });
              task.apercu = rel;
              task.producedVersion = n;
            } else if (taskType === "assemblage" || taskType === "animation") {
              if (a.assemblage) {
                await this.rebuildAssemblage(a);
                const apercuRel = await this.renderAssemblage(a).catch(() => null);
                if (apercuRel) task.apercu = apercuRel;
              }
            } else {
              const found = this.findAtelierTaskArtifacts(a, task.piece, a.worktree);
              if (!found.glb) {
                await this.failAtelierTask(a, task, "fichier .glb absent à l'intégration", null);
                return;
              }
              const n = a.versions.length + 1;
              const dir = join(this.m.factory.data, "atelier", a.id, `v${n}`);
              mkdirSync(dir, { recursive: true });
              const keep = (abs: string) => {
                const dest = join(dir, basename(abs));
                copyFileSync(abs, dest);
                return relative(this.m.root, dest);
              };
              const beforePieces = new Set(a.versions.map(pieceOf));
              const v: AtelierVersion = {
                n,
                piece: task.piece,
                fichier: keep(found.glb.abs),
                source: found.sculta ? keep(found.sculta.abs) : null,
                apercu: found.png ? keep(found.png.abs) : null,
                note: `${task.id} : ${task.title}`,
                at: Date.now(),
              };
              a.versions.push(v);
              if (v.apercu) task.apercu = v.apercu;
              if (!a.assemblage && beforePieces.size && !beforePieces.has(task.piece)) {
                const as = this.assemblageOf(a);
                for (const x of beforePieces) as.placements.push({ id: `${x}-1`, piece: x, position: [0, 0, 0], rotation: [0, 0, 0], echelle: [1, 1, 1] });
              }
              if (a.assemblage) {
                const hasRealPieces = a.assemblage.placements.some((p) => p.piece !== "assemblage") || a.versions.some((v) => pieceOf(v) !== "assemblage");
                if ((task.piece !== "assemblage" || !hasRealPieces) && !a.assemblage.placements.some((p) => p.piece === task.piece)) {
                  const k = a.assemblage.placements.filter((p) => p.piece === task.piece).length + 1;
                  a.assemblage.placements.push({ id: `${task.piece}-${k}`, piece: task.piece, position: [0, 0, 0], rotation: [0, 0, 0], echelle: [1, 1, 1] });
                }
                this.pruneShadowAssemblagePiece(a);
                delete a.assemblage.versions[task.piece];
                await this.rebuildAssemblage(a);
                await this.renderAssemblage(a).catch(() => null);
              }
              task.producedVersion = n;
            }
            await this.saveAtelier(a);
            if (a.usine?.autoSnapshot !== false) {
              const snap = await this.createAtelierSnapshot(a.id, { source: "auto", label: `${task.id} : ${task.title}` });
              if (snap) task.snapshotId = snap.id;
            }
            const doneAt = Date.now();
            task.status = "termine";
            task.phase = "fini";
            task.endedAt = doneAt;
            task.updatedAt = doneAt;
            const runRec = this.currentAtelierTaskRun(task);
            if (runRec) {
              runRec.status = "ok";
              runRec.phase = "fini";
              runRec.producedVersion = task.producedVersion;
              runRec.snapshotId = task.snapshotId;
              runRec.apercu = task.apercu ?? runRec.apercu;
              runRec.endedAt = doneAt;
            }
            const vLabel = task.producedVersion ? `v${task.producedVersion}` : "assemblage";
            task.journal.push({ at: doneAt, by: "usine", text: `intégré (${vLabel})${task.snapshotId ? ` (snapshot ${task.snapshotId})` : ""}` });
            this.atelierLog(a, "integration", "ok", `${task.id} intégré (${vLabel})${task.snapshotId ? ` · snapshot ${task.snapshotId}` : ""}`, task.id);
            const msRes = this.syncAtelierMilestones(a);
            await this.saveAtelier(a);
            this.event(null, "atelier", "ok", `${a.id}/${task.id} terminé → ${vLabel}${task.snapshotId ? ` · snapshot ${task.snapshotId}` : ""}`);
            this.notifyAtelierMilestonesReady(a, msRes.readyForHuman);

            const workTasks = (a.usine?.tasks ?? []).filter((t) => t.type !== "test_humain" && t.status !== "abandonne");
            const hasHumanGate = (a.usine?.tasks ?? []).some((t) => t.type === "test_humain" && (t.status === "test_humain" || t.status === "termine"));
            if (!msRes.readyForHuman.length && workTasks.length > 0 && workTasks.every((t) => t.status === "termine") && !hasHumanGate) {
              void this.tellAtelierChef(
                a,
                `all-done:${a.id}:${workTasks.length}:${a.versions.length}`,
                `Tous les tickets de travail de ${a.id} sont TERMINÉS (${workTasks.length}). ` +
                  `Appelle assembler pour vérifier le rendu final complet (placements, couleurs unies distinctes, contacts, comparer_reference si références) ` +
                  `puis crée un ticket type="test_humain" avec les points à vérifier par l'humain.`,
              );
            }
          });
          void this.tick();
          return;
        }
      }
    } catch (e) {
      const a = this.ateliers.get(atelierId);
      const task = a?.usine?.tasks.find((t) => t.id === taskId);
      if (a && task && !this.closing) {
        await this.failAtelierTask(a, task, e instanceof Error ? e.message : String(e), null);
      }
    } finally {
      this.drivingAtelier.delete(key);
    }
  }

  // ---------------------------------------------------------------- snapshots complets d'atelier

  protected buildAtelierSnapshotState(a: Atelier) {
    if (a.assemblage) {
      const as = a.assemblage;
      const pieceNames = new Set<string>([...a.versions.map(pieceOf), ...as.placements.map((p) => p.piece)]);
      const versions: Record<string, number> = {};
      for (const piece of [...pieceNames].sort()) {
        const v = this.pieceVersion(a, piece);
        if (v) versions[piece] = v.n;
      }
      const assemblage = {
        placements: clone(as.placements) as Placement[],
        versions,
        materiaux: clone(as.materiaux) as Record<string, Reglage>,
        animations: clone(as.animations ?? []) as AnimationClip[],
        points: clone(as.points ?? []) as PointAttache[],
        effets: clone(as.effets ?? []) as EffetAnime[],
      };
      const resume = {
        pieces: new Set(assemblage.placements.map((p) => p.piece)).size || pieceNames.size,
        placements: assemblage.placements.length,
        textures: Object.values(assemblage.materiaux).filter((r) => !!(r.texture || r.projection)).length,
        animations: assemblage.animations.length,
        points: assemblage.points.length,
        ...(assemblage.effets.length ? { effets: assemblage.effets.length } : {}),
      };
      const fingerprint = createHash("sha1").update(JSON.stringify({ version: null, assemblage })).digest("hex");
      return { version: null as number | null, assemblage, resume, fingerprint };
    }
    const lastV = a.versions.at(-1)?.n ?? null;
    const resume = { pieces: lastV ? 1 : 0, placements: lastV ? 1 : 0, textures: 0, animations: 0, points: 0 };
    const fingerprint = createHash("sha1").update(JSON.stringify({ version: lastV, assemblage: null })).digest("hex");
    return { version: lastV, assemblage: null, resume, fingerprint };
  }

  /** Prend un snapshot complet (versions épinglées, placements, matériaux/textures, animations, points). */
  async createAtelierSnapshot(
    id: string,
    opts: { label?: string; source?: "auto" | "manuel"; force?: boolean } = {},
  ): Promise<AtelierSnapshot | null> {
    const a = this.getAtelier(id);
    const source = opts.source ?? "manuel";
    if (!a.versions.length) {
      if (source === "manuel") throw new Error("Aucune version à sauvegarder.");
      return null;
    }
    const state = this.buildAtelierSnapshotState(a);
    if (!opts.force && a.snapshots?.at(-1)?.fingerprint === state.fingerprint) return null;

    const next = (a.snapshotNext ?? 0) + 1;
    a.snapshotNext = next;
    const snapId = `S-${next}`;

    let apercu: string | null = null;
    const srcApercu =
      (a.assemblage?.apercu && existsSync(join(this.m.root, a.assemblage.apercu))) ? a.assemblage.apercu
        : (a.versions.at(-1)?.apercu && existsSync(join(this.m.root, a.versions.at(-1)!.apercu!))) ? a.versions.at(-1)!.apercu!
          : null;
    if (srcApercu) {
      const dir = join(this.m.factory.data, "atelier", a.id, "snapshots");
      mkdirSync(dir, { recursive: true });
      const dest = join(dir, `${snapId}.png`);
      copyFileSync(join(this.m.root, srcApercu), dest);
      apercu = relative(this.m.root, dest);
    }

    const rawNote = (a.versions.at(-1)?.note ?? "").trim();
    const shortNote = rawNote.length > 56 ? `${rawNote.slice(0, 55)}…` : rawNote;
    const label = (opts.label ?? "").trim()
      || (source === "manuel" ? `Snapshot ${snapId}` : (shortNote || `Assemblage r${a.assemblage?.rev ?? 0}`));

    const snap: AtelierSnapshot = {
      id: snapId,
      label,
      source,
      at: Date.now(),
      apercu,
      fingerprint: state.fingerprint,
      version: state.version,
      assemblage: state.assemblage,
      resume: state.resume,
    };
    a.snapshots ??= [];
    a.snapshots.push(snap);

    while (a.snapshots.length > 40) {
      const idx = a.snapshots.findIndex((s) => s.source === "auto");
      const dropIdx = idx >= 0 ? idx : 0;
      const [removed] = a.snapshots.splice(dropIdx, 1);
      if (removed?.apercu) rmSync(join(this.m.root, removed.apercu), { force: true });
    }

    await this.saveAtelier(a);
    this.event(null, "atelier", "info", `atelier ${a.id} : snapshot ${snapId} (${label})`);
    return snap;
  }

  /** Restaure l'état complet d'un snapshot d'atelier (crée d'abord une sauvegarde auto de l'état courant). */
  async restoreAtelierSnapshot(id: string, snapId: string) {
    const a = this.getAtelier(id);
    if (a.statut !== "en_cours") throw new Error(`Atelier ${id} : ${a.statut}`);
    const found = a.snapshots?.find((s) => s.id === snapId);
    if (!found) throw new Error(`Snapshot introuvable : ${snapId}`);
    const target = clone(found);

    if (a.versions.length) {
      await this.createAtelierSnapshot(id, { source: "auto", label: `Avant restauration de ${target.id}`, force: false });
    }

    if (target.assemblage) {
      if (a.archivedVersions?.length) {
        const needed = new Set(target.assemblage.placements.map((p) => p.piece));
        for (const p of Object.keys(target.assemblage.versions ?? {})) needed.add(p);
        const restored = a.archivedVersions.filter((v) => needed.has(pieceOf(v)));
        if (restored.length) {
          const seenN = new Set(a.versions.map((v) => v.n));
          for (const rv of restored) if (!seenN.has(rv.n)) a.versions.push(rv);
          a.versions.sort((x, y) => x.n - y.n);
          a.archivedVersions = a.archivedVersions.filter((v) => !needed.has(pieceOf(v)));
        }
      }
      const as = this.assemblageOf(a);
      const validVersions: Record<string, number> = {};
      for (const [piece, vn] of Object.entries(target.assemblage.versions ?? {})) {
        if (a.versions.some((v) => v.n === vn && pieceOf(v) === piece)) validVersions[piece] = vn;
      }
      as.placements = clone(target.assemblage.placements);
      as.versions = validVersions;
      as.materiaux = clone(target.assemblage.materiaux ?? {});
      as.animations = clone(target.assemblage.animations ?? []);
      as.points = clone(target.assemblage.points ?? []);
      as.effets = clone(target.assemblage.effets ?? []);
      as.parHumain = true;
    } else if (target.version != null) {
      if (a.archivedVersions?.length && !a.versions.some((x) => x.n === target.version)) {
        const rv = a.archivedVersions.find((x) => x.n === target.version);
        if (rv) {
          const piece = pieceOf(rv);
          for (const x of a.archivedVersions.filter((y) => pieceOf(y) === piece)) {
            if (!a.versions.some((v) => v.n === x.n)) a.versions.push(x);
          }
          a.versions.sort((x, y) => x.n - y.n);
          a.archivedVersions = a.archivedVersions.filter((y) => pieceOf(y) !== piece);
        }
      }
      const v = a.versions.find((x) => x.n === target.version);
      if (!v) throw new Error(`Version v${target.version} du snapshot introuvable.`);
      if (/\.glb$/i.test(v.fichier)) {
        const piece = pieceOf(v);
        const as = this.assemblageOf(a);
        as.placements = [{ id: `${piece}-1`, piece, position: [0, 0, 0], rotation: [0, 0, 0], echelle: [1, 1, 1] }];
        as.versions = { [piece]: v.n };
        as.materiaux = {};
        as.animations = [];
        as.points = [];
        as.effets = [];
        as.parHumain = true;
      }
    }

    const sources: string[] = [];
    if (a.worktree && existsSync(a.worktree)) {
      const usedPieces = new Set<string>(
        a.assemblage ? a.assemblage.placements.map((p) => p.piece) : target.version ? [pieceOf(a.versions.find((v) => v.n === target.version)!)] : [],
      );
      const restDir = join(a.worktree, ".cache", "restored");
      for (const piece of usedPieces) {
        const v = target.version && !target.assemblage ? a.versions.find((x) => x.n === target.version) : this.pieceVersion(a, piece);
        if (!v?.source) continue;
        const srcAbs = join(this.m.root, v.source);
        if (!existsSync(srcAbs)) continue;
        mkdirSync(restDir, { recursive: true });
        const ext = extname(v.source) || ".sculta";
        const dest = join(restDir, `${piece}-v${v.n}${ext}`);
        copyFileSync(srcAbs, dest);
        sources.push(relative(a.worktree, dest));
      }
    }

    a.lastRollback = { snapId: target.id, label: target.label, at: Date.now(), ...(sources.length ? { sources } : {}) };
    if (a.assemblage?.placements.length) {
      await this.rebuildAssemblage(a);
      if (!a.assemblage.apercu && target.apercu) a.assemblage.apercu = target.apercu;
    }
    await this.saveAtelier(a);
    this.event(null, "atelier", "ok", `atelier ${a.id} : snapshot ${target.id} restauré`);
    return this.atelierView(id);
  }

  async deleteAtelierSnapshot(id: string, snapId: string) {
    const a = this.getAtelier(id);
    const list = a.snapshots ?? [];
    const idx = list.findIndex((s) => s.id === snapId);
    if (idx < 0) throw new Error(`Snapshot introuvable : ${snapId}`);
    const [removed] = list.splice(idx, 1);
    a.snapshots = list;
    if (removed?.apercu) rmSync(join(this.m.root, removed.apercu), { force: true });
    await this.saveAtelier(a);
    return this.atelierView(id);
  }

  protected async onAtelierTurnEnd(cid: number) {
    try {
      const hit = this.atelierChefOfConversation(cid);
      const a = hit?.a;
      if (!a || a.statut !== "en_cours" || !a.versions.length) return;
      await this.createAtelierSnapshot(a.id, { source: "auto" });
    } catch { /* ne jamais perturber afterRun */ }
  }

  // ---------------------------------------------------------------- pièces et assemblage

  protected assemblageOf(a: Atelier): Assemblage {
    return (a.assemblage ??= { rev: 0, placements: [], versions: {}, materiaux: {}, fichier: null, apercu: null, apercuRev: 0, parHumain: false });
  }

  /** Version retenue d'une pièce : celle choisie dans l'assemblage, sinon la plus récente. */
  protected pieceVersion(a: Atelier, piece: string): AtelierVersion | undefined {
    const vs = a.versions.filter((v) => pieceOf(v) === piece);
    const want = a.assemblage?.versions[piece];
    return vs.find((v) => v.n === want) ?? vs.at(-1);
  }

  protected pieceMaterials(a: Atelier, piece: string): string[] {
    const v = this.pieceVersion(a, piece);
    if (!v || !/\.glb$/i.test(v.fichier)) return [];
    try { return glbMaterials(readFileSync(join(this.m.root, v.fichier))); } catch { return []; }
  }

  /** Copie figée d'une texture dans le dossier de l'atelier (nom préfixé par son empreinte). */
  protected freezeTexture(a: Atelier, abs: string): string {
    if (!existsSync(abs) || !statSync(abs).isFile()) throw new Error(`Texture introuvable : ${abs}`);
    if (!/\.(png|jpe?g)$/i.test(abs)) throw new Error(`Texture ${basename(abs)} : PNG ou JPEG attendu`);
    const data = readFileSync(abs);
    const dir = join(this.m.factory.data, "atelier", a.id, "textures");
    const dest = join(dir, `${createHash("sha1").update(data).digest("hex").slice(0, 8)}-${basename(abs).replace(/[^\w.\-]+/g, "_")}`);
    if (!existsSync(dest)) { mkdirSync(dir, { recursive: true }); writeFileSync(dest, data); }
    return relative(this.m.root, dest);
  }

  /** Retire un placement fantôme `piece === "assemblage"` lorsqu'il coexiste avec des pièces réelles (évite le doublon figé pendant les animations). */
  protected pruneShadowAssemblagePiece(a: Atelier): boolean {
    const as = a.assemblage;
    if (!as) return false;
    const hasReal = as.placements.some((p) => p.piece !== "assemblage");
    const hasShadow = as.placements.some((p) => p.piece === "assemblage");
    if (!hasReal || !hasShadow) return false;
    const droppedIds = new Set(as.placements.filter((p) => p.piece === "assemblage").map((p) => p.id));
    as.placements = as.placements.filter((p) => p.piece !== "assemblage");
    delete as.versions["assemblage"];
    for (const k of Object.keys(as.materiaux)) {
      if (k === "assemblage" || k.startsWith("assemblage/")) delete as.materiaux[k];
    }
    if (as.animations?.length) {
      as.animations = as.animations
        .map((c) => ({ ...c, pistes: c.pistes.filter((tr) => !droppedIds.has(tr.cible)) }))
        .filter((c) => c.pistes.length > 0);
    }
    return true;
  }

  /**
   * Applique des changements d'assemblage (contrôlés par le code). `texBase` : dossier où chercher les textures
   * relatives (copie de travail de l'agent) ; null pour l'humain (chemins du dépôt : upload, asset du jeu).
   */
  protected applyAssemblage(a: Atelier, x: AssembleArgs & { materiauxComplets?: MateriauArgs[] }, texBase: string | null) {
    const as = this.assemblageOf(a);
    const pieces = new Set(a.versions.map(pieceOf));
    const known = (p: string) => {
      if (!pieces.has(p)) throw new Error(`Pièce inconnue : « ${p} ». Pièces proposées : ${[...pieces].join(", ") || "aucune"} (propose d'abord une version avec proposer_version et son paramètre piece).`);
      return p;
    };
    const vec = (v: number[] | undefined, def: Vec3, what: string): Vec3 => {
      if (v === undefined) return def;
      if (v.length !== 3 || v.some((c) => typeof c !== "number" || !Number.isFinite(c))) throw new Error(`${what} : trois nombres attendus [x, y, z]`);
      return [v[0]!, v[1]!, v[2]!];
    };
    if (x.versions) for (const { piece, version } of x.versions) {
      known(piece);
      if (!a.versions.some((v) => v.n === version && pieceOf(v) === piece)) throw new Error(`La version ${version} n'est pas une version de « ${piece} ».`);
      as.versions[piece] = version;
    }
    if (x.placements) {
      const count = new Map<string, number>();
      as.placements = x.placements.map((p: PlacementArgs) => {
        const piece = known(p.piece);
        const k = (count.get(piece) ?? 0) + 1;
        count.set(piece, k);
        const echelle = vec(p.echelle, [1, 1, 1], `échelle de ${piece}`);
        if (echelle.some((c) => Math.abs(c) < 1e-4)) throw new Error(`échelle de ${piece} : aucune composante nulle`);
        return { id: `${piece}-${k}`, piece, position: vec(p.position, [0, 0, 0], `position de ${piece}`), rotation: vec(p.rotation, [0, 0, 0], `rotation de ${piece}`), echelle };
      });
    }
    const setMat = (m: MateriauArgs) => {
      known(m.piece);
      const mats = this.pieceMaterials(a, m.piece);
      if (mats.length && !mats.includes(m.materiau)) throw new Error(`Matériau « ${m.materiau} » absent de « ${m.piece} ». Ses matériaux : ${mats.join(", ")}.`);
      const key = `${m.piece}/${m.materiau}`;
      // effacer : repart de zéro ; avec d'autres réglages dans le même appel, ils s'appliquent ensuite.
      if (m.effacer) delete as.materiaux[key];
      const r: Reglage = { ...(as.materiaux[key] ?? {}) };
      const unit = (v: number, w: string) => { if (!Number.isFinite(v) || v < 0 || v > 1) throw new Error(`${w} : entre 0 et 1`); return v; };
      if (m.couleur !== undefined) { if (m.couleur) { hexToLinear(m.couleur); r.couleur = m.couleur.toLowerCase(); } else delete r.couleur; }
      if (m.emission !== undefined) { if (m.emission) { hexToLinear(m.emission); r.emission = m.emission.toLowerCase(); } else delete r.emission; }
      if (m.metal !== undefined) r.metal = unit(m.metal, "metal");
      if (m.rugosite !== undefined) r.rugosite = unit(m.rugosite, "rugosite");
      if (m.taille !== undefined) { if (!(m.taille > 0)) throw new Error("taille : nombre de mètres > 0"); r.taille = m.taille; }
      if (m.decalage !== undefined) {
        const d = m.decalage;
        if (!Array.isArray(d) || d.length !== 2 || d.some((x) => typeof x !== "number" || !Number.isFinite(x))) throw new Error("decalage : deux nombres [du, dv]");
        // Une case de plus ou de moins ne change rien : ramené dans [0, 1).
        const w = (x: number) => Math.round((((x % 1) + 1) % 1) * 10000) / 10000;
        if (d[0] === 0 && d[1] === 0) delete r.decalage; else r.decalage = [w(d[0]!), w(d[1]!)];
      }
      if (m.angle !== undefined) {
        if (!Number.isFinite(m.angle)) throw new Error("angle : nombre de degrés");
        const a = Math.round((((m.angle % 360) + 540) % 360 - 180) * 10) / 10;
        if (a === 0) delete r.angle; else r.angle = a;
      }
      if (m.projection !== undefined) {
        if (m.projection && !a.projection) throw new Error("projection : pas de vues de référence mesurées (mesurer_references d'abord).");
        if (m.projection) r.projection = true; else delete r.projection;
      }
      if (m.texture !== undefined) {
        if (!m.texture) delete r.texture;
        else {
          const inAtelier = join(this.m.factory.data, "atelier", a.id, "textures") + "/";
          const abs = texBase ? resolve(texBase, m.texture) : resolve(this.m.root, m.texture);
          const root = texBase ?? this.m.root;
          if (!abs.startsWith(root + "/")) throw new Error(`Texture hors du dossier : ${m.texture}`);
          r.texture = abs.startsWith(inAtelier) ? relative(this.m.root, abs) : this.freezeTexture(a, abs);
        }
      }
      if (Object.keys(r).length) as.materiaux[key] = r;
      else delete as.materiaux[key];
    };
    if (x.materiauxComplets) { as.materiaux = {}; x.materiauxComplets.forEach(setMat); }
    for (const m of x.materiaux ?? []) setMat(m);
    this.pruneShadowAssemblagePiece(a);
    const validIds = new Set(as.placements.map((p) => p.id));
    if (x.points !== undefined) {
      as.points = this.sanitizePoints(x.points, validIds);
    } else if (x.placements && as.points?.length) {
      as.points = as.points.map((pt) => (pt.parent && !validIds.has(pt.parent) ? { ...pt, parent: undefined } : pt));
    }
    const validPointIds = new Set((as.points ?? []).map((pt) => pt.id));
    if (x.effets !== undefined) {
      as.effets = this.sanitizeEffets(x.effets, validIds, validPointIds);
    } else if (x.placements && as.effets?.length) {
      const validParents = new Set([...validIds, ...validPointIds]);
      as.effets = as.effets.filter((ef) => !ef.parent || validParents.has(ef.parent));
    }
    const validAnimTargets = new Set([...validIds, ...(as.effets ?? []).map((ef) => ef.id)]);
    if (x.animations !== undefined) {
      as.animations = this.sanitizeAnimations(x.animations, validAnimTargets);
    } else if ((x.placements || x.effets !== undefined) && as.animations?.length) {
      as.animations = as.animations
        .map((clip) => ({ ...clip, pistes: clip.pistes.filter((tr) => validAnimTargets.has(tr.cible)) }))
        .filter((clip) => clip.pistes.length > 0);
    }
  }

  protected sanitizeEffets(raw: unknown[], validPlacementIds: Set<string>, validPointIds: Set<string>): EffetAnime[] {
    if (!Array.isArray(raw)) throw new Error("effets : liste attendue");
    const formes = new Set<EffetForme>(["cone", "cylindre", "sphere", "anneau", "plan"]);
    const ancres = new Set<EffetAncre>(["centre", "base_avant", "base_arriere", "base_bas"]);
    const validParents = new Set([...validPlacementIds, ...validPointIds]);
    const vec3 = (v: unknown, def: Vec3 | undefined, label: string): Vec3 => {
      if (v === undefined || v === null) {
        if (def) return def;
        throw new Error(`${label} : trois nombres [x, y, z] attendus`);
      }
      if (!Array.isArray(v) || v.length !== 3 || v.some((c) => typeof c !== "number" || !Number.isFinite(c))) {
        throw new Error(`${label} : trois nombres [x, y, z] attendus`);
      }
      return [v[0]!, v[1]!, v[2]!];
    };
    const seen = new Set<string>();
    const out: EffetAnime[] = [];
    for (let i = 0; i < raw.length; i++) {
      const e = raw[i] as Record<string, unknown>;
      if (!e || typeof e !== "object") continue;
      const baseId = (typeof e.id === "string" && e.id.trim() ? e.id.trim() : `effet_${i + 1}`)
        .toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48) || `effet_${i + 1}`;
      let id = baseId;
      for (let k = 2; seen.has(id); k++) id = `${baseId}_${k}`;
      seen.add(id);
      const forme: EffetForme = typeof e.forme === "string" && formes.has(e.forme as EffetForme) ? (e.forme as EffetForme) : "cone";
      const parentRaw = typeof e.parent === "string" ? e.parent.trim() : "";
      if (parentRaw && !validParents.has(parentRaw)) {
        throw new Error(`effet ${id} : parent introuvable « ${parentRaw} » (placements/points valides : ${[...validParents].join(", ") || "aucun"})`);
      }
      const position = vec3(e.position, [0, 0, 0], `position de l'effet ${id}`);
      const rotation = e.rotation !== undefined && e.rotation !== null ? vec3(e.rotation, undefined, `rotation de l'effet ${id}`) : undefined;
      const dimensions = vec3(e.dimensions, [0.5, 0.5, 1], `dimensions de l'effet ${id}`);
      if (dimensions.some((d) => d <= 0)) throw new Error(`dimensions de l'effet ${id} : valeurs strictement positives attendues`);
      const ancre: EffetAncre | undefined = typeof e.ancre === "string" && ancres.has(e.ancre as EffetAncre) ? (e.ancre as EffetAncre) : undefined;
      const couleur = typeof e.couleur === "string" && e.couleur.trim() ? e.couleur.trim().toLowerCase() : "#38d9ff";
      hexToLinear(couleur);
      let couleurFin: string | undefined;
      if (typeof e.couleurFin === "string" && e.couleurFin.trim()) {
        couleurFin = e.couleurFin.trim().toLowerCase();
        hexToLinear(couleurFin);
      }
      let emission: string | undefined;
      if (typeof e.emission === "string" && e.emission.trim()) {
        emission = e.emission.trim().toLowerCase();
        hexToLinear(emission);
      }
      const opacite = e.opacite !== undefined ? Math.max(0.05, Math.min(1, Number(e.opacite))) : undefined;
      out.push({
        id,
        forme,
        ...(parentRaw ? { parent: parentRaw } : {}),
        position,
        ...(rotation ? { rotation } : {}),
        dimensions,
        ...(ancre ? { ancre } : {}),
        couleur,
        ...(couleurFin ? { couleurFin } : {}),
        ...(emission ? { emission } : {}),
        ...(opacite !== undefined && Number.isFinite(opacite) ? { opacite } : {}),
        ...(e.visibleAuRepos === true ? { visibleAuRepos: true } : {}),
      });
    }
    return out;
  }

  protected sanitizeAnimations(raw: unknown[], validIds: Set<string>): AnimationClip[] {
    if (!Array.isArray(raw)) throw new Error("animations : liste attendue");
    const modes = new Set<AnimMode>(["une_fois", "boucle", "ping_pong", "bascule", "parametre"]);
    const easings = new Set<AnimEasing>(["linear", "smooth", "ease_in", "ease_out"]);
    const optVec3 = (v: unknown, label: string): Vec3 | undefined => {
      if (v === undefined || v === null) return undefined;
      if (!Array.isArray(v) || v.length !== 3 || v.some((c) => typeof c !== "number" || !Number.isFinite(c)))
        throw new Error(`${label} : trois nombres [x, y, z] attendus`);
      return [v[0]!, v[1]!, v[2]!];
    };
    const seen = new Set<string>();
    const out: AnimationClip[] = [];
    for (let i = 0; i < raw.length; i++) {
      const c = raw[i] as Record<string, unknown>;
      if (!c || typeof c !== "object") continue;
      const nom = typeof c.nom === "string" && c.nom.trim() ? c.nom.trim().slice(0, 64) : `animation_${i + 1}`;
      const baseId = (typeof c.id === "string" && c.id.trim() ? c.id.trim() : nom)
        .toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || `anim_${i + 1}`;
      let id = baseId;
      for (let k = 2; seen.has(id); k++) id = `${baseId}_${k}`;
      seen.add(id);
      const mode: AnimMode = typeof c.mode === "string" && modes.has(c.mode as AnimMode) ? (c.mode as AnimMode) : "une_fois";
      const lissage: AnimEasing = typeof c.lissage === "string" && easings.has(c.lissage as AnimEasing) ? (c.lissage as AnimEasing) : "smooth";
      const dureeRaw = Number(c.duree ?? 1);
      const duree = Number.isFinite(dureeRaw) ? Math.max(0.05, Math.min(120, Math.round(dureeRaw * 100) / 100)) : 1;
      const rawTracks = Array.isArray(c.pistes) ? c.pistes : [];
      const pistes: AnimTrack[] = [];
      for (const rt of rawTracks) {
        const tObj = rt as Record<string, unknown>;
        if (!tObj || typeof tObj !== "object") continue;
        const cible = typeof tObj.cible === "string" ? tObj.cible.trim() : "";
        if (!cible || !validIds.has(cible)) continue;
        const pivot = optVec3(tObj.pivot, `pivot de ${cible}`);
        const rawKeys = Array.isArray(tObj.cles) ? tObj.cles : [];
        const cles: AnimKeyframe[] = [];
        for (const rk of rawKeys) {
          const kObj = rk as Record<string, unknown>;
          if (!kObj || typeof kObj !== "object") continue;
          const tVal = Number(kObj.t);
          if (!Number.isFinite(tVal)) continue;
          const pos = optVec3(kObj.position, `position clé de ${cible}`);
          const rot = optVec3(kObj.rotation, `rotation clé de ${cible}`);
          const scl = optVec3(kObj.echelle, `échelle clé de ${cible}`);
          if (scl && scl.some((n) => Math.abs(n) < 1e-4)) throw new Error(`échelle clé de ${cible} : aucune composante nulle`);
          cles.push({
            t: Math.max(0, Math.min(1, tVal)),
            ...(pos ? { position: pos } : {}),
            ...(rot ? { rotation: rot } : {}),
            ...(scl ? { echelle: scl } : {}),
            ...(kObj.visible === false ? { visible: false } : {}),
          });
        }
        cles.sort((a, b) => a.t - b.t);
        if (cles.length < 2) throw new Error(`piste ${cible} (${nom}) : au moins 2 clés attendues`);
        pistes.push({ cible, ...(pivot ? { pivot } : {}), cles });
      }
      if (!pistes.length) continue;
      out.push({
        id, nom, mode, duree, lissage,
        ...(typeof c.description === "string" && c.description.trim() ? { description: c.description.trim().slice(0, 240) } : {}),
        pistes,
      });
    }
    return out;
  }

  protected sanitizePoints(raw: unknown[], validIds: Set<string>): PointAttache[] {
    if (!Array.isArray(raw)) throw new Error("points : liste attendue");
    const seen = new Set<string>();
    const out: PointAttache[] = [];
    for (let i = 0; i < raw.length; i++) {
      const p = raw[i] as Record<string, unknown>;
      if (!p || typeof p !== "object") continue;
      const baseId = (typeof p.id === "string" && p.id.trim() ? p.id.trim() : `point_${i + 1}`)
        .toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48) || `point_${i + 1}`;
      let id = baseId;
      for (let k = 2; seen.has(id); k++) id = `${baseId}_${k}`;
      seen.add(id);
      if (!Array.isArray(p.position) || p.position.length !== 3 || p.position.some((c) => typeof c !== "number" || !Number.isFinite(c)))
        throw new Error(`point ${id} : position [x, y, z] attendue`);
      const position: Vec3 = [p.position[0]!, p.position[1]!, p.position[2]!];
      let rotation: Vec3 | undefined;
      if (p.rotation !== undefined && p.rotation !== null) {
        if (!Array.isArray(p.rotation) || p.rotation.length !== 3 || p.rotation.some((c) => typeof c !== "number" || !Number.isFinite(c)))
          throw new Error(`point ${id} : rotation [rx, ry, rz] attendue`);
        rotation = [p.rotation[0]!, p.rotation[1]!, p.rotation[2]!];
      }
      const parent = typeof p.parent === "string" && p.parent.trim() && validIds.has(p.parent.trim()) ? p.parent.trim() : undefined;
      const role = typeof p.role === "string" && p.role.trim() ? p.role.trim().slice(0, 80) : undefined;
      out.push({ id, ...(parent ? { parent } : {}), position, ...(rotation ? { rotation } : {}), ...(role ? { role } : {}) });
    }
    return out;
  }

  /** Reconstruit le .glb fusionné de l'assemblage (nouvelle révision). */
  protected async rebuildAssemblage(a: Atelier) {
    const as = this.assemblageOf(a);
    as.rev++;
    const dir = join(this.m.factory.data, "atelier", a.id, "assemblage");
    mkdirSync(dir, { recursive: true });
    const parts = as.placements.flatMap((p) => {
      const v = this.pieceVersion(a, p.piece);
      if (!v || !/\.glb$/i.test(v.fichier)) return [];
      return [{ nom: p.id, piece: p.piece, glb: readFileSync(join(this.m.root, v.fichier)), position: p.position, rotation: p.rotation, echelle: p.echelle }];
    });
    if (!parts.length) { as.fichier = null; as.fichierBase = null; return; }
    const proj = a.projection && existsSync(join(this.m.root, a.projection.texture)) ? a.projection : undefined;
    as.boite = assemblyBox(parts);
    const sortie: { colonnesModele?: Record<string, number[]> } = {};
    const glb = assembleGlb(
      parts,
      (piece, mat) => as.materiaux[`${piece}/${mat}`],
      (t) => readFileSync(join(this.m.root, t)),
      proj,
      sortie,
      { animations: as.animations, points: as.points, effets: as.effets },
    );
    if (sortie.colonnesModele) as.colonnes = sortie.colonnesModele; else delete as.colonnes;
    const file = join(dir, `assemblage-r${as.rev}.glb`);
    writeFileSync(file, glb);
    for (const f of readdirSync(dir)) if (/^assemblage-r\d+\.glb$/.test(f) && f !== basename(file)) rmSync(join(dir, f), { force: true });
    as.fichier = relative(this.m.root, file);

    // Variante sans textures ni projections (couleurs d'origine) pour les onglets et agents Modèle 3D & Animations.
    const glbBase = assembleGlb(
      parts,
      () => undefined,
      (t) => readFileSync(join(this.m.root, t)),
      undefined,
      undefined,
      { animations: as.animations, points: as.points, effets: as.effets },
    );
    const fileBase = join(dir, `assemblage-base-r${as.rev}.glb`);
    writeFileSync(fileBase, glbBase);
    for (const f of readdirSync(dir)) if (/^assemblage-base-r\d+\.glb$/.test(f) && f !== basename(fileBase)) rmSync(join(dir, f), { force: true });
    as.fichierBase = relative(this.m.root, fileBase);
  }

  protected assembleFallbackGlb(a: Atelier, outName: string, opts: { textured?: boolean } = {}): string | null {
    const pieces = [...new Set(a.versions.map(pieceOf))];
    const as = a.assemblage;
    const parts = pieces.flatMap((piece) => {
      const v = this.pieceVersion(a, piece);
      if (!v || !/\.glb$/i.test(v.fichier)) return [];
      const abs = join(this.m.root, v.fichier);
      if (!existsSync(abs)) return [];
      return [{ nom: `${piece}-1`, piece, glb: readFileSync(abs), position: [0, 0, 0] as Vec3, rotation: [0, 0, 0] as Vec3, echelle: [1, 1, 1] as Vec3 }];
    });
    if (!parts.length) return null;
    const dir = join(this.m.factory.data, "atelier", a.id, "assemblage");
    mkdirSync(dir, { recursive: true });
    const outAbs = join(dir, outName);
    const useTex = opts.textured === true;
    const proj = useTex && a.projection && existsSync(join(this.m.root, a.projection.texture)) ? a.projection : undefined;
    const glb = assembleGlb(
      parts,
      useTex && as ? (pc, mat) => as.materiaux[`${pc}/${mat}`] : () => undefined,
      (t) => readFileSync(join(this.m.root, t)),
      proj,
      undefined,
      as ? { animations: as.animations, points: as.points, effets: as.effets } : undefined,
    );
    writeFileSync(outAbs, glb);
    return outAbs;
  }

  protected async ensureBaseAssemblageGlb(a: Atelier): Promise<string | null> {
    const as = a.assemblage;
    if (as?.fichierBase && existsSync(join(this.m.root, as.fichierBase))) {
      return join(this.m.root, as.fichierBase);
    }
    if (as && as.placements.length > 0) {
      await this.rebuildAssemblage(a);
      if (as.fichierBase && existsSync(join(this.m.root, as.fichierBase))) {
        return join(this.m.root, as.fichierBase);
      }
    }
    return this.assembleFallbackGlb(a, "assemblage-base-fallback.glb", { textured: false })
      ?? (as?.fichier && existsSync(join(this.m.root, as.fichier)) ? join(this.m.root, as.fichier) : null);
  }

  protected async ensureTexturedAssemblageGlb(a: Atelier): Promise<string | null> {
    const as = a.assemblage;
    if (as?.fichier && existsSync(join(this.m.root, as.fichier))) {
      return join(this.m.root, as.fichier);
    }
    if (as && as.placements.length > 0) {
      await this.rebuildAssemblage(a);
      if (as.fichier && existsSync(join(this.m.root, as.fichier))) {
        return join(this.m.root, as.fichier);
      }
    }
    return this.assembleFallbackGlb(a, "assemblage-tex-fallback.glb", { textured: true });
  }

  /** Résout le .glb d'assemblage complet à inspecter pour la validation visuelle (selon les 3 domaines). */
  protected async resolveValidationGlb(a: Atelier, task: AtelierTask, valDir: string): Promise<string | null> {
    const taskType = task.type ?? "piece";
    if (taskType === "texture") {
      return this.ensureTexturedAssemblageGlb(a);
    }
    if (taskType === "piece" || taskType === "retouche") {
      const pieceGlb = this.findAtelierTaskArtifacts(a, task.piece, a.worktree).glb?.abs;
      if (pieceGlb && existsSync(pieceGlb)) {
        const candPath = join(valDir, "assemblage_candidat.glb");
        const built = this.buildCandidateAssemblyGlb(a, task.piece, pieceGlb, candPath, { textured: false });
        if (built && existsSync(built)) return built;
      }
      return (await this.ensureBaseAssemblageGlb(a)) ?? (pieceGlb && existsSync(pieceGlb) ? pieceGlb : null);
    }
    return (await this.ensureBaseAssemblageGlb(a))
      ?? (this.findAtelierTaskArtifacts(a, task.piece, a.worktree).glb?.abs ?? null);
  }

  /** Rendu three.js headless de la révision courante (null si fait, sinon la raison). */
  protected async renderAssemblage(a: Atelier, variant: "textured" | "base" = "textured"): Promise<string | null> {
    const as = a.assemblage;
    if (!as?.fichier) return "aucune pièce placée";
    const dir = join(this.m.factory.data, "atelier", a.id, "assemblage");
    if (variant === "base") {
      if (as.apercuBase && as.apercuBaseRev === as.rev && existsSync(join(this.m.root, as.apercuBase))) return null;
      const baseAbs = await this.ensureBaseAssemblageGlb(a);
      if (!baseAbs) return "aucune pièce placée";
      const out = join(dir, `apercu-base-r${as.rev}.png`);
      const err = await renderGlb(this.m.root, baseAbs, out);
      if (err) return err;
      for (const f of readdirSync(dir)) if (/^apercu-base-r\d+\.png$/.test(f) && f !== basename(out)) rmSync(join(dir, f), { force: true });
      as.apercuBase = relative(this.m.root, out);
      as.apercuBaseRev = as.rev;
      return null;
    }
    if (as.apercu && as.apercuRev === as.rev && existsSync(join(this.m.root, as.apercu))) return null;
    const out = join(dir, `apercu-r${as.rev}.png`);
    const err = await renderGlb(this.m.root, join(this.m.root, as.fichier), out);
    if (err) return err;
    for (const f of readdirSync(dir)) if (/^apercu-r\d+\.png$/.test(f) && f !== basename(out)) rmSync(join(dir, f), { force: true });
    as.apercu = relative(this.m.root, out);
    as.apercuRev = as.rev;
    return null;
  }

  protected async purgeDeletedEntity(a: Atelier, kind: "piece" | "animation" | "effet", id: string, label?: string) {
    const u = this.usineOf(a);
    const terms = [...new Set([id, label].map((s) => (s ?? "").trim()).filter((s) => s.length >= 2))];
    const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regs = terms.map((t) => new RegExp(`(?:^|[^a-z0-9_-])${esc(t)}(?:[^a-z0-9_-]|$)`, "i"));
    const matches = (txt: string) => regs.some((r) => r.test(txt));
    const kindLbl = kind === "piece" ? "La pièce" : kind === "animation" ? "L'animation" : "L'effet d'animation";
    const display = label && label !== id ? `${label} (${id})` : id;

    if (kind === "piece" && u.conception?.elements?.length) {
      u.conception.elements = u.conception.elements.filter((el) => el.piece !== id);
    }
    if (u.demandes?.length) {
      u.demandes = u.demandes.filter((d) => {
        if (kind === "piece" && d.pieces.includes(id)) return false;
        if (kind !== "piece" && d.from !== "animation") return true;
        return !matches(`${d.titre}\n${d.resume}\n${d.details}`);
      });
    }
    let abandoned = 0;
    const cancelStatuses = new Set<AtelierTaskStatus>(["brouillon", "pret", "bloque", "test_humain"]);
    for (const t of u.tasks) {
      const st = normalizeAtelierTaskStatus(t.status);
      if (!cancelStatuses.has(st)) continue;
      const tType = t.type ?? "piece";
      const textHit = matches(`${t.title}\n${t.description}`);
      const hit =
        kind === "piece"
          ? (t.piece === id || ((tType === "assemblage" || tType === "test_humain") && textHit))
          : ((tType === "animation" || tType === "test_humain") && textHit);
      if (!hit) continue;
      t.status = "abandonne";
      t.endedAt = Date.now();
      t.error = `${kindLbl} « ${display} » a été supprimé(e) par l'humain.`;
      t.journal = [
        ...(t.journal ?? []),
        { at: Date.now(), by: "usine", text: `${kindLbl} « ${display} » supprimé(e) par l'humain : ticket abandonné automatiquement.` },
      ];
      abandoned++;
    }
    if (abandoned > 0) {
      this.atelierLog(a, "purge", "info", `${abandoned} ticket(s) lié(s) à « ${display} » abandonné(s) suite à suppression`);
    }

    const resetMsg =
      `L'humain vient de supprimer ${kindLbl.toLowerCase()} « ${display} ». ` +
      `Toutes ses références obsolètes ont été purgées : ne la mentionne plus et ne la réclame jamais. ` +
      `Ton tableau de bord (recalculé avant chaque requête) fait seul foi sur les pièces, effets et animations réellement présents.`;
    for (const { cid } of this.atelierChefEntries(a)) {
      const c = await this.conversation(cid).catch(() => null);
      if (c && typeof (c as { reset?: (m: string, c: unknown) => Promise<void> }).reset === "function") {
        await c.reset(resetMsg, ctx).catch(() => {});
      }
    }
  }

  async deleteAtelierPiece(id: string, rawPiece: string) {
    const a = this.getAtelier(id);
    if (a.statut !== "en_cours") throw new Error(`Atelier ${id} : ${a.statut}`);
    const piece = a.versions.map(pieceOf).find((x) => x === rawPiece) ?? slugPiece(rawPiece);
    const matching = a.versions.filter((v) => pieceOf(v) === piece);
    if (!piece || !matching.length) throw new Error(`Pièce introuvable : ${rawPiece}`);
    const active = (a.usine?.tasks ?? []).find((t) => t.piece === piece && ATELIER_FACTORY_STATUSES.includes(normalizeAtelierTaskStatus(t.status)));
    if (active) throw new Error(`Pièce « ${piece} » utilisée par le ticket actif ${active.id}.`);

    await this.createAtelierSnapshot(id, { source: "auto", label: `Avant suppression de ${piece}`, force: false });

    a.archivedVersions = [...(a.archivedVersions ?? []), ...matching];
    a.versions = a.versions.filter((v) => pieceOf(v) !== piece);

    if (a.assemblage) {
      const as = a.assemblage;
      const removedIds = new Set(as.placements.filter((p) => p.piece === piece).map((p) => p.id));
      as.placements = as.placements.filter((p) => p.piece !== piece);
      delete as.versions[piece];
      for (const k of Object.keys(as.materiaux)) {
        if (k === piece || k.startsWith(`${piece}/`)) delete as.materiaux[k];
      }
      const removedPtIds = new Set((as.points ?? []).filter((pt) => pt.parent && removedIds.has(pt.parent)).map((pt) => pt.id));
      if (as.points?.length && removedIds.size) {
        as.points = as.points.filter((pt) => !pt.parent || !removedIds.has(pt.parent));
      }
      const removedEffIds = new Set(
        (as.effets ?? []).filter((ef) => ef.parent && (removedIds.has(ef.parent) || removedPtIds.has(ef.parent))).map((ef) => ef.id),
      );
      if (as.effets?.length && removedEffIds.size) {
        as.effets = as.effets.filter((ef) => !removedEffIds.has(ef.id));
      }
      const goneTargets = new Set([...removedIds, ...removedEffIds]);
      if (as.animations?.length && goneTargets.size) {
        as.animations = as.animations
          .map((clip) => ({ ...clip, pistes: clip.pistes.filter((tr) => !goneTargets.has(tr.cible)) }))
          .filter((clip) => clip.pistes.length > 0);
      }
      as.parHumain = true;
      if (as.placements.length > 0) {
        await this.rebuildAssemblage(a);
        await this.renderAssemblage(a).catch(() => null);
      } else {
        as.fichier = null;
        as.apercu = null;
        as.apercuRev = 0;
        as.fichierBase = null;
        as.apercuBase = null;
        as.apercuBaseRev = 0;
      }
    }

    await this.purgeDeletedEntity(a, "piece", piece);
    a.updatedAt = Date.now();
    this.atelierLog(a, "piece", "warn", `pièce « ${piece} » supprimée par l'humain`);
    await this.saveAtelier(a);
    this.event(null, "atelier", "info", `atelier ${a.id} : pièce « ${piece} » supprimée`);
    this.emitChanged();
    return this.atelierView(id);
  }

  async deleteAtelierAnimation(id: string, animId: string) {
    const a = this.getAtelier(id);
    if (a.statut !== "en_cours") throw new Error(`Atelier ${id} : ${a.statut}`);
    const as = a.assemblage;
    const list = as?.animations ?? [];
    const clip = list.find((c) => c.id === animId || c.nom === animId);
    if (!as || !clip) throw new Error(`Animation introuvable : ${animId}`);
    const active = (a.usine?.tasks ?? []).find(
      (t) => t.type === "animation" && ATELIER_FACTORY_STATUSES.includes(normalizeAtelierTaskStatus(t.status)),
    );
    if (active) throw new Error(`Animation non supprimable tant que le ticket actif ${active.id} est en cours.`);

    await this.createAtelierSnapshot(id, { source: "auto", label: `Avant suppression de l'animation ${clip.nom}`, force: false });

    as.animations = list.filter((c) => c.id !== clip.id);
    as.parHumain = true;
    if (as.placements.length > 0) {
      await this.rebuildAssemblage(a);
      await this.renderAssemblage(a).catch(() => null);
    }

    await this.purgeDeletedEntity(a, "animation", clip.id, clip.nom);
    a.updatedAt = Date.now();
    this.atelierLog(a, "animation", "warn", `animation « ${clip.nom} » supprimée par l'humain`);
    await this.saveAtelier(a);
    this.event(null, "atelier", "info", `atelier ${a.id} : animation « ${clip.nom} » supprimée`);
    this.emitChanged();
    return this.atelierView(id);
  }

  async deleteAtelierEffect(id: string, effetId: string) {
    const a = this.getAtelier(id);
    if (a.statut !== "en_cours") throw new Error(`Atelier ${id} : ${a.statut}`);
    const as = a.assemblage;
    const list = as?.effets ?? [];
    const ef = list.find((e) => e.id === effetId);
    if (!as || !ef) throw new Error(`Effet introuvable : ${effetId}`);
    const active = (a.usine?.tasks ?? []).find(
      (t) => t.type === "animation" && ATELIER_FACTORY_STATUSES.includes(normalizeAtelierTaskStatus(t.status)),
    );
    if (active) throw new Error(`Effet non supprimable tant que le ticket actif ${active.id} est en cours.`);

    await this.createAtelierSnapshot(id, { source: "auto", label: `Avant suppression de l'effet ${ef.id}`, force: false });

    as.effets = list.filter((e) => e.id !== ef.id);
    if (as.animations?.length) {
      as.animations = as.animations
        .map((clip) => ({ ...clip, pistes: clip.pistes.filter((tr) => tr.cible !== ef.id) }))
        .filter((clip) => clip.pistes.length > 0);
    }
    as.parHumain = true;
    if (as.placements.length > 0) {
      await this.rebuildAssemblage(a);
      await this.renderAssemblage(a).catch(() => null);
    }

    await this.purgeDeletedEntity(a, "effet", ef.id);
    a.updatedAt = Date.now();
    this.atelierLog(a, "effet", "warn", `effet « ${ef.id} » supprimé par l'humain`);
    await this.saveAtelier(a);
    this.event(null, "atelier", "info", `atelier ${a.id} : effet « ${ef.id} » supprimé`);
    this.emitChanged();
    return this.atelierView(id);
  }

  /** L'assemblage en quelques lignes, pour l'agent. */
  protected describeAssemblage(a: Atelier, opts: { includeUnplaced?: boolean; includeMaterials?: boolean } = {}): string {
    const includeUnplaced = opts.includeUnplaced !== false;
    const includeMaterials = opts.includeMaterials !== false;
    const as = a.assemblage;
    if (!as) return "(pas d'assemblage : une seule pièce)";
    const r = (v: Vec3) => `[${v.map((c) => Math.round(c * 1000) / 1000).join(", ")}]`;
    const placedPieces = [...new Set(as.placements.map((p) => p.piece))];
    const allPieces = [...new Set(a.versions.map(pieceOf))];
    const lines = [
      `Placements (repère glTF : Y en haut, +Z avant ; mètres, degrés) :`,
      ...(as.placements.length ? as.placements.map((p) => `- ${p.id} : pièce ${p.piece} (v${this.pieceVersion(a, p.piece)?.n ?? "?"}) position ${r(p.position)} rotation ${r(p.rotation)} échelle ${r(p.echelle)}`) : ["- aucun"]),
    ];
    if (includeUnplaced) {
      const unplaced = allPieces.filter((x) => !as.placements.some((p) => p.piece === x));
      if (unplaced.length) lines.push(`Pièces non placées : ${unplaced.join(", ")}`);
    }
    if (includeMaterials) {
      const mats = Object.entries(as.materiaux).filter(([k]) => includeUnplaced || placedPieces.some((p) => k === p || k.startsWith(`${p}/`)));
      if (mats.length) {
        lines.push("Réglages de matière :");
        for (const [k, v] of mats) lines.push(`- ${k} : ${Object.entries(v).map(([kk, vv]) => `${kk}=${vv}`).join(" ")}`);
      }
      for (const x of includeUnplaced ? allPieces : placedPieces) {
        lines.push(`Matériaux de ${x} : ${this.pieceMaterials(a, x).join(", ") || "?"}`);
      }
    }
    if (as.animations?.length) {
      lines.push("Animations :");
      for (const anim of as.animations) {
        lines.push(`- ${anim.nom} (${anim.mode}, ${anim.duree} s) sur ${anim.pistes.map((p) => p.cible).join(", ")}${anim.description ? ` — ${anim.description}` : ""}`);
      }
    }
    if (as.points?.length) {
      const placedIds = new Set(as.placements.map((p) => p.id));
      const pts = as.points.filter((pt) => includeUnplaced || !pt.parent || placedIds.has(pt.parent));
      if (pts.length) {
        lines.push("Points d'attache :");
        for (const pt of pts) {
          lines.push(`- ${pt.id} (${pt.parent ? `parent ${pt.parent}` : "racine"}) pos ${r(pt.position)}${pt.role ? ` — ${pt.role}` : ""}`);
        }
      }
    }
    if (as.effets?.length) {
      lines.push("Effets d'animation :");
      for (const ef of as.effets) {
        lines.push(
          `- ${ef.id} (${ef.forme}${ef.parent ? `, parent ${ef.parent}` : ""}) pos ${r(ef.position)} dim ${r(ef.dimensions)} ancre=${ef.ancre ?? (ef.forme === "cone" || ef.forme === "cylindre" ? "base_avant" : "centre")} couleurs=${ef.couleur}${ef.couleurFin ? `→${ef.couleurFin}` : ""}${ef.visibleAuRepos ? " visibleAuRepos" : " cachéAuRepos"}`,
        );
      }
    }
    return lines.join("\n");
  }

  /**
   * Images de la discussion copiées dans la copie de travail de l'agent (.cache/references/), pour qu'il les mesure et
   * les pose en texture. Renvoie leurs chemins relatifs à son dossier.
   */
  protected syncReferenceImages(a: Atelier): string[] {
    if (!a.worktree || !existsSync(a.worktree)) return [];
    const dir = join(a.worktree, ".cache", "references");
    const out: string[] = [];
    for (const img of a.images ?? []) {
      if (isVideoPath(img)) continue;
      const src = join(this.m.root, img);
      if (!existsSync(src)) continue;
      const dest = join(dir, basename(img));
      if (!existsSync(dest)) { mkdirSync(dir, { recursive: true }); copyFileSync(src, dest); }
      out.push(relative(a.worktree, dest));
    }
    return out;
  }

  /** Phrase pour l'agent : où sont les images de l'humain dans son dossier. */
  protected referencesNote(a: Atelier, imgs = this.syncReferenceImages(a), mode: "references" | "retouche" = "references"): string {
    if (!imgs.length) return "";
    if (mode === "retouche") {
      return `\n\nImages de retouche / captures annotées de l'humain, copiées dans ton dossier (à suivre fidèlement ; ne les passe PAS dans mesurer_references sauf s'il s'agit de nouvelles vues orthographiques complètes, et ne les applique pas en texture/projection sauf demande explicite) :\n${imgs.map((x) => `- ${x}`).join("\n")}`;
    }
    return `\n\nImages de l'humain, copiées dans ton dossier (références de forme à mesurer ; ne les applique pas en texture ni en projection sauf demande explicite de l'humain) :\n${imgs.map((x) => `- ${x}`).join("\n")}`;
  }

  protected atelierOfConversation(cid: number): Atelier {
    const chef = this.atelierChefOfConversation(cid);
    if (chef) return chef.a;
    const byTask = this.atelierTaskOfConversation(cid);
    if (byTask) return byTask.a;
    throw new Error("Cette conversation n'est pas un atelier.");
  }

  /** Outil capturer_angle_atelier du Valideur visuel : prend une vue sphérique ou une frame d'animation à la demande. */
  protected targetAnimationClipIndex(a: Atelier, task: AtelierTask): number {
    const anims = a.assemblage?.animations ?? [];
    if (!anims.length) return 0;
    const hay = `${task.title}\n${task.description}`.toLowerCase();
    for (let i = anims.length - 1; i >= 0; i--) {
      const c = anims[i]!;
      const nom = (c.nom ?? "").trim().toLowerCase();
      const cid = (c.id ?? "").trim().toLowerCase();
      if ((nom && hay.includes(nom)) || (cid && hay.includes(cid))) return i;
    }
    return anims.length - 1;
  }

  protected buildCandidateAssemblyGlb(
    a: Atelier,
    piece: string,
    candidateGlbAbs: string,
    outGlbAbs: string,
    opts: { textured?: boolean } = {},
  ): string | null {
    if (!existsSync(candidateGlbAbs)) return null;
    const as = a.assemblage;
    const targetPiece = slugPiece(piece) || piece;
    const candidateBuf = readFileSync(candidateGlbAbs);
    let replaced = false;
    const placements = as?.placements ?? [];
    const parts = placements.flatMap((p) => {
      if (p.piece === piece || p.piece === targetPiece) {
        replaced = true;
        return [{ nom: p.id, piece: p.piece, glb: candidateBuf, position: p.position, rotation: p.rotation, echelle: p.echelle }];
      }
      const v = this.pieceVersion(a, p.piece);
      if (!v || !/\.glb$/i.test(v.fichier)) return [];
      const abs = join(this.m.root, v.fichier);
      if (!existsSync(abs)) return [];
      return [{ nom: p.id, piece: p.piece, glb: readFileSync(abs), position: p.position, rotation: p.rotation, echelle: p.echelle }];
    });
    if (!placements.length) {
      for (const other of [...new Set(a.versions.map(pieceOf))]) {
        if (other === piece || other === targetPiece) continue;
        const v = this.pieceVersion(a, other);
        if (!v || !/\.glb$/i.test(v.fichier)) continue;
        const abs = join(this.m.root, v.fichier);
        if (!existsSync(abs)) continue;
        parts.push({ nom: `${other}-1`, piece: other, glb: readFileSync(abs), position: [0, 0, 0], rotation: [0, 0, 0], echelle: [1, 1, 1] });
      }
    }
    if (!replaced) {
      parts.push({ nom: `${targetPiece}-candidat`, piece: targetPiece, glb: candidateBuf, position: [0, 0, 0], rotation: [0, 0, 0], echelle: [1, 1, 1] });
    }
    if (!parts.length) return null;
    const useTex = opts.textured === true;
    const proj = useTex && a.projection && existsSync(join(this.m.root, a.projection.texture)) ? a.projection : undefined;
    const glb = assembleGlb(
      parts,
      useTex && as ? (pc, mat) => as.materiaux[`${pc}/${mat}`] : () => undefined,
      (t) => readFileSync(join(this.m.root, t)),
      proj,
      undefined,
      as ? { animations: as.animations, points: as.points, effets: as.effets } : undefined,
    );
    mkdirSync(dirname(outGlbAbs), { recursive: true });
    writeFileSync(outGlbAbs, glb);
    return outGlbAbs;
  }

  protected computePieceOverlapsText(a: Atelier, rawPiece: string, candidateGlbAbs?: string | null): string {
    const piece = slugPiece(rawPiece) || rawPiece;
    const as = a.assemblage;
    if (!as || !as.placements.length) return "(pas d'assemblage : pièce unique)";
    const targetV = this.pieceVersion(a, piece);
    const targetBuf = candidateGlbAbs && existsSync(candidateGlbAbs)
      ? readFileSync(candidateGlbAbs)
      : (targetV && /\.glb$/i.test(targetV.fichier) && existsSync(join(this.m.root, targetV.fichier))
          ? readFileSync(join(this.m.root, targetV.fichier))
          : null);
    if (!targetBuf) return `Pièce « ${piece} » introuvable pour l'analyse de chevauchements.`;

    type PlacedBox = {
      id: string;
      piece: string;
      glb: Buffer;
      position: Vec3;
      rotation: Vec3;
      echelle: Vec3;
      min: Vec3;
      max: Vec3;
    };
    const allBoxes: PlacedBox[] = [];
    let hasTargetPlaced = false;
    for (const p of as.placements) {
      let buf: Buffer | null = null;
      if (p.piece === piece) {
        buf = targetBuf;
        hasTargetPlaced = true;
      } else {
        const v = this.pieceVersion(a, p.piece);
        if (v && /\.glb$/i.test(v.fichier) && existsSync(join(this.m.root, v.fichier))) {
          buf = readFileSync(join(this.m.root, v.fichier));
        }
      }
      if (!buf) continue;
      const bx = assemblyBox([{ glb: buf, position: p.position, rotation: p.rotation, echelle: p.echelle }]);
      allBoxes.push({ id: p.id, piece: p.piece, glb: buf, position: p.position, rotation: p.rotation, echelle: p.echelle, min: bx.min, max: bx.max });
    }
    if (!hasTargetPlaced) {
      const bx = assemblyBox([{ glb: targetBuf, position: [0, 0, 0], rotation: [0, 0, 0], echelle: [1, 1, 1] }]);
      allBoxes.push({ id: `${piece}-candidat`, piece, glb: targetBuf, position: [0, 0, 0], rotation: [0, 0, 0], echelle: [1, 1, 1], min: bx.min, max: bx.max });
    }

    const targets = allBoxes.filter((b) => b.piece === piece);
    const others = allBoxes.filter((b) => b.piece !== piece);
    const r = (n: number) => Math.round(n * 1000) / 1000;
    const fmt = (v: Vec3) => `[${v.map(r).join(", ")}]`;

    // Grille spatiale des triangles voisins (0.5 m) pour détecter les zones dans le vide (ex. au-dessus d'un trou d'aile)
    const CELL = 0.5;
    const grid = new Map<string, number[]>();
    const otherTris: number[] = [];
    for (const o of others) {
      const tris = assemblyTriangles([{ glb: o.glb, position: o.position, rotation: o.rotation, echelle: o.echelle }]);
      const baseOff = otherTris.length;
      for (let i = 0; i < tris.length; i++) otherTris.push(tris[i]!);
      for (let t = 0; t < tris.length; t += 9) {
        const mnX = Math.min(tris[t]!, tris[t + 3]!, tris[t + 6]!) - 0.06;
        const mxX = Math.max(tris[t]!, tris[t + 3]!, tris[t + 6]!) + 0.06;
        const mnY = Math.min(tris[t + 1]!, tris[t + 4]!, tris[t + 7]!) - 0.06;
        const mxY = Math.max(tris[t + 1]!, tris[t + 4]!, tris[t + 7]!) + 0.06;
        const mnZ = Math.min(tris[t + 2]!, tris[t + 5]!, tris[t + 8]!) - 0.06;
        const mxZ = Math.max(tris[t + 2]!, tris[t + 5]!, tris[t + 8]!) + 0.06;
        const x0 = Math.floor(mnX / CELL), x1 = Math.floor(mxX / CELL);
        const y0 = Math.floor(mnY / CELL), y1 = Math.floor(mxY / CELL);
        const z0 = Math.floor(mnZ / CELL), z1 = Math.floor(mxZ / CELL);
        const cellsCount = (x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1);
        if (cellsCount > 125) {
          // Très grand triangle : l'enregistrer dans sa cellule centrale + coins
          for (const [gx, gy, gz] of [[x0, y0, z0], [x1, y1, z1], [Math.floor((x0 + x1) / 2), Math.floor((y0 + y1) / 2), Math.floor((z0 + z1) / 2)]]) {
            const key = `${gx},${gy},${gz}`;
            let bucket = grid.get(key);
            if (!bucket) grid.set(key, (bucket = []));
            bucket.push(baseOff + t);
          }
        } else {
          for (let gx = x0; gx <= x1; gx++) {
            for (let gy = y0; gy <= y1; gy++) {
              for (let gz = z0; gz <= z1; gz++) {
                const key = `${gx},${gy},${gz}`;
                let bucket = grid.get(key);
                if (!bucket) grid.set(key, (bucket = []));
                bucket.push(baseOff + t);
              }
            }
          }
        }
      }
    }

    const ptTriDistSq = (px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) => {
      const abx = bx - ax, aby = by - ay, abz = bz - az;
      const acx = cx - ax, acy = cy - ay, acz = cz - az;
      const apx = px - ax, apy = py - ay, apz = pz - az;
      const d1 = abx * apx + aby * apy + abz * apz;
      const d2 = acx * apx + acy * apy + acz * apz;
      if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;
      const bpx = px - bx, bpy = py - by, bpz = pz - bz;
      const d3 = abx * bpx + aby * bpy + abz * bpz;
      const d4 = acx * bpx + acy * bpy + acz * bpz;
      if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;
      const vc = d1 * d4 - d3 * d2;
      if (vc <= 0 && d1 >= 0 && d3 <= 0) {
        const v = d1 / (d1 - d3);
        const dx = px - (ax + v * abx), dy = py - (ay + v * aby), dz = pz - (az + v * abz);
        return dx * dx + dy * dy + dz * dz;
      }
      const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
      const d5 = abx * cpx + aby * cpy + abz * cpz;
      const d6 = acx * cpx + acy * cpy + acz * cpz;
      if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;
      const vb = d5 * d2 - d1 * d6;
      if (vb <= 0 && d2 >= 0 && d6 <= 0) {
        const w = d2 / (d2 - d6);
        const dx = px - (ax + w * acx), dy = py - (ay + w * acy), dz = pz - (az + w * acz);
        return dx * dx + dy * dy + dz * dz;
      }
      const va = d3 * d6 - d5 * d4;
      if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
        const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
        const dx = px - (bx + w * (cx - bx)), dy = py - (by + w * (cy - by)), dz = pz - (bz + w * (cz - bz));
        return dx * dx + dy * dy + dz * dz;
      }
      const denom = 1 / (va + vb + vc || 1);
      const v = vb * denom, w = vc * denom;
      const dx = px - (ax + abx * v + acx * w), dy = py - (ay + aby * v + acy * w), dz = pz - (az + abz * v + acz * w);
      return dx * dx + dy * dy + dz * dz;
    };

    const out: string[] = [];
    for (const tg of targets) {
      out.push(`Cible ${tg.id} — boîte monde min=${fmt(tg.min)} max=${fmt(tg.max)} :`);
      const overlaps: string[] = [];
      let nearestGap = Infinity;
      let nearestName = "";
      for (const o of others) {
        const ox0 = Math.max(tg.min[0], o.min[0]), ox1 = Math.min(tg.max[0], o.max[0]);
        const oy0 = Math.max(tg.min[1], o.min[1]), oy1 = Math.min(tg.max[1], o.max[1]);
        const oz0 = Math.max(tg.min[2], o.min[2]), oz1 = Math.min(tg.max[2], o.max[2]);
        const gx = Math.max(0, ox0 - ox1), gy = Math.max(0, oy0 - oy1), gz = Math.max(0, oz0 - oz1);
        const gap = Math.hypot(gx, gy, gz);
        if (gap < nearestGap) { nearestGap = gap; nearestName = o.id; }
        if (ox1 >= ox0 - 0.005 && oy1 >= oy0 - 0.005 && oz1 >= oz0 - 0.005) {
          overlaps.push(`  • ${o.id} : zone commune x[${r(ox0)}..${r(ox1)}] y[${r(oy0)}..${r(oy1)}] z[${r(oz0)}..${r(oz1)}]`);
        }
      }
      if (overlaps.length) out.push(...overlaps);
      else out.push(`  • aucun recouvrement de boîte (plus proche voisin : ${nearestName || "aucun"} à ${r(nearestGap)} m)`);

      const tTris = assemblyTriangles([{ glb: tg.glb, position: tg.position, rotation: tg.rotation, echelle: tg.echelle }]);
      const triTotal = Math.floor(tTris.length / 9);
      const step = Math.max(1, Math.floor(triTotal / 500));
      let sampled = 0, inBox = 0, nearSurface = 0, inVoid = 0;
      const voidMin: Vec3 = [Infinity, Infinity, Infinity];
      const voidMax: Vec3 = [-Infinity, -Infinity, -Infinity];
      const seenTri = new Set<number>();
      for (let ti = 0; ti < triTotal; ti += step) {
        const k = ti * 9;
        const cx = (tTris[k]! + tTris[k + 3]! + tTris[k + 6]!) / 3;
        const cy = (tTris[k + 1]! + tTris[k + 4]! + tTris[k + 7]!) / 3;
        const cz = (tTris[k + 2]! + tTris[k + 5]! + tTris[k + 8]!) / 3;
        sampled++;
        const insideAnyBox = others.some(
          (o) => cx >= o.min[0] - 0.01 && cx <= o.max[0] + 0.01 && cy >= o.min[1] - 0.01 && cy <= o.max[1] + 0.01 && cz >= o.min[2] - 0.01 && cz <= o.max[2] + 0.01,
        );
        if (insideAnyBox) inBox++;
        const gx = Math.floor(cx / CELL), gy = Math.floor(cy / CELL), gz = Math.floor(cz / CELL);
        seenTri.clear();
        let bestSq = Infinity;
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
          const bucket = grid.get(`${gx + dx},${gy + dy},${gz + dz}`);
          if (!bucket) continue;
          for (const off of bucket) {
            if (seenTri.has(off)) continue;
            seenTri.add(off);
            const dSq = ptTriDistSq(
              cx, cy, cz,
              otherTris[off]!, otherTris[off + 1]!, otherTris[off + 2]!,
              otherTris[off + 3]!, otherTris[off + 4]!, otherTris[off + 5]!,
              otherTris[off + 6]!, otherTris[off + 7]!, otherTris[off + 8]!,
            );
            if (dSq < bestSq) bestSq = dSq;
          }
        }
        if (bestSq <= 0.06 * 0.06) {
          nearSurface++;
        } else {
          inVoid++;
          voidMin[0] = Math.min(voidMin[0], cx); voidMin[1] = Math.min(voidMin[1], cy); voidMin[2] = Math.min(voidMin[2], cz);
          voidMax[0] = Math.max(voidMax[0], cx); voidMax[1] = Math.max(voidMax[1], cy); voidMax[2] = Math.max(voidMax[2], cz);
        }
      }
      if (sampled > 0) {
        const pctBox = Math.round((inBox / sampled) * 100);
        const pctSurf = Math.round((nearSurface / sampled) * 100);
        const pctVoid = Math.round((inVoid / sampled) * 100);
        out.push(
          `  • surface (${sampled} tris éch.) : ${pctBox}% dans une boîte voisine · ${pctSurf}% à ≤ 6 cm d'une peau voisine · ${pctVoid}% sans contact surface` +
            (inVoid > 0 ? ` (zone hors surface x[${r(voidMin[0])}..${r(voidMax[0])}] y[${r(voidMin[1])}..${r(voidMax[1])}] z[${r(voidMin[2])}..${r(voidMax[2])}])` : ""),
        );
      }
    }
    return out.join("\n");
  }

  protected async captureAtelierAngle(cid: number, args: CaptureAngleArgs): Promise<ToolOutput> {
    const wt = this.atelierTaskOfConversation(cid);
    if (!wt) throw new Error("capturer_angle_atelier est réservé aux Valideurs d'atelier.");
    const { a, task } = wt;
    const valDir = join(this.m.factory.data, "atelier", a.id, "validation", `${task.id}-try${task.attempts}`);
    const glbAbs = await this.resolveValidationGlb(a, task, valDir);
    if (!glbAbs || !existsSync(glbAbs)) throw new Error("Aucun assemblage .glb disponible pour cette capture.");
    const clipIndex = args.clip !== undefined
      ? args.clip
      : (task.type === "animation" ? this.targetAnimationClipIndex(a, task) : undefined);
    const tag = `az${Math.round(args.azimuth)}_el${Math.round(args.elevation)}${args.temps_anim !== undefined ? `_t${args.temps_anim.toFixed(2)}` : ""}`;
    const outPng = join(valDir, `custom_${tag}_${Date.now()}.png`);
    const err = await renderCustomAngleGlb(this.m.root, glbAbs, outPng, {
      azimuth: args.azimuth,
      elevation: args.elevation,
      distance: args.distance,
      animTime: args.temps_anim,
      clipIndex,
    });
    if (err) throw new Error(err);
    const rel = relative(this.m.root, outPng);
    const label = `assemblage angle(${Math.round(args.azimuth)}°,${Math.round(args.elevation)}°${args.temps_anim !== undefined ? ` @${args.temps_anim.toFixed(2)}s` : ""})`;
    task.validationCaptures = [...(task.validationCaptures ?? []), { label, path: rel }];
    const runRec = this.currentAtelierTaskRun(task);
    if (runRec) runRec.validationCaptures = [...(runRec.validationCaptures ?? []), { label, path: rel }];
    await this.saveAtelier(a);
    return [
      { type: "text", text: `Capture ${label} générée (${rel}).` },
      { type: "image", data: readFileSync(outPng).toString("base64"), mimeType: "image/png" },
    ];
  }

  protected conversationSupportsVideo(cid: number): boolean {
    const chef = this.atelierChefOfConversation(cid);
    if (chef) {
      const cfg = this.resolveAtelierRoleConfig(chef.a, this.staffRoleForAtelierAgent(chef.domain));
      return modelSupportsVideo(cfg.model, cfg.provider);
    }
    const wt = this.atelierTaskOfConversation(cid);
    if (wt) {
      const cfg = this.resolveAtelierRoleConfig(wt.a, this.staffRoleForAtelierTask(wt.task.type, wt.kind === "worker" ? "worker" : "review"));
      return modelSupportsVideo(cfg.model, cfg.provider);
    }
    const role = this.roleOf(cid);
    if (!role) return false;
    return modelSupportsVideo(this.m.models.roles[role]?.model ?? "", this.m.models.roles[role]?.provider);
  }

  /** Outil capturer_video_atelier (Valideurs et Ouvrier Animations) : filme une courte vidéo MP4 du modèle ou d'un clip. */
  protected async captureAtelierVideo(cid: number, args: CaptureVideoAtelierArgs): Promise<ToolOutput> {
    const wt = this.atelierTaskOfConversation(cid);
    if (!wt) throw new Error("capturer_video_atelier est réservé aux Valideurs et Ouvriers d'atelier.");
    const { a, task } = wt;
    const valDir = join(this.m.factory.data, "atelier", a.id, "validation", `${task.id}-try${task.attempts}`);
    const glbAbs = await this.resolveValidationGlb(a, task, valDir);
    if (!glbAbs || !existsSync(glbAbs)) throw new Error("Aucun assemblage .glb disponible pour cette vidéo.");
    const mode: "animation" | "turntable" = args.mode ?? (task.type === "animation" ? "animation" : "turntable");
    const clipIndex = args.clip !== undefined
      ? args.clip
      : (mode === "animation" ? this.targetAnimationClipIndex(a, task) : undefined);
    const outMp4 = join(valDir, `video_${mode}_${Date.now()}.mp4`);
    const split = mode === "animation" ? (args.split ?? args.azimuth === undefined) : false;
    const vres = await renderVideoGlb(this.m.root, glbAbs, outMp4, {
      mode,
      clipIndex,
      azimuth: args.azimuth,
      elevation: args.elevation,
      distance: args.distance,
      split,
      frames: args.frames ?? (mode === "animation" ? 28 : 24),
      fps: args.fps ?? 10,
      size: split ? 320 : 448,
    });
    if (!vres.ok) throw new Error(vres.error || "Échec de la génération vidéo.");
    const rel = relative(this.m.root, outMp4);
    const label = mode === "animation"
      ? `vidéo animation (clip ${clipIndex ?? 0}, ${vres.frames} imgs)`
      : `vidéo turntable 360° (${vres.frames} imgs)`;
    task.validationCaptures = [...(task.validationCaptures ?? []), { label, path: rel }];
    const runRec = this.currentAtelierTaskRun(task);
    if (runRec) runRec.validationCaptures = [...(runRec.validationCaptures ?? []), { label, path: rel }];
    await this.saveAtelier(a);
    return buildVideoToolParts(outMp4, { label: `${label} (${rel})`, supportsVideo: this.conversationSupportsVideo(cid) });
  }

  protected readAtelierPieceSource(cid: number, args: ReadPieceSourceArgs): string {
    const a = this.atelierOfConversation(cid);
    const raw = (args.piece ?? "").trim();
    const piece = a.versions.map(pieceOf).find((x) => x === raw) ?? slugPiece(raw);
    const matching = a.versions.filter((v) => pieceOf(v) === piece);
    if (!piece || !matching.length) {
      const avail = [...new Set(a.versions.map(pieceOf))];
      throw new Error(`Pièce introuvable : « ${raw} ». Pièces actuelles : ${avail.join(", ") || "aucune"}.`);
    }
    const ver = args.version !== undefined
      ? matching.find((v) => v.n === args.version)
      : this.pieceVersion(a, piece);
    if (!ver) throw new Error(`Version v${args.version} introuvable pour « ${piece} ».`);

    const round = (n: number) => Math.round(n * 1000) / 1000;
    const fmt = (v: Vec3) => `[${v.map(round).join(", ")}]`;
    const lines: string[] = [
      `Pièce « ${piece} » · version v${ver.n} (${ver.source ? `source ${ver.source}` : "sans fichier .sculta"}, glb ${ver.fichier})`,
    ];
    const glbAbs = join(this.m.root, ver.fichier);
    if (existsSync(glbAbs)) {
      try {
        const buf = readFileSync(glbAbs);
        const st = glbStats(buf);
        const mats = glbMaterials(buf);
        lines.push(`Stats glTF : ${st.triangles} triangles · ${st.vertices} sommets · ${Math.round(st.bytes / 1024)} Ko · matériaux=[${mats.join(", ")}]`);
        const pls = (a.assemblage?.placements ?? []).filter((p) => p.piece === piece);
        if (pls.length) {
          for (const p of pls) {
            const bx = assemblyBox([{ glb: buf, position: p.position, rotation: p.rotation, echelle: p.echelle }]);
            lines.push(`Placement ${p.id} : boîte monde min=${fmt(bx.min)} max=${fmt(bx.max)}`);
          }
        } else {
          const bx = assemblyBox([{ glb: buf, position: [0, 0, 0], rotation: [0, 0, 0], echelle: [1, 1, 1] }]);
          lines.push(`Boîte locale : min=${fmt(bx.min)} max=${fmt(bx.max)}`);
        }
      } catch { /* ignore */ }
    }
    if (ver.source && existsSync(join(this.m.root, ver.source))) {
      const code = readFileSync(join(this.m.root, ver.source), "utf8");
      lines.push("", "```sculta", code.trimEnd(), "```");
    } else {
      lines.push("(aucun code .sculta enregistré pour cette version)");
    }
    return lines.join("\n");
  }

  protected async previewPieceInAssembly(cid: number, args: PreviewInAssemblyArgs, cwd: string): Promise<ToolOutput> {
    this.requireAtelierWorker(cid, "Prévisualiser en assemblage");
    const wt = this.atelierTaskOfConversation(cid);
    const a = wt ? wt.a : this.atelierOfConversation(cid);
    const piece = wt?.task.piece ?? slugPiece(args.fichier ?? "");
    let glbAbs: string | null = null;
    if (args.fichier?.trim()) {
      const abs = resolve(cwd, args.fichier.trim());
      if (!(abs.startsWith(cwd + "/") || abs.startsWith(this.m.root + "/")) || !existsSync(abs) || !/\.glb$/i.test(abs)) {
        throw new Error(`.glb introuvable dans ton dossier : ${args.fichier}`);
      }
      glbAbs = abs;
    } else if (wt) {
      glbAbs = this.findAtelierTaskArtifacts(a, wt.task.piece, cwd).glb?.abs ?? null;
    }
    if (!glbAbs || !existsSync(glbAbs)) {
      throw new Error(`Aucun .glb candidat trouvé${piece ? ` pour « ${piece} »` : ""}. Construis d'abord le modèle avec three_asset.`);
    }

    const dir = join(this.m.factory.data, "atelier", a.id, "assemblage");
    const candGlbAbs = this.buildCandidateAssemblyGlb(a, piece, glbAbs, join(dir, `preview-candidat-${slugPiece(piece) || "piece"}.glb`));
    if (!candGlbAbs) {
      throw new Error("Aucun assemblage existant pour prévisualiser la pièce en place (utilise read sur l'aperçu de la pièce).");
    }
    const overlapTxt = this.computePieceOverlapsText(a, piece, glbAbs);
    const outPng = join(dir, `preview-candidat-${slugPiece(piece) || "piece"}-${Date.now()}.png`);
    const err = (args.azimuth !== undefined || args.elevation !== undefined)
      ? await renderCustomAngleGlb(this.m.root, candGlbAbs, outPng, {
          azimuth: args.azimuth ?? 25,
          elevation: args.elevation ?? 28,
          distance: args.distance ?? 1,
        })
      : await renderGlb(this.m.root, candGlbAbs, outPng);
    if (err) throw new Error(err);

    return [
      {
        type: "text",
        text: `Prévisualisation en assemblage de « ${piece} » (${relative(this.m.root, candGlbAbs)}) :\n${overlapTxt}`,
      },
      { type: "image", data: readFileSync(outPng).toString("base64"), mimeType: "image/png" },
    ];
  }

  protected measureAtelierOverlaps(cid: number, args: MeasureOverlapsArgs, cwd: string): string {
    const wt = this.atelierTaskOfConversation(cid);
    const a = wt ? wt.a : this.atelierOfConversation(cid);
    const piece = (args.piece?.trim() ? slugPiece(args.piece.trim()) : "") || wt?.task.piece || "";
    if (!piece) throw new Error("Précise le nom de la pièce à analyser (piece).");
    let candidateGlbAbs: string | null = null;
    if (args.fichier?.trim()) {
      const abs = resolve(cwd, args.fichier.trim());
      if (!(abs.startsWith(cwd + "/") || abs.startsWith(this.m.root + "/")) || !existsSync(abs) || !/\.glb$/i.test(abs)) {
        throw new Error(`.glb introuvable dans ton dossier : ${args.fichier}`);
      }
      candidateGlbAbs = abs;
    } else if (wt && (wt.task.type === "piece" || wt.task.type === "retouche") && wt.task.piece === piece) {
      candidateGlbAbs = this.findAtelierTaskArtifacts(a, piece, cwd).glb?.abs ?? null;
    }
    return this.computePieceOverlapsText(a, piece, candidateGlbAbs);
  }

  /** Outil inspecter_assemblage_atelier : inventaire exact (boîtes monde des placements, points, effets, clips). */
  protected inspectAtelierAssembly(cid: number): string {
    const a = this.atelierOfConversation(cid);
    const as = a.assemblage;
    if (!as || !as.placements.length) return "(assemblage vide : aucun placement)";
    const round = (n: number) => Math.round(n * 1000) / 1000;
    const fmt = (v: Vec3) => `[${v.map(round).join(", ")}]`;
    const lines: string[] = [
      `Atelier ${a.id} (« ${a.titre} ») — Assemblage r${as.rev} (repère glTF : +Y haut, +Z avant, +X droite ; mètres, degrés) :`,
      `Placements (${as.placements.length}) :`,
    ];
    for (const p of as.placements) {
      const v = this.pieceVersion(a, p.piece);
      let boxTxt = "";
      if (v && /\.glb$/i.test(v.fichier) && existsSync(join(this.m.root, v.fichier))) {
        try {
          const bx = assemblyBox([{ glb: readFileSync(join(this.m.root, v.fichier)), position: p.position, rotation: p.rotation, echelle: p.echelle }]);
          const ctr: Vec3 = [(bx.min[0] + bx.max[0]) / 2, (bx.min[1] + bx.max[1]) / 2, (bx.min[2] + bx.max[2]) / 2];
          const sz: Vec3 = [bx.max[0] - bx.min[0], bx.max[1] - bx.min[1], bx.max[2] - bx.min[2]];
          boxTxt = ` | boîte monde min=${fmt(bx.min)} max=${fmt(bx.max)} centre=${fmt(ctr)} taille=${fmt(sz)}`;
        } catch { /* ignore */ }
      }
      lines.push(`- ${p.id} (pièce ${p.piece} v${v?.n ?? "?"}) pos=${fmt(p.position)} rot=${fmt(p.rotation)} échelle=${fmt(p.echelle)}${boxTxt}`);
    }
    lines.push(`Points d'attache (${as.points?.length ?? 0}) :`);
    if (as.points?.length) {
      for (const pt of as.points) {
        lines.push(`- ${pt.id} (${pt.parent ? `parent ${pt.parent}` : "racine"}) pos=${fmt(pt.position)}${pt.rotation ? ` rot=${fmt(pt.rotation)}` : ""}${pt.role ? ` — ${pt.role}` : ""}`);
      }
    } else lines.push("- aucun");
    lines.push(`Effets d'animation (${as.effets?.length ?? 0}) :`);
    if (as.effets?.length) {
      for (const ef of as.effets) {
        lines.push(`- ${ef.id} (${ef.forme}${ef.parent ? `, parent ${ef.parent}` : ""}) pos=${fmt(ef.position)} dim=${fmt(ef.dimensions)} ancre=${ef.ancre ?? (ef.forme === "cone" || ef.forme === "cylindre" ? "base_avant" : "centre")} couleurs=${ef.couleur}${ef.couleurFin ? `→${ef.couleurFin}` : ""}${ef.visibleAuRepos ? " visibleAuRepos" : " cachéAuRepos"}`);
      }
    } else lines.push("- aucun");
    lines.push(`Animations (${as.animations?.length ?? 0}) :`);
    if (as.animations?.length) {
      for (const [idx, cl] of as.animations.entries()) {
        lines.push(`- [${idx}] ${cl.nom} (id=${cl.id}, mode=${cl.mode}, duree=${cl.duree}s, lissage=${cl.lissage}) cibles=[${cl.pistes.map((p) => p.cible).join(", ")}]`);
      }
    } else lines.push("- aucune");
    return lines.join("\n");
  }

  /** Outil definir_animation_atelier : ajoute/met à jour points, effets et/ou 1 clip sans écraser les autres éléments. */
  protected async defineAtelierAnimation(cid: number, args: DefineAnimationArgs): Promise<ToolOutput> {
    this.requireAtelierWorker(cid, "Définir une animation");
    const wt = this.atelierTaskOfConversation(cid);
    if (wt && wt.task.type !== "animation") {
      throw new Error("definir_animation_atelier est réservé aux tickets de type animation.");
    }
    const a = wt ? wt.a : this.atelierOfConversation(cid);
    if (!a.versions.length) throw new Error("Aucune pièce disponible dans cet atelier.");
    const as = this.assemblageOf(a);
    if (!as.placements.length) throw new Error("Aucun placement dans l'assemblage.");
    if (!args.clip && !args.points?.length && !args.effets?.length && !args.supprimer_effets?.length) {
      throw new Error("Fournis au moins un champ : points, effets, supprimer_effets ou clip.");
    }

    const prevPoints = clone(as.points ?? []);
    const prevEffets = clone(as.effets ?? []);
    const prevAnimations = clone(as.animations ?? []);
    const validPlacementIds = new Set(as.placements.map((p) => p.id));

    try {
      if (args.points?.length) {
        const sanitizedPts = this.sanitizePoints(args.points, validPlacementIds);
        const merged = [...prevPoints];
        for (const pt of sanitizedPts) {
          const i = merged.findIndex((x) => x.id === pt.id);
          if (i >= 0) merged[i] = pt; else merged.push(pt);
        }
        as.points = merged;
      }

      const validPointIds = new Set((as.points ?? []).map((pt) => pt.id));
      let curEffets = [...prevEffets];
      if (args.supprimer_effets?.length) {
        const drop = new Set(args.supprimer_effets.map((s) => s.trim()));
        curEffets = curEffets.filter((ef) => !drop.has(ef.id));
      }
      if (args.effets?.length) {
        const sanitizedEffs = this.sanitizeEffets(args.effets, validPlacementIds, validPointIds);
        for (const ef of sanitizedEffs) {
          const i = curEffets.findIndex((x) => x.id === ef.id);
          if (i >= 0) curEffets[i] = ef; else curEffets.push(ef);
        }
      }
      as.effets = curEffets;

      const validTargets = new Set([...validPlacementIds, ...(as.effets ?? []).map((e) => e.id)]);
      let targetClipIdx = Math.max(0, (as.animations?.length ?? 1) - 1);
      if (args.clip) {
        const rawTracks = Array.isArray(args.clip.pistes) ? args.clip.pistes : [];
        const missing = rawTracks.map((t) => (t?.cible ?? "").trim()).filter((c) => c && !validTargets.has(c));
        if (missing.length) {
          throw new Error(
            `Cible(s) introuvable(s) dans l'assemblage : ${missing.join(", ")}. Cibles valides : ${[...validTargets].join(", ") || "aucune"}.`,
          );
        }
        const [cleanClip] = this.sanitizeAnimations([args.clip], validTargets);
        if (!cleanClip) throw new Error("Clip invalide ou sans piste exploitable.");
        const mergedAnims = [...prevAnimations];
        const existingIdx = mergedAnims.findIndex((c) => c.id === cleanClip.id || c.nom === cleanClip.nom);
        if (existingIdx >= 0) {
          mergedAnims[existingIdx] = cleanClip;
          targetClipIdx = existingIdx;
        } else {
          mergedAnims.push(cleanClip);
          targetClipIdx = mergedAnims.length - 1;
        }
        as.animations = mergedAnims;
      } else if (args.supprimer_effets?.length && as.animations?.length) {
        as.animations = as.animations
          .map((clip) => ({ ...clip, pistes: clip.pistes.filter((tr) => validTargets.has(tr.cible)) }))
          .filter((clip) => clip.pistes.length > 0);
      }

      as.parHumain = false;
      await this.rebuildAssemblage(a);

      if (args.clip && as.fichierBase) {
        const sum = glbAnimationSummary(readFileSync(join(this.m.root, as.fichierBase)));
        const targetSum = sum[targetClipIdx] ?? sum.find((s) => s.name === args.clip!.nom || s.name === args.clip!.id);
        if (!targetSum || targetSum.movingChannels <= 0) {
          throw new Error(`Le clip « ${args.clip.nom} » est statique (0 canal animé entre t=0 et t=1). Vérifie les clés ou l'ancrage.`);
        }
      }
    } catch (e) {
      as.points = prevPoints;
      as.effets = prevEffets;
      as.animations = prevAnimations;
      if (as.placements.length > 0) await this.rebuildAssemblage(a).catch(() => {});
      throw e;
    }

    await this.saveAtelier(a);
    this.event(null, "atelier", "info", `atelier ${a.id} : animation définie (assemblage r${as.rev})`);

    const dir = join(this.m.factory.data, "atelier", a.id, "assemblage");
    const stripPng = join(dir, `anim-preview-r${as.rev}.png`);
    const clipIdxForStrip = args.clip
      ? Math.max(0, (as.animations ?? []).findIndex((c) => c.nom === args.clip!.nom || c.id === args.clip!.id))
      : Math.max(0, (as.animations?.length ?? 1) - 1);
    const baseGlbAbs = await this.ensureBaseAssemblageGlb(a);
    let renderedImgPath: string | null = null;
    if (baseGlbAbs && (as.animations?.length ?? 0) > 0) {
      const errStrip = await renderAnimStripGlb(this.m.root, baseGlbAbs, stripPng, {
        azimuth: 145, elevation: 18, distance: 1.05, clipIndex: clipIdxForStrip, temps: [0, 0.25, 0.5, 0.75, 1],
      }).catch(() => "erreur");
      if (!errStrip && existsSync(stripPng)) renderedImgPath = stripPng;
    }
    if (!renderedImgPath) {
      const fallbackErr = await this.renderAssemblage(a, "base").catch(() => "erreur");
      if (!fallbackErr && as.apercuBase && existsSync(join(this.m.root, as.apercuBase))) {
        renderedImgPath = join(this.m.root, as.apercuBase);
      }
      await this.saveAtelier(a);
    }

    const summaryLines = baseGlbAbs && existsSync(baseGlbAbs)
      ? glbAnimationSummary(readFileSync(baseGlbAbs))
        .map((s, idx) => `- [${idx}] ${s.name} : dur=${s.duration.toFixed(2)}s, canaux=${s.movingChannels}/${s.channels} (dTrans=${s.maxTranslationDelta.toFixed(3)}m, dRot=${s.maxRotationDeg.toFixed(1)}°, dScl=${s.maxScaleDelta.toFixed(3)})`)
      : [];
    const out: ToolOutput = [
      {
        type: "text",
        text: `Assemblage r${as.rev} mis à jour.\n${this.describeAssemblage(a, { includeUnplaced: false, includeMaterials: false })}` +
          (summaryLines.length ? `\nRésumé glTF réel :\n${summaryLines.join("\n")}` : ""),
      },
    ];
    if (renderedImgPath && existsSync(renderedImgPath)) {
      out.push({ type: "image", data: readFileSync(renderedImgPath).toString("base64"), mimeType: "image/png" });
    }
    return out;
  }

  /** Outil previsualiser_animation : rend une bande multi-instants d'un clip sous l'angle demandé. */
  protected async previewAtelierAnimation(cid: number, args: PreviewAnimationArgs): Promise<ToolOutput> {
    const wt = this.atelierTaskOfConversation(cid);
    const a = wt ? wt.a : this.atelierOfConversation(cid);
    const as = a.assemblage;
    const glbAbs = await this.ensureBaseAssemblageGlb(a);
    if (!glbAbs || !existsSync(glbAbs)) {
      throw new Error("Aucun modèle .glb disponible dans cet atelier.");
    }
    const anims = as!.animations ?? [];
    if (!anims.length) throw new Error("Aucune animation définie dans l'assemblage.");
    let clipIdx = wt ? this.targetAnimationClipIndex(a, wt.task) : anims.length - 1;
    if (args.clip !== undefined && args.clip.trim() !== "") {
      const q = args.clip.trim();
      if (/^\d+$/.test(q)) {
        const n = Number(q);
        if (n < 0 || n >= anims.length) throw new Error(`Index de clip invalide : ${n} (0..${anims.length - 1}).`);
        clipIdx = n;
      } else {
        const found = anims.findIndex((c) => c.id.toLowerCase() === q.toLowerCase() || c.nom.toLowerCase() === q.toLowerCase());
        if (found < 0) throw new Error(`Clip introuvable : « ${q} ». Clips disponibles : ${anims.map((c) => c.nom).join(", ")}.`);
        clipIdx = found;
      }
    }
    const temps = (args.temps?.length ? args.temps : [0, 0.25, 0.5, 0.75, 1])
      .map((n) => Math.max(0, Math.min(1, Number(n))))
      .filter((n) => Number.isFinite(n));
    const az = args.azimuth ?? 145;
    const el = args.elevation ?? 18;
    const dist = args.distance ?? 1.05;
    const dir = wt
      ? join(this.m.factory.data, "atelier", a.id, "validation", `${wt.task.id}-try${wt.task.attempts}`)
      : join(this.m.factory.data, "atelier", a.id, "assemblage");
    const outPng = join(dir, `strip_c${clipIdx}_az${Math.round(az)}_el${Math.round(el)}_${Date.now()}.png`);
    const err = await renderAnimStripGlb(this.m.root, glbAbs, outPng, { azimuth: az, elevation: el, distance: dist, clipIndex: clipIdx, temps });
    if (err) throw new Error(err);

    const rel = relative(this.m.root, outPng);
    const clip = anims[clipIdx]!;
    if (wt && wt.kind === "review") {
      const label = `bande ${clip.nom} (${Math.round(az)}°,${Math.round(el)}°)`;
      wt.task.validationCaptures = [...(wt.task.validationCaptures ?? []), { label, path: rel }];
      const runRec = this.currentAtelierTaskRun(wt.task);
      if (runRec) runRec.validationCaptures = [...(runRec.validationCaptures ?? []), { label, path: rel }];
      await this.saveAtelier(a);
    }
    const sum = glbAnimationSummary(readFileSync(glbAbs))[clipIdx];
    return [
      {
        type: "text",
        text: `Bande « ${clip.nom} » (${temps.map((t) => `${Math.round(t * 100)}%`).join(", ")}) sous az=${az}°, el=${el}°, dist=${dist}` +
          (sum ? ` — canaux actifs=${sum.movingChannels}/${sum.channels} (dTrans=${sum.maxTranslationDelta.toFixed(3)}m, dRot=${sum.maxRotationDeg.toFixed(1)}°, dScl=${sum.maxScaleDelta.toFixed(3)})` : ""),
      },
      { type: "image", data: readFileSync(outPng).toString("base64"), mimeType: "image/png" },
    ];
  }

  /** Outil mesurer_references : fige les vues de référence de l'atelier et en donne les mesures en mètres. */
  async measureReferences(cid: number, x: ReferencesArgs, cwd: string): Promise<ToolOutput> {
    this.requireAtelierWorker(cid, "Mesurer des références");
    const a = this.atelierOfConversation(cid);
    if (!(x.longueur > 0 && x.longueur < 10_000)) throw new Error("longueur : la longueur réelle de l'objet en mètres (> 0).");
    if (!x.references?.length) throw new Error("references : au moins une vue (le côté et le dessus de préférence).");
    const dir = join(this.m.factory.data, "atelier", a.id, "references");
    mkdirSync(dir, { recursive: true });
    const refs: { vue: string; image: string }[] = [];
    for (const r of x.references) {
      const vue = r.vue === "cote" ? "cote_gauche" : r.vue;
      if (!(VUES as readonly string[]).includes(vue)) throw new Error(`vue inconnue : ${r.vue} (${VUES.join(", ")})`);
      if (refs.some((y) => y.vue === vue)) throw new Error(`vue ${vue} donnée deux fois`);
      const abs = resolve(cwd, r.image);
      if (!(abs.startsWith(cwd + "/") || abs.startsWith(this.m.root + "/")) || !existsSync(abs) || !statSync(abs).isFile()) throw new Error(`Image introuvable dans ton dossier : ${r.image}`);
      if (!/\.(png|jpe?g|webp)$/i.test(abs)) throw new Error(`${r.image} : PNG, JPEG ou WebP attendu`);
      const dest = join(dir, `${vue}${extname(abs).toLowerCase()}`);
      copyFileSync(abs, dest);
      refs.push({ vue, image: relative(this.m.root, dest) });
    }
    a.references = refs;
    a.longueur = x.longueur;
    await this.saveAtelier(a);
    const mdir = join(dir, "mesures");
    rmSync(mdir, { recursive: true, force: true });
    const res = await compareGlb(this.m.root, null, refs.map((r) => ({ vue: r.vue, image: join(this.m.root, r.image) })), mdir, x.longueur);
    if (typeof res === "string") throw new Error(res);
    // Planche de projection (les vues recadrées) : peinture des matériaux en `projection`.
    const atlas = join(mdir, "projection.jpg");
    if (res.projection && existsSync(atlas)) {
      const dest = join(dir, `projection-${createHash("sha1").update(readFileSync(atlas)).digest("hex").slice(0, 8)}.jpg`);
      for (const f of readdirSync(dir)) if (/^projection-[0-9a-f]+\.jpg$/.test(f)) rmSync(join(dir, f), { force: true });
      copyFileSync(atlas, dest);
      a.projection = { texture: relative(this.m.root, dest), vues: res.projection, ...(res.colonnes ? { colonnes: res.colonnes } : {}) };
    } else delete a.projection;
    // Contours par plan (repère sculta), base de generer_piece.
    const contours: Contours = {};
    for (const v of res.vues) {
      const m = v.mesures;
      if (m?.plan_sculta && m.contours_sculta?.length && !contours[m.plan_sculta as keyof Contours]) contours[m.plan_sculta as keyof Contours] = m.contours_sculta;
    }
    const cfile = join(dir, "contours.json");
    writeFileSync(cfile, JSON.stringify(contours));
    a.contours = relative(this.m.root, cfile);
    // Silhouettes en sculta dans le dossier de l'agent : la forme exacte des vues, à intersecter avec ses volumes.
    const sil = silhouettesSculta(res);
    const silRel = ".cache/references/silhouettes.sculta";
    if (sil) { mkdirSync(join(cwd, ".cache/references"), { recursive: true }); writeFileSync(join(cwd, silRel), sil); }
    await this.saveAtelier(a);
    if (a.assemblage) { await this.rebuildAssemblage(a); await this.saveAtelier(a); }
    this.event(null, "atelier", "info", `atelier ${a.id} : ${refs.length} vue(s) de référence mesurée(s)`);
    const out: ToolOutput = [{ type: "text", text:
      `${refs.length} vue(s) de référence enregistrée(s) pour ${a.id} (longueur ${x.longueur} m).\n\n${this.describeMesures(res)}` +
      (sil ? `\n\nSilhouettes exactes (contours des vues, repère sculta, centrées) écrites dans ${silRel} : variables _haut, _cote, _face (prismes à intersecter) et un exemple de coque brute. Copie le bloc en tête de ton .sculta.` : "") +
      (contours.xy && contours.yz ? `\n\nÉtendues pleines par station (repère sculta, pour choisir les zones de generer_piece) :\n${tableau(contours, 32)}` : "") +
      `\nCouleurs : n'applique AUCUNE texture ni projection: true sauf demande explicite de l'humain ; par défaut, donne à chaque pièce une couleur unie distincte.` }];
    if (res.image) out.push({ type: "text", text: "Détourage (référence | silhouette retenue) : si une silhouette inclut le sol, une ombre ou perd une partie de l'objet, dis-le à l'humain et méfie-toi de ses mesures." }, { type: "image", data: readFileSync(res.image).toString("base64"), mimeType: "image/png" });
    return out;
  }

  /** Mesures des références, lisibles par l'agent : boîte et profils tranche par tranche. */
  protected describeMesures(res: Comparaison): string {
    const f = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(2)}`);
    const lines: string[] = [
      "Mesures en mètres, depuis le centre de chaque silhouette ; « horizontal » va de la gauche à la droite de l'image, « vertical » du bas vers le haut.",
    ];
    for (const v of res.vues) {
      if (v.erreur) { lines.push(`\n${v.vue} : ${v.erreur}`); continue; }
      const m = v.mesures;
      if (!m) { lines.push(`\n${v.vue} : ${v.mesures_note ?? "pas de mesure"}`); continue; }
      const [h, vv] = m.axes_image;
      lines.push(`\n${v.vue} — horizontal = axe ${h}, vertical = axe ${vv} ; taille ${m.taille_m[0].toFixed(2)} × ${m.taille_m[1].toFixed(2)} m`);
      lines.push(`  tranches verticales (position horizontale : haut / bas) : ${(m.colonnes ?? []).map((c) => `${f(c[0])}: ${f(c[1])}/${f(c[2])}`).join(" ; ")}`);
      lines.push(`  tranches horizontales (position verticale : gauche / droite) : ${(m.rangees ?? []).map((c) => `${f(c[0])}: ${f(c[1])}/${f(c[2])}`).join(" ; ")}`);
    }
    return lines.join("\n");
  }

  /** Comparaison d'un .glb aux références de l'atelier, mise en forme pour l'agent (texte + planche). */
  protected async compareOutput(a: Atelier, glb: string, cible: string): Promise<ToolOutput> {
    if (!a.references?.length) return [{ type: "text", text: "Pas de références : appelle d'abord mesurer_references avec les vues que l'humain a fournies." }];
    const dir = join(this.m.factory.data, "atelier", a.id, "comparaison");
    rmSync(dir, { recursive: true, force: true });
    const res = await compareGlb(this.m.root, glb, a.references.map((r) => ({ vue: r.vue, image: join(this.m.root, r.image) })), dir, a.longueur);
    if (typeof res === "string") return [{ type: "text", text: `Comparaison impossible : ${res}` }];
    const ok = res.vues.filter((v) => typeof v.iou === "number");
    const moyenne = ok.length ? ok.reduce((s, v) => s + v.iou!, 0) / ok.length : 0;
    a.comparaison = { cible, vues: ok.map((v) => ({ vue: v.vue, iou: v.iou! })), moyenne, at: Date.now() };
    await this.saveAtelier(a);
    const r2 = (n: number) => n.toFixed(2);
    const lines = [`Comparaison de ${cible} aux références — recouvrement moyen ${r2(moyenne)} (objectif ≥ 0.85 par vue ; < 0.7 : forme à revoir).`];
    for (const v of res.vues) {
      if (v.erreur || typeof v.iou !== "number") { lines.push(`- ${v.vue} : ${v.erreur ?? "pas de résultat"}`); continue; }
      lines.push(`- ${v.vue} : IoU ${r2(v.iou)}${v.miroir ? " (meilleur en miroir : la référence est vue de l'autre côté ou l'avant est inversé)" : ""} ; ` +
        `taille modèle ${v.modele_m?.map(r2).join(" × ")} m, référence à la même échelle ${v.reference_m?.map(r2).join(" × ")} m ` +
        `(rapport largeur/hauteur ${r2(v.aspect_modele ?? 0)} contre ${r2(v.aspect_reference ?? 0)})`);
      // Les plus gros écarts de profil, positions dans le repère du modèle.
      const top = [...(v.ecarts ?? [])].sort((p, q) => Math.abs(q.reference - q.modele) - Math.abs(p.reference - p.modele)).slice(0, 6);
      for (const e of top) lines.push(`    à ${e.le_long_de}=${e.a >= 0 ? "+" : ""}${r2(e.a)} : étendue en ${e.mesure} ${r2(e.modele)} m au lieu de ${r2(e.reference)} m (${e.modele > e.reference ? "trop" : "pas assez"})`);
    }
    lines.push("Les tailles de référence sont ramenées à l'échelle de ton modèle (même plus grande dimension) : corrige d'abord les proportions, puis les profils. Rouge : manque au modèle ; cyan : en trop.");
    const out: ToolOutput = [{ type: "text", text: lines.join("\n") }];
    if (res.image) out.push({ type: "image", data: readFileSync(res.image).toString("base64"), mimeType: "image/png" });
    return out;
  }

  /** Outil generer_piece : pièce lisse tirée des contours, construite, montrée et proposée comme version. */
  async generatePiece(cid: number, x: GenererArgs, cwd: string): Promise<ToolOutput> {
    this.requireAtelierWorker(cid, "Générer une pièce");
    const a = this.atelierOfConversation(cid);
    if (!a.contours || !existsSync(join(this.m.root, a.contours))) throw new Error("Pas de contours : appelle d'abord mesurer_references.");
    const c = JSON.parse(readFileSync(join(this.m.root, a.contours), "utf8")) as Contours;
    const piece = slugPiece(x.piece);
    if (!piece) throw new Error("piece : lettres, chiffres, _ ou - (ex. coque, propulseur).");
    const pair = (v: number[] | undefined, w: string): [number, number] => {
      if (!Array.isArray(v) || v.length !== 2 || v.some((n) => !Number.isFinite(n))) throw new Error(`zone.${w} : [min, max] en mètres`);
      return v[0]! <= v[1]! ? [v[0]!, v[1]!] : [v[1]!, v[0]!];
    };
    const zone = { x: pair(x.zone?.x, "x"), y: pair(x.zone?.y, "y"), z: pair(x.zone?.z, "z") };
    const hex = x.couleur && /^#[0-9a-f]{6}$/i.test(x.couleur) ? x.couleur : "#c8c4bc";
    const couleur = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
    const materiau = (x.materiau ?? piece).replace(/[^\w-]+/g, "_");
    let src: string;
    if (x.type === "loft") src = loftSculta(c, { nom: piece, materiau, couleur, zone, exposant: x.exposant, symetrique: x.symetrique, lissage: x.lissage, section: x.section });
    else if (x.type === "revolution") src = revolutionSculta(c, { nom: piece, materiau, couleur, zone, rayon: x.rayon, centre_z: x.centre_z, lissage: x.lissage });
    else if (x.type === "plaque") src = plaqueSculta(c, { nom: piece, materiau, couleur, zone, vue: x.vue, epaisseur: x.epaisseur ?? 0.2, centre: x.centre });
    else if (x.type === "bulle" && x.sur) {
      const sur = slugPiece(x.sur);
      const v = this.pieceVersion(a, sur);
      if (!v?.source) throw new Error(`sur : pas de pièce « ${x.sur} » avec un .sculta (pièces : ${[...new Set(a.versions.map(pieceOf))].join(", ")})`);
      const expr = exprPiece(readFileSync(join(this.m.root, v.source), "utf8"), sur);
      if (!expr) throw new Error(`sur : le .sculta de « ${sur} » n'a pas de ligne « ${sur} = … » (seules les pièces générées par ebaucher/generer_piece servent de support)`);
      src = bulleSurSculta(expr, { nom: piece, materiau, couleur, zone });
    } else if (x.type === "bulle") src = bulleSculta({ nom: piece, materiau, couleur, zone, sommet: x.sommet });
    else throw new Error("type : loft, revolution, plaque ou bulle");
    const b = await this.buildPiece(cid, a, piece, x.type, zone, src, cwd);
    const out: ToolOutput = [{ type: "text", text:
      `Pièce « ${piece} » : ${b.rel} → ${b.glbRel}.\n${b.log}\n${b.msg.replace("Attends son retour.", "")}\n` +
      `Place-la à [0,0,0] dans assembler (repère commun des références) ; une pièce d'un seul côté : une seconde fois en échelle [-1,1,1]. ` +
      `Matériau « ${materiau} » : garde-le en couleur unie distincte (n'applique ni texture ni projection: true sans demande explicite de l'humain).` }];
    if (b.png) out.push({ type: "image", data: readFileSync(b.png).toString("base64"), mimeType: "image/png" });
    return out;
  }

  /** Écrit le .sculta d'une pièce générée, la construit (sculta + gltfpack) et la propose comme version. */
  protected async buildPiece(cid: number, a: Atelier, piece: string, kind: string, zone: { x: number[]; y: number[]; z: number[] }, src: string, cwd: string) {
    const slug = slugPiece(a.titre.normalize("NFD").replace(/[\u0300-\u036f]/g, "")) || a.id.toLowerCase();
    const rel = `game/assets/sculta/${slug}/${piece}.sculta`;
    const r2 = (v: number[]) => v.map((n) => Math.round(n * 100) / 100).join("..");
    const head = `# Pièce « ${piece} » générée (${kind}) depuis les vues de référence.\n# zone x ${r2(zone.x)} y ${r2(zone.y)} z ${r2(zone.z)} — tu peux ajouter des détails en dessous.\n`;
    mkdirSync(join(cwd, dirname(rel)), { recursive: true });
    writeFileSync(join(cwd, rel), head + src);
    const name = `${slug}_${piece}`;
    const glbRel = `game/assets/models/${name}.glb`, rawRel = `.cache/assets/${name}.raw.glb`, pngRel = `.cache/assets/${name}.png`;
    mkdirSync(join(cwd, ".cache/assets"), { recursive: true });
    mkdirSync(join(cwd, "game/assets/models"), { recursive: true });
    const sculta = process.env.USINE_SCULTA ?? join(this.m.usine, "factory/node_modules/.bin/sculta");
    const gltfpack = [join(this.m.root, ".bin/gltfpack"), join(this.m.usine, ".bin/gltfpack")].find((p) => existsSync(p)) ?? "gltfpack";
    const q = (v: string) => `'${v.replace(/'/g, "'\\''")}'`;
    const r = await run(`${q(sculta)} eval --scene --out ${q(rawRel)} --render ${q(pngRel)} --view quad --size 768 ${q(rel)} && ${q(gltfpack)} -i ${q(rawRel)} -o ${q(glbRel)} -noq -kn >/dev/null`, { cwd, timeoutMs: 180_000 });
    if (r.code !== 0) throw new Error(`Construction de « ${piece} » impossible (zone mal posée ?) :\n${tail(r.out, 15)}`);
    const msg = this.isAtelierWorker(cid)
      ? `Pièce « ${piece} » générée et vérifiée (${glbRel}, source ${rel}). Appelle rapport pour soumettre à la relecture.`
      : await this.proposeVersion(cid, { fichier: glbRel, piece, source: rel, apercu: pngRel, note: `${kind} généré depuis les références (zone x ${r2(zone.x)}, y ${r2(zone.y)}, z ${r2(zone.z)})`, pieces_separees: true, continuer: true }, cwd);
    return { rel, glbRel, msg, log: tail(r.out, 6), png: existsSync(join(cwd, pngRel)) ? join(cwd, pngRel) : null };
  }

  /** Outil ebaucher : toutes les pièces lisses tirées des silhouettes, construites, assemblées, peintes et comparées. */
  async ebaucher(cid: number, x: EbaucherArgs, cwd: string): Promise<ToolOutput> {
    this.requireAtelierWorker(cid, "Ébaucher le modèle");
    const a = this.atelierOfConversation(cid);
    if (!a.contours || !existsSync(join(this.m.root, a.contours))) throw new Error("Pas de contours : appelle d'abord mesurer_references (dessus, côté et face).");
    const c = JSON.parse(readFileSync(join(this.m.root, a.contours), "utf8")) as Contours;
    const e = ebauche(c);
    const faites: string[] = [], erreurs: string[] = [];
    for (const p of e.pieces) {
      try { await this.buildPiece(cid, a, p.piece, p.type, p.zone, p.source, cwd); faites.push(p.piece); }
      catch (err) { erreurs.push(err instanceof Error ? err.message : String(err)); }
    }
    if (!faites.length) throw new Error(`Aucune pièce construite :\n${erreurs.join("\n")}`);
    const gen = new Set(faites);
    const gardees = x.remplacer ? [] : (a.assemblage?.placements ?? []).filter((p) => !gen.has(p.piece))
      .map((p) => ({ piece: p.piece, position: [...p.position], rotation: [...p.rotation], echelle: [...p.echelle] }));
    const placements: PlacementArgs[] = [...gardees];
    for (const p of e.pieces) {
      if (!gen.has(p.piece)) continue;
      placements.push({ piece: p.piece, position: [0, 0, 0], rotation: [0, 0, 0], echelle: [1, 1, 1] });
      if (p.miroir) placements.push({ piece: p.piece, position: [0, 0, 0], rotation: [0, 0, 0], echelle: [-1, 1, 1] });
    }
    const materiaux: MateriauArgs[] = e.pieces.filter((p) => gen.has(p.piece)).map((p) => ({
      piece: p.piece,
      materiau: p.materiau,
      couleur: "#" + p.couleur.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join(""),
    }));
    const versions = e.pieces.filter((p) => gen.has(p.piece)).map((p) => ({ piece: p.piece, version: [...a.versions].reverse().find((v) => pieceOf(v) === p.piece)!.n }));
    const asm = await this.assembleAtelier(cid, { placements, materiaux, versions }, cwd);
    const lignes = [
      `Ébauche : ${faites.length} pièce(s) générée(s) depuis les silhouettes, assemblées (miroir pour les pièces d'un côté), chacune dans sa couleur unie distincte (aucune texture ni projection appliquée).`,
      ...e.rapport.map((l) => `- ${l}`),
      ...(erreurs.length ? ["Échecs :", ...erreurs.map((l) => `- ${l}`)] : []),
      `Sources : game/assets/sculta/<asset>/<pièce>.sculta. À faire ensuite : ce que le code ne devine pas — verrière (generer_piece type « bulle » posée sur la coque), train d'atterrissage, détails ; ` +
      `refais une pièce mal découpée avec generer_piece (même nom : nouvelle version) ; une pièce fausse se retire de l'assemblage.`,
    ];
    return [{ type: "text", text: lignes.join("\n") }, ...asm];
  }

  /** Outil comparer_reference : un .glb de l'agent, sinon l'assemblage, sinon la dernière version proposée. */
  async compareReference(cid: number, x: CompareArgs, cwd: string): Promise<ToolOutput> {
    this.requireAtelierWorker(cid, "Comparer aux références");
    const a = this.atelierOfConversation(cid);
    let glb: string, cible: string;
    if (x.fichier) {
      glb = resolve(cwd, x.fichier);
      if (!glb.startsWith(cwd + "/") || !existsSync(glb) || !/\.glb$/i.test(glb)) throw new Error(`.glb introuvable dans ton dossier : ${x.fichier}`);
      cible = x.fichier;
    } else if (a.assemblage) {
      const baseGlb = await this.ensureBaseAssemblageGlb(a);
      if (!baseGlb) throw new Error("Rien à comparer : assemblage vide.");
      glb = baseGlb;
      cible = `l'assemblage r${a.assemblage.rev}`;
    } else {
      const v = [...a.versions].reverse().find((y) => /\.glb$/i.test(y.fichier));
      if (!v) throw new Error("Rien à comparer : donne fichier (un .glb) ou propose une version.");
      glb = join(this.m.root, v.fichier);
      cible = `la version ${v.n}`;
    }
    return this.compareOutput(a, glb, cible);
  }

  /** Outil assembler de l'ouvrier : applique, reconstruit, rend en headless (three.js) et lui montre le résultat. */
  async assembleAtelier(cid: number, x: AssembleArgs, cwd: string): Promise<ToolOutput> {
    this.requireAtelierWorker(cid, "Modifier l'assemblage");
    const worker = this.atelierTaskOfConversation(cid);
    const a = worker ? worker.a : this.atelierOfConversation(cid);
    const hasTexProps = (m: MateriauArgs) =>
      m.texture !== undefined || m.projection !== undefined || m.taille !== undefined || m.decalage !== undefined || m.angle !== undefined;
    if (worker?.task.type === "assemblage") {
      if (x.animations !== undefined || x.effets !== undefined) {
        throw new Error("Domaine Assemblage : les animations et effets relèvent d'un ticket type=animation.");
      }
      if (x.materiaux?.some(hasTexProps)) {
        throw new Error("Domaine Assemblage : n'applique ni texture ni projection (couleurs unies uniquement ; les textures relèvent d'un ticket type=texture).");
      }
    } else if (worker?.task.type === "texture") {
      if (x.placements !== undefined || x.versions !== undefined || x.animations !== undefined || x.points !== undefined || x.effets !== undefined) {
        throw new Error("Domaine Textures : modifie uniquement « materiaux » (jamais placements, versions, animations, effets ou points).");
      }
    } else if (worker?.task.type === "animation") {
      if (x.placements !== undefined || x.versions !== undefined || x.materiaux !== undefined) {
        throw new Error("Domaine Animations : modifie uniquement « animations », « points » et « effets » (jamais placements, versions ou materiaux).");
      }
    }
    if (!a.versions.length) throw new Error("Aucune pièce : propose d'abord une version (proposer_version, paramètre piece).");
    const changed = !!(x.placements || x.materiaux?.length || x.versions?.length || x.animations !== undefined || x.points !== undefined || x.effets !== undefined);
    if (changed) {
      this.applyAssemblage(a, x, cwd);
      a.assemblage!.parHumain = false;
      await this.rebuildAssemblage(a);
      await this.saveAtelier(a);
      this.event(null, "atelier", "info", `atelier ${a.id} : assemblage r${a.assemblage!.rev} (agent)`);
    } else if (!a.assemblage) {
      this.assemblageOf(a).placements = [...new Set(a.versions.map(pieceOf))].map((piece) => ({ id: `${piece}-1`, piece, position: [0, 0, 0], rotation: [0, 0, 0], echelle: [1, 1, 1] }));
      await this.rebuildAssemblage(a);
      await this.saveAtelier(a);
    }
    const showTextured = worker?.task.type === "texture";
    const err = await this.renderAssemblage(a, showTextured ? "textured" : "base");
    await this.saveAtelier(a);
    const previewRel = showTextured ? a.assemblage!.apercu : (a.assemblage!.apercuBase ?? a.assemblage!.apercu);
    const out: ToolOutput = [{ type: "text", text: `Assemblage r${a.assemblage!.rev} (montré à l'humain dans l'interface).\n${this.describeAssemblage(a, { includeMaterials: showTextured })}` }];
    if (err || !previewRel || !existsSync(join(this.m.root, previewRel))) out.push({ type: "text", text: `Pas de rendu : ${err ?? "absent"}` });
    else out.push({ type: "text", text: "Rendu three.js (face, côté droit, dessus, 3/4 avant) : vérifie que chaque pièce est à sa place, touche ce qu'elle doit toucher et ne traverse rien." }, { type: "image", data: readFileSync(join(this.m.root, previewRel)).toString("base64"), mimeType: "image/png" });
    // Le code compare chaque assemblage aux références dès qu'il y en a (seulement si la forme a pu changer).
    if (a.references?.length && a.assemblage!.placements.length && (x.placements || x.versions?.length || !a.comparaison)) {
      const cmpGlb = await this.ensureBaseAssemblageGlb(a);
      if (cmpGlb) out.push(...(await this.compareOutput(a, cmpGlb, `l'assemblage r${a.assemblage!.rev}`)));
    }
    return out;
  }

  /** L'humain modifie l'assemblage dans l'interface (état complet : placements, versions, matériaux, animations, points). */
  async setAssemblage(
    id: string,
    b: {
      placements: PlacementArgs[];
      versions: Record<string, number>;
      materiaux: Record<string, Omit<MateriauArgs, "piece" | "materiau">>;
      animations?: AnimationClip[];
      points?: PointAttache[];
      effets?: EffetAnime[];
    },
  ) {
    const a = this.getAtelier(id);
    if (a.statut !== "en_cours") throw new Error(`Atelier ${id} : ${a.statut}`);
    if (!a.versions.length) throw new Error("Aucune pièce à assembler.");
    const as = this.assemblageOf(a);
    as.versions = {};
    this.applyAssemblage(a, {
      placements: b.placements,
      versions: Object.entries(b.versions ?? {}).map(([piece, version]) => ({ piece, version })),
      materiauxComplets: Object.entries(b.materiaux ?? {}).map(([k, r]) => {
        const i = k.indexOf("/");
        if (i <= 0) throw new Error(`clé de matériau invalide : ${k} (attendu piece/materiau)`);
        return { ...r, piece: k.slice(0, i), materiau: k.slice(i + 1) };
      }),
      ...(b.animations !== undefined ? { animations: b.animations } : {}),
      ...(b.points !== undefined ? { points: b.points } : {}),
      ...(b.effets !== undefined ? { effets: b.effets } : {}),
    }, null);
    as.parHumain = true;
    await this.rebuildAssemblage(a);
    await this.saveAtelier(a);
    return a;
  }

  /** Rendu three.js headless à la demande de l'humain. */
  async apercuAtelier(id: string) {
    const a = this.getAtelier(id);
    const err = await this.renderAssemblage(a, "textured");
    await this.renderAssemblage(a, "base").catch(() => null);
    if (err) throw new Error(err);
    await this.saveAtelier(a);
    return a;
  }

  protected addAtelierGlbVersion(a: Atelier, piece: string, glb: Buffer, note: string): AtelierVersion {
    const n = a.versions.length + 1;
    const dir = join(this.m.factory.data, "atelier", a.id, `v${n}`);
    mkdirSync(dir, { recursive: true });
    const dest = join(dir, `${piece}.glb`);
    writeFileSync(dest, glb);
    const before = new Set(a.versions.map(pieceOf));
    const v: AtelierVersion = {
      n,
      ...(piece !== PRINCIPAL ? { piece } : {}),
      fichier: relative(this.m.root, dest),
      source: null,
      apercu: null,
      note,
      at: Date.now(),
    };
    a.versions.push(v);
    if (!a.assemblage && before.size && !before.has(piece)) {
      const as = this.assemblageOf(a);
      for (const x of before) as.placements.push({ id: `${x}-1`, piece: x, position: [0, 0, 0], rotation: [0, 0, 0], echelle: [1, 1, 1] });
    }
    if (a.assemblage?.versions) delete a.assemblage.versions[piece];
    return v;
  }

  protected renumberPlacements(a: Atelier) {
    const as = this.assemblageOf(a);
    const count = new Map<string, number>();
    as.placements = as.placements.map((p) => {
      const k = (count.get(p.piece) ?? 0) + 1;
      count.set(p.piece, k);
      return { ...p, id: `${p.piece}-${k}` };
    });
  }

  /**
   * Crée une forme simple (nouvelle sous-partie) ou l'ajoute / la soustrait (CSG) à une ou plusieurs sous-parties.
   */
  async atelierForme(
    id: string,
    req: {
      mode: "nouvelle" | "ajouter" | "supprimer";
      nom?: string;
      forme: FormeKind;
      params: FormeParams;
      position?: Vec3;
      rotation?: Vec3;
      echelle?: Vec3;
      couleur?: string;
      materiau?: string;
      cibles?: string[];
      piece?: string;
    },
  ) {
    const a = this.getAtelier(id);
    if (a.statut !== "en_cours") throw new Error(`Atelier ${id} : ${a.statut}`);
    const vec = (v: number[] | undefined, def: Vec3, what: string): Vec3 => {
      if (v === undefined) return def;
      if (!Array.isArray(v) || v.length !== 3 || v.some((c) => typeof c !== "number" || !Number.isFinite(c)))
        throw new Error(`${what} : trois nombres attendus [x, y, z]`);
      return [v[0]!, v[1]!, v[2]!];
    };
    const position = vec(req.position, [0, 0, 0], "position");
    const rotation = vec(req.rotation, [0, 0, 0], "rotation");
    const echelle = vec(req.echelle, [1, 1, 1], "échelle");
    if (echelle.some((c) => Math.abs(c) < 1e-4)) throw new Error("échelle : aucune composante nulle");

    const shapeGlb = await buildPrimitiveGlb({ forme: req.forme, params: req.params, couleur: req.couleur, materiau: req.materiau });

    if (req.mode === "nouvelle") {
      const baseSlug = (req.nom ?? req.forme).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32) || req.forme;
      const usedPieces = new Set(a.versions.map(pieceOf));
      let piece = baseSlug;
      for (let i = 2; usedPieces.has(piece); i++) piece = `${baseSlug}_${i}`;
      const hadAsm = !!a.assemblage;
      this.addAtelierGlbVersion(a, piece, shapeGlb, `Forme simple ajoutée par l'humain (${req.forme})`);
      const as = this.assemblageOf(a);
      if (!hadAsm && as.placements.length === 0) {
        for (const p of usedPieces) as.placements.push({ id: `${p}-1`, piece: p, position: [0, 0, 0], rotation: [0, 0, 0], echelle: [1, 1, 1] });
      }
      as.placements.push({ id: `${piece}-1`, piece, position, rotation, echelle });
      this.renumberPlacements(a);
      as.parHumain = true;
      await this.rebuildAssemblage(a);
      await this.saveAtelier(a);
      this.event(null, "atelier", "info", `atelier ${a.id} : nouvelle sous-partie « ${piece} » (${req.forme})`);
      return a;
    }

    if (req.mode !== "ajouter" && req.mode !== "supprimer") throw new Error(`Mode de forme inconnu : ${String(req.mode)}`);
    const op = req.mode === "ajouter" ? "add" : "cut";
    const as = this.assemblageOf(a);
    const targets = new Map<string, Vec3[]>();
    if (req.cibles?.length) {
      for (const pid of req.cibles) {
        const pl = as.placements.find((x) => x.id === pid);
        if (!pl) throw new Error(`Sous-partie introuvable : ${pid}`);
        if (!targets.has(pl.piece)) targets.set(pl.piece, [pl.position, pl.rotation, pl.echelle]);
      }
    } else if (req.piece) {
      const pl = as.placements.find((x) => x.piece === req.piece);
      targets.set(req.piece, pl ? [pl.position, pl.rotation, pl.echelle] : [[0, 0, 0], [0, 0, 0], [1, 1, 1]]);
    }
    if (!targets.size) throw new Error("Choisis au moins une sous-partie cible.");

    const mShape = trs(position, quatXYZ(rotation), echelle);
    for (const [piece, [pos, rot, scl]] of targets) {
      const v = this.pieceVersion(a, piece);
      if (!v || !/\.glb$/i.test(v.fichier)) throw new Error(`La pièce « ${piece} » n'est pas un modèle .glb.`);
      const baseGlb = readFileSync(join(this.m.root, v.fichier));
      const mTarget = trs(pos, quatXYZ(rot), scl);
      const mLocal = mul(invMat4(mTarget), mShape);
      const localTool = bakeGlbTransform(shapeGlb, mLocal);
      const resGlb = await csgGlb(baseGlb, localTool, op);
      this.addAtelierGlbVersion(
        a,
        piece,
        resGlb,
        `${req.mode === "ajouter" ? "Ajout" : "Soustraction"} de forme (${req.forme}) par l'humain`,
      );
    }
    if (!as.placements.length) {
      for (const piece of targets.keys()) as.placements.push({ id: `${piece}-1`, piece, position: [0, 0, 0], rotation: [0, 0, 0], echelle: [1, 1, 1] });
      this.renumberPlacements(a);
    }
    as.parHumain = true;
    await this.rebuildAssemblage(a);
    await this.saveAtelier(a);
    this.event(null, "atelier", "info", `atelier ${a.id} : forme ${req.forme} (${req.mode}) appliquée sur ${[...targets.keys()].join(", ")}`);
    return a;
  }

  /** Fusionne (add) ou découpe (cut) une sous-partie cible avec une autre sous-partie de l'assemblage. */
  async atelierBooleen(id: string, req: { op: "add" | "cut"; cibleId: string; outilId: string; retirerOutil?: boolean }) {
    const a = this.getAtelier(id);
    if (a.statut !== "en_cours") throw new Error(`Atelier ${id} : ${a.statut}`);
    if (req.op !== "add" && req.op !== "cut") throw new Error(`Opération booléenne inconnue : ${String(req.op)}`);
    if (!req.cibleId || !req.outilId || req.cibleId === req.outilId)
      throw new Error("Sélectionne deux sous-parties distinctes (cible et outil).");
    const as = this.assemblageOf(a);
    const pA = as.placements.find((x) => x.id === req.cibleId);
    const pB = as.placements.find((x) => x.id === req.outilId);
    if (!pA || !pB) throw new Error("Sous-parties introuvables dans l'assemblage.");
    const vA = this.pieceVersion(a, pA.piece);
    const vB = this.pieceVersion(a, pB.piece);
    if (!vA || !/\.glb$/i.test(vA.fichier) || !vB || !/\.glb$/i.test(vB.fichier))
      throw new Error("Les deux sous-parties doivent être des modèles .glb.");
    const glbA = readFileSync(join(this.m.root, vA.fichier));
    const glbB = readFileSync(join(this.m.root, vB.fichier));
    const mA = trs(pA.position, quatXYZ(pA.rotation), pA.echelle);
    const mB = trs(pB.position, quatXYZ(pB.rotation), pB.echelle);
    const mRel = mul(invMat4(mA), mB);
    const bakedB = bakeGlbTransform(glbB, mRel);
    const resGlb = await csgGlb(glbA, bakedB, req.op);
    this.addAtelierGlbVersion(a, pA.piece, resGlb, `${req.op === "add" ? "Fusion" : "Découpe"} booléenne avec ${pB.id}`);
    if (req.retirerOutil !== false) {
      as.placements = as.placements.filter((x) => x.id !== pB.id);
      this.renumberPlacements(a);
    }
    as.parHumain = true;
    await this.rebuildAssemblage(a);
    await this.saveAtelier(a);
    this.event(null, "atelier", "info", `atelier ${a.id} : ${req.op === "add" ? "fusion" : "découpe"} ${pA.id} ← ${pB.id}`);
    return a;
  }

  /** Prévisualise la simplification de maillage (gltfpack) avant validation de l'atelier. */
  async previewSimplifyAtelier(
    id: string,
    req: { version: number | null; ratio: number; agressif?: boolean; textures?: boolean; maxTexturePx?: number },
  ) {
    const a = this.getAtelier(id);
    let srcRel: string | null = null;
    if (req.version === null && a.assemblage?.placements.length) {
      if (!a.assemblage.fichier || !existsSync(join(this.m.root, a.assemblage.fichier))) await this.rebuildAssemblage(a);
      srcRel = a.assemblage.fichier;
    } else {
      const v = req.version ? a.versions.find((x) => x.n === req.version) : a.versions.at(-1);
      srcRel = v?.fichier ?? null;
    }
    if (!srcRel || !/\.glb$/i.test(srcRel)) throw new Error("Aucun modèle .glb à simplifier.");
    const inAbs = join(this.m.root, srcRel);
    const outAbs = join(this.m.factory.data, "atelier", a.id, "assemblage", "simplifie-apercu.glb");
    const stats = await simplifyGlbFile(inAbs, outAbs, {
      ratio: req.ratio,
      agressif: req.agressif,
      textures: req.textures,
      maxTexturePx: req.maxTexturePx,
      projectRoot: this.m.root,
    });
    return { ...stats, fichier: relative(this.m.root, outAbs), source: srcRel };
  }

  /** Simplifie un .glb déjà dans le dépôt du jeu (prévisualisation ou application + commit). */
  async simplifyAsset(relPath: string, opts: { ratio: number; agressif?: boolean; textures?: boolean; maxTexturePx?: number; preview?: boolean }) {
    if (!relPath || relPath.includes("..") || relPath.startsWith("/")) throw new Error(`Chemin invalide : ${relPath}`);
    if (!/^(game|assets_utilisateur)\//.test(relPath) || !/\.glb$/i.test(relPath))
      throw new Error("Seuls les fichiers .glb sous game/ ou assets_utilisateur/ peuvent être simplifiés.");
    const inAbs = join(this.m.root, relPath);
    if (!existsSync(inAbs)) throw new Error(`Asset introuvable : ${relPath}`);
    if (opts.preview) {
      const outAbs = join(this.m.factory.data, "cache", "simplifier-apercu.glb");
      const stats = await simplifyGlbFile(inAbs, outAbs, {
        ratio: opts.ratio,
        agressif: opts.agressif,
        textures: opts.textures,
        maxTexturePx: opts.maxTexturePx,
        projectRoot: this.m.root,
      });
      return { ...stats, fichier: relative(this.m.root, outAbs) };
    }
    return this.mainLock.lock(async () => {
      const tmpAbs = `${inAbs}.tmp-simp.glb`;
      const stats = await simplifyGlbFile(inAbs, tmpAbs, {
        ratio: opts.ratio,
        agressif: opts.agressif,
        textures: opts.textures,
        maxTexturePx: opts.maxTexturePx,
        projectRoot: this.m.root,
      });
      renameSync(tmpAbs, inAbs);
      await this.git.commitPaths(
        [relPath],
        `assets : optimisation ${basename(relPath)} (${stats.before.triangles} → ${stats.after.triangles} triangles, ${Math.round(stats.before.bytes / 1024)} → ${Math.round(stats.after.bytes / 1024)} Ko${opts.textures ? ", WebP" : ""})`,
      );
      this.event(null, "assets", "ok", `${basename(relPath)} optimisé : ${stats.before.triangles} → ${stats.after.triangles} tris · ${Math.round(stats.before.bytes / 1024)} → ${Math.round(stats.after.bytes / 1024)} Ko`);
      this.emitChanged();
      return { ...stats, path: relPath };
    });
  }

  /**
   * L'humain valide une version (ou l'assemblage) : commitée dans assets_utilisateur/atelier/, puis un ticket l'intègre.
   * `n` null : l'assemblage s'il y en a un, sinon la dernière version.
   */
  async validerAtelier(
    id: string,
    n: number | null,
    note: string | null,
    simplifier?: { ratio: number; agressif?: boolean; textures?: boolean; maxTexturePx?: number } | null,
  ) {
    const a = this.getAtelier(id);
    if (a.statut !== "en_cours") throw new Error(`Atelier ${id} : ${a.statut}`);
    const slug = a.titre.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "asset";
    const destDir = join(this.m.root, "assets_utilisateur", "atelier", `${a.id}-${slug}`);
    const assemble = n === null && !!a.assemblage?.placements.length;
    if (assemble) return this.validerAssemblage(a, slug, destDir, note, simplifier);
    const v = n ? a.versions.find((x) => x.n === n) : a.versions.at(-1);
    if (!v) throw new Error("Aucune version à valider.");
    mkdirSync(destDir, { recursive: true });
    const copies: string[] = [];
    for (const f of [v.fichier, v.source, v.apercu]) {
      if (!f) continue;
      const dest = join(destDir, basename(f));
      copyFileSync(join(this.m.root, f), dest);
      copies.push(relative(this.m.root, dest));
    }
    let simpNote = "";
    const firstAbs = join(this.m.root, copies[0]!);
    if (simplifier && (simplifier.ratio < 1 || simplifier.textures) && /\.glb$/i.test(firstAbs)) {
      const tmp = `${firstAbs}.tmp-simp.glb`;
      const { before, after } = await simplifyGlbFile(firstAbs, tmp, {
        ratio: simplifier.ratio,
        agressif: simplifier.agressif,
        textures: simplifier.textures,
        maxTexturePx: simplifier.maxTexturePx,
        projectRoot: this.m.root,
      });
      renameSync(tmp, firstAbs);
      simpNote = ` Modèle optimisé (${Math.round(simplifier.ratio * 100)} %${simplifier.textures ? ", WebP" : ""} : ${before.triangles} → ${after.triangles} triangles, ${Math.round(before.bytes / 1024)} → ${Math.round(after.bytes / 1024)} Ko).`;
    }
    const bw = /\.glb$/i.test(firstAbs) ? this.checkGlbBudget(firstAbs) : null;
    if (bw) this.event(null, "atelier", "warn", `atelier ${a.id} validé avec ${bw}`);
    const lib = /\.glb$/i.test(firstAbs)
      ? addModelToLibrary(this.m.root, {
          titre: a.titre,
          kind: a.kind,
          atelierId: a.id,
          glbAbs: firstAbs,
          apercuAbs: v.apercu ? join(this.m.root, v.apercu) : null,
          pieces: [pieceOf(v)],
          note,
        })
      : null;
    await this.mainLock.lock(() => this.git.commitPaths([...copies, ...(lib?.paths ?? [])], `atelier ${a.id} : ${a.titre} (version ${v.n} validée)`));
    if (lib) {
      this.atelierLog(a, "bibliotheque", "ok", `ajouté à la bibliothèque locale : ${lib.entry.fichier}`);
    }
    const fichier = copies[0];
    const source = v.source ? copies[1] : null;
    const label = a.assemblage ? `la version ${v.n} (pièce « ${pieceOf(v)} »)` : `la version ${v.n}`;
    return this.closeAtelier(a, v.n, note, copies, {
      contexte: `L'humain a validé dans l'atelier ${a.id} ${label} de « ${a.titre} » (${a.kind}) : ${fichier}${source ? ` (source : ${source})` : ""}.${simpNote}`,
      fichier: fichier!, source, assemblageJson: null, simpNote, isAssemblage: false,
    });
  }

  /** Validation de l'assemblage : pièces retenues, textures, .glb fusionné, description et rendu three.js. */
  protected async validerAssemblage(
    a: Atelier,
    slug: string,
    destDir: string,
    note: string | null,
    simplifier?: { ratio: number; agressif?: boolean; textures?: boolean; maxTexturePx?: number } | null,
  ) {
    const as = a.assemblage!;
    await this.rebuildAssemblage(a);
    const renderErr = await this.renderAssemblage(a);
    mkdirSync(join(destDir, "pieces"), { recursive: true });
    mkdirSync(join(destDir, "textures"), { recursive: true });
    const copies: string[] = [];
    const copy = (from: string, to: string) => { copyFileSync(join(this.m.root, from), join(destDir, to)); copies.push(relative(this.m.root, join(destDir, to))); return to; };
    const glb = copy(as.fichier!, `${slug}.glb`);
    let simpNote = "";
    if (simplifier && (simplifier.ratio < 1 || simplifier.textures)) {
      const glbAbs = join(destDir, glb);
      const tmp = `${glbAbs}.tmp-simp.glb`;
      const { before, after } = await simplifyGlbFile(glbAbs, tmp, {
        ratio: simplifier.ratio,
        agressif: simplifier.agressif,
        textures: simplifier.textures,
        maxTexturePx: simplifier.maxTexturePx,
        projectRoot: this.m.root,
      });
      renameSync(tmp, glbAbs);
      simpNote = ` Modèle optimisé (${Math.round(simplifier.ratio * 100)} %${simplifier.textures ? ", WebP" : ""} : ${before.triangles} → ${after.triangles} triangles, ${Math.round(before.bytes / 1024)} → ${Math.round(after.bytes / 1024)} Ko).`;
    }
    const bwAsm = this.checkGlbBudget(join(destDir, glb));
    if (bwAsm) this.event(null, "atelier", "warn", `atelier ${a.id} validé avec ${bwAsm}`);
    if (!renderErr && as.apercu) copy(as.apercu, `${slug}.png`);
    const pieces: Record<string, { version: number; fichier: string; source: string | null }> = {};
    for (const piece of new Set(as.placements.map((p) => p.piece))) {
      const v = this.pieceVersion(a, piece)!;
      pieces[piece] = {
        version: v.n,
        fichier: copy(v.fichier, `pieces/${piece}${extname(v.fichier)}`),
        source: v.source ? copy(v.source, `pieces/${piece}${extname(v.source)}`) : null,
      };
    }
    const materiaux: Record<string, Reglage> = {};
    for (const [k, r] of Object.entries(as.materiaux)) {
      if (!as.placements.some((p) => k.startsWith(`${p.piece}/`))) continue;
      materiaux[k] = r.texture ? { ...r, texture: copy(r.texture, `textures/${basename(r.texture)}`) } : { ...r };
    }
    const desc = {
      titre: a.titre, atelier: a.id, fichier: glb,
      repere: "glTF : Y en haut, avant en +Z, mètres ; rotations en degrés, ordre XYZ",
      pieces, placements: as.placements, materiaux,
      animations: as.animations ?? [],
      points: as.points ?? [],
      ...(as.effets?.length ? { effets: as.effets } : {}),
    };
    writeFileSync(join(destDir, "assemblage.json"), JSON.stringify(desc, null, 2) + "\n");
    copies.push(relative(this.m.root, join(destDir, "assemblage.json")));
    const lib = addModelToLibrary(this.m.root, {
      titre: a.titre,
      kind: a.kind,
      atelierId: a.id,
      glbAbs: join(destDir, glb),
      apercuAbs: !renderErr && as.apercu ? join(destDir, `${slug}.png`) : null,
      assemblageJsonAbs: join(destDir, "assemblage.json"),
      piecesDirAbs: join(destDir, "pieces"),
      texturesDirAbs: join(destDir, "textures"),
      pieces: Object.keys(pieces),
      animations: (as.animations ?? []).map((an) => ({ nom: an.nom, mode: an.mode, duree: an.duree })),
      points: (as.points ?? []).map((pt) => ({ id: pt.id, ...(pt.role ? { role: pt.role } : {}) })),
      note,
    });
    await this.mainLock.lock(() => this.git.commitPaths([...copies, ...lib.paths], `atelier ${a.id} : ${a.titre} (assemblage r${as.rev} validé)`));
    this.atelierLog(a, "bibliotheque", "ok", `assemblage ajouté à la bibliothèque locale : ${lib.entry.fichier}`);
    const rel = (f: string) => relative(this.m.root, join(destDir, f));
    const animSummary = as.animations?.length
      ? ` Animations intégrées au .glb (clips glTF) : ${as.animations.map((an) => `${an.nom} (${an.mode}, ${an.duree}s${an.description ? ` : ${an.description}` : ""})`).join(" ; ")}.`
      : "";
    const ptSummary = as.points?.length
      ? ` Points d'attache nommés (nœuds dans le .glb) : ${as.points.map((pt) => `${pt.id}${pt.parent ? ` (sous ${pt.parent})` : ""}${pt.role ? ` [${pt.role}]` : ""}`).join(", ")}.`
      : "";
    return this.closeAtelier(a, null, note, copies, {
      contexte:
        `L'humain a validé dans l'atelier ${a.id} l'ASSEMBLAGE de « ${a.titre} » : ${rel(glb)} (toutes les pièces fusionnées, ` +
        `matières, textures et nœuds nommés inclus).${simpNote}${animSummary}${ptSummary} Pièces séparées dans ${rel("pieces/")} (${Object.keys(pieces).join(", ")}), placements, animations et ` +
        `points d'attache dans ${rel("assemblage.json")}.`,
      fichier: rel(glb), source: null, assemblageJson: rel("assemblage.json"), simpNote, isAssemblage: true,
    });
  }

  protected async lastAssistantText(cid: number, afterUserText?: string): Promise<string | null> {
    try {
      const c = await this.harness.conversation(cid as ConversationId, ctx).catch(() => null);
      if (!c) return null;
      const view = await readView(c, cid, this.agents.get(cid));
      const slice = afterUserText
        ? (() => {
            const idx = view.messages.findLastIndex((m) => m.role === "user" && m.text.includes(afterUserText.slice(0, 180)));
            return idx < 0 ? [] : view.messages.slice(idx + 1);
          })()
        : view.messages;
      const last = [...slice].reverse().find((m) => m.role === "assistant" && m.text.trim());
      return last?.text.trim() || null;
    } catch {
      return null;
    }
  }

  protected buildAtelierIntegrationBrief(
    a: Atelier,
    info: {
      fichier: string;
      source: string | null;
      assemblageJson: string | null;
      copies: string[];
      note: string | null;
      simpNote?: string;
      isAssemblage: boolean;
    },
  ): AtelierDebrief {
    const u = this.usineOf(a);
    const cycle = u.cycle ?? 1;
    const as = info.isAssemblage ? a.assemblage : undefined;
    const animations: AtelierDebriefAnimation[] = (as?.animations ?? []).map((an) => ({
      nom: an.nom,
      mode: an.mode,
      duree: an.duree,
      ...(an.lissage ? { lissage: an.lissage } : {}),
      cibles: (an.pistes ?? []).map((p) => p.cible),
      ...(an.description ? { declencheur: an.description } : {}),
    }));
    const points = (as?.points ?? []).map((pt) => ({
      id: pt.id,
      ...(pt.parent ? { parent: pt.parent } : {}),
      ...(pt.role ? { role: pt.role } : {}),
    }));
    const effets = (as?.effets ?? []).map((ef) => ({
      id: ef.id,
      forme: ef.forme,
      ...(ef.parent ? { parent: ef.parent } : {}),
      visibleAuRepos: Boolean(ef.visibleAuRepos),
    }));

    const modeHint = (mode: string) => {
      switch (mode) {
        case "boucle":
          return "THREE.LoopRepeat (jouer en boucle tant que l'état/action est actif)";
        case "une_fois":
        case "aller":
          return "THREE.LoopOnce + clampWhenFinished = true (jouer une fois au déclenchement)";
        case "ping_pong":
          return "THREE.LoopPingPong (aller-retour continu ou sur activation)";
        case "bascule":
          return "aller puis maintien / inverse au retour (bascule deux états)";
        case "parametre":
          return "pilotage continu par paramètre normalisé 0..1 (action.paused = true; action.time = param * clip.duration)";
        default:
          return mode;
      }
    };

    const lines: string[] = [
      `- **Asset** : ${a.id} « ${a.titre} » (kind: \`${a.kind}\`, cycle ${cycle})`,
      `- **Fichier .glb final** : \`${info.fichier}\`${info.source ? ` (source : \`${info.source}\`)` : ""}`,
      ...(info.assemblageJson ? [`- **Manifeste JSON** : \`${info.assemblageJson}\``] : []),
      ...(a.cible ? [`- **Cible existante à remplacer** : \`${a.cible}\``] : []),
      ...(a.usage ? [`- **Usage prévu dans le jeu** : ${a.usage}`] : []),
      `- **Demande d'origine** : ${a.description}`,
      ...(info.note ? [`- **Note de validation humaine** : ${info.note}`] : []),
      ...(info.simpNote ? [`- **Simplification** : ${info.simpNote.trim()}`] : []),
      ...(as?.boite ? [`- **Emprise (m)** : min [${as.boite.min.map((v) => v.toFixed(2)).join(", ")}] · max [${as.boite.max.map((v) => v.toFixed(2)).join(", ")}]`] : []),
    ];

    if (animations.length) {
      lines.push("", `#### Clips d'animation intégrés dans le .glb (\`gltf.animations\`, ${animations.length}) :`);
      for (const an of animations) {
        lines.push(
          `- **\`${an.nom}\`** · mode \`${an.mode}\` (${modeHint(an.mode)}) · durée ${an.duree}s${an.lissage ? ` · lissage \`${an.lissage}\`` : ""}` +
            ` · cibles : ${an.cibles.length ? an.cibles.map((c) => `\`${c}\``).join(", ") : "aucune"}` +
            `${an.declencheur ? ` — ${an.declencheur}` : ""}`,
        );
      }
    } else {
      lines.push("", `#### Clips d'animation : aucun clip dans le .glb.`);
    }

    if (effets.length) {
      lines.push("", `#### Effets animables intégrés (${effets.length}) :`);
      for (const ef of effets) {
        lines.push(`- \`${ef.id}\` (${ef.forme}${ef.parent ? `, parent \`${ef.parent}\`` : ""}) — ${ef.visibleAuRepos ? "visible au repos" : "caché au repos (révélé par le clip)"}`);
      }
    }

    if (points.length) {
      lines.push("", `#### Points d'attache / sockets dans la scène glTF (${points.length}) :`);
      for (const pt of points) {
        lines.push(`- \`${pt.id}\`${pt.parent ? ` (sous \`${pt.parent}\`)` : ""}${pt.role ? ` — rôle : ${pt.role}` : ""}`);
      }
    }

    return {
      at: Date.now(),
      cycle,
      ticketId: a.ticketId ?? null,
      fichier: info.fichier,
      ...(info.assemblageJson ? { assemblageJson: info.assemblageJson } : {}),
      animations,
      points,
      effets,
      technicalBrief: lines.join("\n"),
      pilotSummary: null,
      sentToMainPilotAt: null,
    };
  }

  /**
   * Fait rédiger le débrief d'intégration par le Pilote d'atelier puis le transmet au Pilote de la factory principale
   * afin qu'il mappe les animations au jeu (ou crée un ticket question `test_humain`) et planifie l'intégration.
   */
  async debriefAtelierToMainPilot(atelierId: string, ticketId: string): Promise<AtelierDebrief | null> {
    const a = this.ateliers.get(atelierId);
    const debrief = a?.debrief;
    if (!a || !debrief) return null;

    if (a.pilotConversationId && !this.closing) {
      const conv = await this.harness.conversation(a.pilotConversationId as ConversationId, ctx).catch(() => null);
      if (conv && (!a.worktree || !existsSync(a.worktree))) {
        await conv.configure({ cwd: this.m.root }, ctx).catch(() => {});
      }
      const prompt =
        `L'humain vient de valider l'asset « ${a.titre} » (${a.id}, cycle ${debrief.cycle}) ; le ticket d'intégration ${ticketId} a été ouvert.\n\n` +
        `Rédige directement (sans appeler d'outil et sans modifier aucun fichier) un **débrief d'intégration** clair et concis destiné au **Pilote de la factory principale** :\n` +
        `1. Résumé de l'asset validé et de sa structure finale.\n` +
        `2. Pour **chaque animation** (et effet animé) : explique ce qu'elle fait visuellement, son mode (${debrief.animations.map((x) => `${x.nom}=${x.mode}`).join(", ") || "aucune"}), comment la piloter (clip glTF / paramètre 0..1 / boucle / déclencheur), et signale toute ambiguïté sur le moment où le jeu doit la déclencher.\n` +
        `3. Pour chaque **point d'attache / socket** : à quoi il sert dans le jeu.\n\n` +
        `Données techniques validées :\n${debrief.technicalBrief}`;
      const outcome = await this.ask(
        a.pilotConversationId,
        prompt,
        `atelier-debrief-src:${a.id}:${ticketId}:c${debrief.cycle}`,
        90_000,
      ).catch(() => "error");
      if (outcome === "done") {
        const summary = await this.lastAssistantText(a.pilotConversationId, "Rédige directement (sans appeler d'outil");
        if (summary) {
          debrief.pilotSummary = summary;
          this.tickets.appendJournal(ticketId, "atelier", `Débrief du Pilote d'atelier (${a.id}, cycle ${debrief.cycle}) :\n${summary}`);
          this.atelierLog(a, "debrief", "info", `débrief rédigé par le Pilote d'atelier (${ticketId})`);
        }
      }
    }

    const animNames = debrief.animations.map((x) => x.nom).join(", ");
    const ptNames = debrief.points.map((x) => x.id).join(", ");
    const mainMsg = [
      `Débrief d'intégration — Asset validé en atelier ${a.id} « ${a.titre} » (cycle ${debrief.cycle}, ticket ${ticketId}).`,
      "",
      ...(debrief.pilotSummary ? ["### Débrief du Pilote d'atelier", debrief.pilotSummary, ""] : []),
      "### Fiche technique validée (source de vérité)",
      debrief.technicalBrief,
      "",
      "### Consignes pour toi (Pilote de la factory principale)",
      ...this.assetIntegration.instructions(ticketId, animNames, ptNames),
    ].join("\n");

    await this.tellPilot(`atelier-debrief:${a.id}:${ticketId}:c${debrief.cycle}`, mainMsg);
    if (this.producing) {
      debrief.sentToMainPilotAt = Date.now();
      this.atelierLog(a, "debrief", "ok", `débrief transmis au Pilote principal (${ticketId})`);
      this.event(ticketId, "atelier", "ok", `débrief d'intégration de ${a.id} transmis au Pilote principal`);
    } else {
      this.atelierLog(a, "debrief", "info", `débrief prêt sur ${ticketId} (en attente de la phase production)`);
    }
    await this.saveAtelier(a);
    return debrief;
  }

  /** Ferme l'atelier validé : ticket d'intégration, fin de la copie de travail et débrief au Pilote principal. */
  protected async closeAtelier(
    a: Atelier,
    n: number | null,
    note: string | null,
    copies: string[],
    x: { contexte: string; fichier: string; source: string | null; assemblageJson: string | null; simpNote?: string; isAssemblage: boolean },
  ) {
    const { fichier, source } = x;
    const debrief = this.buildAtelierIntegrationBrief(a, {
      fichier,
      source,
      assemblageJson: x.assemblageJson,
      copies,
      note,
      simpNote: x.simpNote,
      isAssemblage: x.isAssemblage,
    });
    const cycleSuffix = debrief.cycle > 1 ? `, cycle ${debrief.cycle}` : "";
    const animLines = debrief.animations.length
      ? [
          `Brancher les ${debrief.animations.length} animation(s) glTF (${debrief.animations.map((an) => `${an.nom} [${an.mode}]`).join(", ")}) ${this.assetIntegration.animation}.`,
        ]
      : [];
    const pointLines = debrief.points.length
      ? [`Utiliser les points d'attache glTF (${debrief.points.map((pt) => pt.id).join(", ")}) si nécessaires dans la scène.`]
      : [];

    const t = this.tickets.create(
      {
        title: `${a.cible ? "Remplacer" : "Intégrer"} l'asset « ${a.titre} » (atelier ${a.id}${cycleSuffix})`,
        type: this.m.tickets.types.some((y) => y.id === "asset") ? "asset" : "integration",
        status: "brouillon",
        priority: 2,
        milestone: null,
        labels: ["atelier"],
        files: a.cible ? [a.cible, ...(this.sourceOf(a.cible) ? [this.sourceOf(a.cible)!] : [])] : [],
        body: renderBody({
          contexte:
            x.contexte +
            `\nDemande d'origine : ${a.description}` +
            (a.usage ? `\nUsage prévu : ${a.usage}` : "") +
            (note ? `\nNote de l'humain à la validation : ${note}` : "") +
            (debrief.animations.length || debrief.points.length ? `\n\n${debrief.technicalBrief}` : ""),
          contrats: a.cible ? `Le fichier ${a.cible} garde son chemin et son nom : tout ce qui l'utilise continue de marcher.` : `À préciser par le pilote : chemin final dans ${this.assetIntegration.destination} et code qui l'utilise.`,
          comportement: [
            ...(a.cible
              ? [
                  `Remplace ${a.cible} par ${fichier}${source && this.sourceOf(a.cible) ? ` ; mets aussi la source ${source} à la place de ${this.sourceOf(a.cible)} et ${this.assetIntegration.compile}` : ""}.`,
                ]
              : [
                  `Copie ${fichier} dans le bon dossier de ${this.assetIntegration.destination}${source ? ` (et sa source ${source} à côté des autres sources)` : ""}.`,
                  a.usage ? `Branche-le dans le projet : ${a.usage}.` : "Branche-le là où la conception le prévoit.",
                ]),
            ...animLines,
            ...pointLines,
            "Vérifie l'aspect et les animations dans le projet (capture d'un scénario où l'asset est visible).",
          ],
          contraintes: ["Ne modifie pas l'asset validé : c'est la version choisie par l'humain."],
          criteres: [
            this.assetIntegration.check,
            "l'asset validé apparaît dans le projet (capture)",
            ...(debrief.animations.length ? ["les animations glTF sont branchées et jouées selon le projet"] : []),
          ],
          tests: ["capture d'un scénario où l'asset est visible"],
          pieces_jointes: copies,
        }),
      },
      "usine",
    );
    debrief.ticketId = t.id;
    const u = this.usineOf(a);
    u.cycles ??= [];
    const curCycle = u.cycles.find((c) => c.n === debrief.cycle);
    const now = Date.now();
    if (curCycle) {
      curCycle.validatedAt = now;
      curCycle.ticketId = t.id;
    } else if (debrief.cycle === 1 && !u.cycles.length) {
      u.cycles.push({
        n: 1,
        intent: a.description || u.conception?.resume || "Cycle initial",
        startedAt: a.createdAt,
        approvedAt: u.conception?.approvedAt ?? null,
        validatedAt: now,
        ticketId: t.id,
      });
    }
    a.statut = "valide";
    a.ticketId = t.id;
    a.debrief = debrief;
    await this.saveAtelier(a);
    await this.git.removeWorktree(a.id, true).catch(() => {});
    this.event(t.id, "atelier", "ok", `atelier ${a.id} validé (${n ? `version ${n}` : "assemblage"}) : ticket ${t.id}`);
    void this.debriefAtelierToMainPilot(a.id, t.id).catch((e) =>
      this.event(t.id, "atelier", "warn", `débrief atelier ${a.id} en échec : ${e instanceof Error ? e.message : String(e)}`),
    );
    return a;
  }

  async abandonnerAtelier(id: string) {
    const a = this.getAtelier(id);
    if (a.statut === "valide") throw new Error("Atelier déjà validé.");
    for (const e of this.atelierChefEntries(a)) {
      await (await this.conversation(e.cid)).abort(ctx).catch(() => {});
    }
    a.statut = "abandonne";
    await this.saveAtelier(a);
    await this.git.removeWorktree(a.id, true).catch(() => {});
    this.event(null, "atelier", "warn", `atelier ${a.id} abandonné`);
    return a;
  }

}
