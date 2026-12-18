import { localReview } from "./local-review.ts";
import { reviewAsset, type ReviewOptions, type ReviewPolicy } from "./review.ts";
import { TYPES } from "meta-factory/http";
import express, { type Request, type Response, type RequestHandler, type Express } from "express";
import { extname } from "node:path";
import type { AssetFactory } from "./runtime.ts";
import { assetAt, assetHistory, listAssets } from "./assets.ts";
import { ATELIER_TASK_TYPES, type AtelierTaskType } from "./atelier.ts";
import {
addTextureToLibrary, deleteTextureFromLibrary, importThreeExample, listModelLibrary,
listTextureLibrary, listThreeExamples, readThreeExample, TEXTURE_CATEGORIES,
} from "./library.ts";

export function mountAssetRoutes(app: Express, F: () => AssetFactory,
  wrap: (fn: (req: Request, res: Response) => unknown) => RequestHandler,
  body: (req: Request) => Record<string, unknown>,
  HttpError: new (status: number, message: string) => Error,
  policy: (factory: AssetFactory) => ReviewPolicy = f => f.m.budgets.assets) {
  app.post("/api/assets/review/local", wrap(req => {
    const f = F();
    return localReview(f.m, body(req) as unknown as ReviewOptions, policy(f));
  }));
  app.post("/api/assets/review", wrap(req => {
    const f = F();
    return reviewAsset(f.m.root, body(req) as unknown as ReviewOptions, policy(f));
  }));
  // --------------------------------------------------------------- assets du jeu (lecture)
  app.get("/api/assets", wrap(() => ({ assets: listAssets(F().m, F().m.tickets.prefix), ateliers: F().listAteliers() })));
  app.get(
    "/api/assets/history",
    wrap((req) => ({ history: assetHistory(F().m, String(req.query.path ?? ""), F().m.tickets.prefix) })),
  );
  app.get(
    "/api/assets/file",
    wrap((req, res) => {
      const path = String(req.query.path ?? "");
      const data = assetAt(F().m, path, String(req.query.rev ?? ""));
      const type = TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
      res.type(type).send(data);
    }),
  );

  app.post(
    "/api/assets/simplifier",
    wrap(async (req) => {
      const b = body(req);
      const path = typeof b.path === "string" ? b.path.trim() : "";
      const ratio = Number(b.ratio);
      if (!path) throw new HttpError(400, "path manquant");
      if (!Number.isFinite(ratio) || ratio < 0.05 || ratio > 1) throw new HttpError(400, "ratio entre 0.05 et 1 attendu");
      const maxTexturePx = Number.isFinite(Number(b.maxTexturePx)) ? Math.max(0, Math.min(4096, Math.round(Number(b.maxTexturePx)))) : undefined;
      return F().simplifyAsset(path, {
        ratio,
        agressif: !!b.agressif,
        textures: b.textures !== undefined ? !!b.textures : undefined,
        maxTexturePx,
        preview: !!b.preview,
      });
    }),
  );

  // --------------------------------------------------------------- atelier d'assets
  app.get("/api/ateliers", wrap(() => ({ ateliers: F().listAteliers() })));
  app.get("/api/ateliers/:id", wrap((req) => F().atelierView(String(req.params.id))));
  app.post(
    "/api/ateliers",
    wrap(async (req, res) => {
      const b = body(req);
      const str = (v: unknown) => (typeof v === "string" ? v : "");
      const a = await F().createAtelier({
        titre: str(b.titre), description: str(b.description), kind: str(b.kind) || "modele",
        cible: str(b.cible) || null, usage: str(b.usage),
        images: Array.isArray(b.images) ? b.images.filter((x): x is string => typeof x === "string") : [],
      });
      res.status(201);
      return a;
    }),
  );
  app.post(
    "/api/ateliers/:id/message",
    wrap(async (req) => {
      const b = body(req);
      const images = Array.isArray(b.images) ? b.images.filter((x): x is string => typeof x === "string") : [];
      const text = typeof b.text === "string" ? b.text.trim() : "";
      if (!text && !images.length) throw new HttpError(400, "Message vide");
      const cible = b.cible === "piece" || b.cible === "assemblage" ? b.cible : undefined;
      const chef = b.chef === "pilote" || b.chef === "modele" || b.chef === "texture" || b.chef === "animation" ? b.chef : undefined;
      const piece = typeof b.piece === "string" && b.piece.trim() ? b.piece.trim() : undefined;
      const captureContexts = Array.isArray(b.captureContexts)
        ? b.captureContexts
            .filter((c): c is { image: string; vue: string } => !!c && typeof c === "object" && typeof (c as { image?: unknown }).image === "string" && typeof (c as { vue?: unknown }).vue === "string")
            .map((c) => ({ image: c.image, vue: c.vue }))
        : undefined;
      await F().messageAtelier(String(req.params.id), text, images, cible || chef || piece || captureContexts?.length ? { cible, chef, piece, captureContexts } : undefined);
      return F().atelierView(String(req.params.id));
    }),
  );
  app.post(
    "/api/ateliers/:id/reset",
    wrap(async (req) => {
      const b = body(req);
      const chef = b.chef === "pilote" || b.chef === "modele" || b.chef === "texture" || b.chef === "animation" ? b.chef : undefined;
      return F().resetAtelierChef(String(req.params.id), chef);
    }),
  );
  app.post(
    "/api/ateliers/:id/valider",
    wrap(async (req) => {
      const b = body(req);
      const simpObj = b.simplifier && typeof b.simplifier === "object" ? (b.simplifier as Record<string, unknown>) : null;
      const simplifier = simpObj && Number.isFinite(Number(simpObj.ratio))
        ? {
            ratio: Number(simpObj.ratio),
            agressif: !!simpObj.agressif,
            textures: simpObj.textures !== undefined ? !!simpObj.textures : undefined,
            maxTexturePx: Number.isFinite(Number(simpObj.maxTexturePx)) ? Math.max(0, Math.min(4096, Math.round(Number(simpObj.maxTexturePx)))) : undefined,
          }
        : null;
      return F().validerAtelier(
        String(req.params.id),
        typeof b.version === "number" ? b.version : null,
        typeof b.note === "string" && b.note.trim() ? b.note.trim() : null,
        simplifier,
      );
    }),
  );
  app.post("/api/ateliers/:id/abandonner", wrap(async (req) => F().abandonnerAtelier(String(req.params.id))));
  app.put(
    "/api/ateliers/:id/assemblage",
    wrap(async (req) => {
      const b = body(req);
      if (!Array.isArray(b.placements)) throw new HttpError(400, "placements : liste attendue");
      const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
      if (b.versions !== undefined && !isObj(b.versions)) throw new HttpError(400, "versions : objet { piece: n } attendu");
      if (b.materiaux !== undefined && !isObj(b.materiaux)) throw new HttpError(400, "materiaux : objet { \"piece/materiau\": réglages } attendu");
      if (b.animations !== undefined && !Array.isArray(b.animations)) throw new HttpError(400, "animations : liste attendue");
      if (b.points !== undefined && !Array.isArray(b.points)) throw new HttpError(400, "points : liste attendue");
      if (b.effets !== undefined && !Array.isArray(b.effets)) throw new HttpError(400, "effets : liste attendue");
      try {
        await F().setAssemblage(String(req.params.id), {
          placements: b.placements as Parameters<AssetFactory["setAssemblage"]>[1]["placements"],
          versions: (b.versions ?? {}) as Record<string, number>,
          materiaux: (b.materiaux ?? {}) as Parameters<AssetFactory["setAssemblage"]>[1]["materiaux"],
          ...(b.animations !== undefined ? { animations: b.animations as Parameters<AssetFactory["setAssemblage"]>[1]["animations"] } : {}),
          ...(b.points !== undefined ? { points: b.points as Parameters<AssetFactory["setAssemblage"]>[1]["points"] } : {}),
          ...(b.effets !== undefined ? { effets: b.effets as Parameters<AssetFactory["setAssemblage"]>[1]["effets"] } : {}),
        });
        return F().atelierView(String(req.params.id));
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.post("/api/ateliers/:id/apercu", wrap(async (req) => { await F().apercuAtelier(String(req.params.id)); return F().atelierView(String(req.params.id)); }));
  app.post(
    "/api/ateliers/:id/forme",
    wrap(async (req) => {
      const b = body(req);
      const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
      await F().atelierForme(String(req.params.id), {
        mode: str(b.mode) as "nouvelle" | "ajouter" | "supprimer",
        nom: str(b.nom) || undefined,
        forme: str(b.forme) as "box" | "cyl" | "sphere" | "cone" | "torus" | "pipe",
        params: (b.params && typeof b.params === "object" ? b.params : {}) as Record<string, number>,
        position: b.position as [number, number, number] | undefined,
        rotation: b.rotation as [number, number, number] | undefined,
        echelle: b.echelle as [number, number, number] | undefined,
        couleur: str(b.couleur) || undefined,
        materiau: str(b.materiau) || undefined,
        cibles: Array.isArray(b.cibles) ? b.cibles.filter((x): x is string => typeof x === "string") : undefined,
        piece: str(b.piece) || undefined,
      });
      return F().atelierView(String(req.params.id));
    }),
  );
  app.post(
    "/api/ateliers/:id/booleen",
    wrap(async (req) => {
      const b = body(req);
      const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
      await F().atelierBooleen(String(req.params.id), {
        op: str(b.op) as "add" | "cut",
        cibleId: str(b.cibleId),
        outilId: str(b.outilId),
        retirerOutil: b.retirerOutil !== false,
      });
      return F().atelierView(String(req.params.id));
    }),
  );
  app.post(
    "/api/ateliers/:id/simplifier",
    wrap(async (req) => {
      const b = body(req);
      const ratio = Number(b.ratio);
      if (!Number.isFinite(ratio) || ratio < 0.05 || ratio > 1) throw new HttpError(400, "ratio entre 0.05 et 1 attendu");
      const maxTexturePx = Number.isFinite(Number(b.maxTexturePx)) ? Math.max(0, Math.min(4096, Math.round(Number(b.maxTexturePx)))) : undefined;
      return F().previewSimplifyAtelier(String(req.params.id), {
        version: typeof b.version === "number" ? b.version : null,
        ratio,
        agressif: !!b.agressif,
        textures: b.textures !== undefined ? !!b.textures : undefined,
        maxTexturePx,
      });
    }),
  );
  app.post(
    "/api/ateliers/:id/snapshots",
    wrap(async (req, res) => {
      const b = body(req);
      const label = typeof b.label === "string" ? b.label.trim() : undefined;
      try {
        await F().createAtelierSnapshot(String(req.params.id), { label, source: "manuel", force: true });
        res.status(201);
        return F().atelierView(String(req.params.id));
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.post(
    "/api/ateliers/:id/snapshots/:snapId/restaurer",
    wrap(async (req) => {
      try {
        return await F().restoreAtelierSnapshot(String(req.params.id), String(req.params.snapId));
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.delete(
    "/api/ateliers/:id/snapshots/:snapId",
    wrap(async (req) => {
      try {
        return await F().deleteAtelierSnapshot(String(req.params.id), String(req.params.snapId));
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.patch(
    "/api/ateliers/:id/usine",
    wrap(async (req) => {
      const b = body(req);
      try {
        return await F().setAtelierUsine(String(req.params.id), {
          ...(typeof b.paused === "boolean" ? { paused: b.paused } : {}),
          ...(typeof b.autoSnapshot === "boolean" ? { autoSnapshot: b.autoSnapshot } : {}),
          ...(typeof b.autoReview === "boolean" ? { autoReview: b.autoReview } : {}),
        });
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.post(
    "/api/ateliers/:id/taches",
    wrap(async (req, res) => {
      const b = body(req);
      const str = (v: unknown) => (typeof v === "string" ? v : "");
      const taskType = typeof b.type === "string" && (ATELIER_TASK_TYPES as readonly string[]).includes(b.type) ? (b.type as AtelierTaskType) : undefined;
      const thinking = b.thinking === "low" || b.thinking === "medium" || b.thinking === "high" ? b.thinking : undefined;
      try {
        await F().createAtelierTask(String(req.params.id), {
          titre: str(b.titre),
          ...(taskType ? { type: taskType } : {}),
          piece: str(b.piece),
          description: str(b.description),
          ...(typeof b.dimensions === "string" ? { dimensions: b.dimensions } : {}),
          ...(typeof b.couleur === "string" ? { couleur: b.couleur } : {}),
          criteres: Array.isArray(b.criteres) ? b.criteres.filter((x): x is string => typeof x === "string") : [],
          dependances: Array.isArray(b.dependances) ? b.dependances.filter((x): x is string => typeof x === "string") : [],
          priorite: typeof b.priorite === "number" ? b.priorite : undefined,
          ...(thinking ? { reflexion: thinking } : {}),
          statut: b.statut === "brouillon" ? "brouillon" : "pret",
          images: Array.isArray(b.images) ? b.images.filter((x): x is string => typeof x === "string") : [],
          ...(b.milestone === null ? { milestone: null } : (typeof b.milestone === "string" && b.milestone.trim() ? { milestone: b.milestone.trim() } : {})),
        }, "humain");
        res.status(201);
        return F().atelierView(String(req.params.id));
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.patch(
    "/api/ateliers/:id/taches/:taskId",
    wrap(async (req) => {
      const b = body(req);
      const taskType = typeof b.type === "string" && (ATELIER_TASK_TYPES as readonly string[]).includes(b.type) ? (b.type as AtelierTaskType) : undefined;
      const thinking = b.thinking === null ? null : (b.thinking === "low" || b.thinking === "medium" || b.thinking === "high" ? b.thinking : undefined);
      try {
        return await F().updateAtelierTask(String(req.params.id), String(req.params.taskId), {
          ...(typeof b.titre === "string" ? { titre: b.titre } : {}),
          ...(taskType ? { type: taskType } : {}),
          ...(typeof b.piece === "string" ? { piece: b.piece } : {}),
          ...(typeof b.description === "string" ? { description: b.description } : {}),
          ...(typeof b.dimensions === "string" ? { dimensions: b.dimensions } : {}),
          ...(typeof b.couleur === "string" ? { couleur: b.couleur } : {}),
          ...(Array.isArray(b.criteres) ? { criteres: b.criteres.filter((x): x is string => typeof x === "string") } : {}),
          ...(Array.isArray(b.dependances) ? { dependances: b.dependances.filter((x): x is string => typeof x === "string") } : {}),
          ...(typeof b.priorite === "number" ? { priorite: b.priorite } : {}),
          ...(thinking !== undefined ? { thinking } : {}),
          ...(typeof b.status === "string" ? { status: b.status as Parameters<AssetFactory["updateAtelierTask"]>[2]["status"] } : {}),
          ...(b.action === "relancer" || b.action === "arreter" ? { action: b.action } : {}),
          ...(typeof b.note === "string" ? { note: b.note } : {}),
          ...(b.milestone === null ? { milestone: null } : (typeof b.milestone === "string" ? { milestone: b.milestone } : {})),
        }, "humain");
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.post(
    "/api/ateliers/:id/taches/:taskId/comment",
    wrap(async (req) => {
      const b = body(req);
      const images = Array.isArray(b.images) ? b.images.filter((x): x is string => typeof x === "string") : [];
      const text = typeof b.text === "string" ? b.text.trim() : "";
      if (!text && !images.length) throw new HttpError(400, "Texte vide");
      try {
        return await F().commentAtelierTask(String(req.params.id), String(req.params.taskId), text, "humain", images);
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.post(
    "/api/ateliers/:id/taches/:taskId/action",
    wrap(async (req) => {
      const b = body(req);
      const images = Array.isArray(b.images) ? b.images.filter((x): x is string => typeof x === "string") : [];
      try {
        return await F().actionAtelierTask(
          String(req.params.id),
          String(req.params.taskId),
          String(b.action ?? ""),
          typeof b.note === "string" && b.note.trim() ? b.note.trim() : null,
          "humain",
          images,
        );
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.delete(
    "/api/ateliers/:id/taches/:taskId",
    wrap(async (req) => {
      try {
        return await F().deleteAtelierTask(String(req.params.id), String(req.params.taskId));
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.delete(
    "/api/ateliers/:id/pieces/:piece",
    wrap(async (req) => {
      try {
        return await F().deleteAtelierPiece(String(req.params.id), String(req.params.piece));
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.delete(
    "/api/ateliers/:id/animations/:animId",
    wrap(async (req) => {
      try {
        return await F().deleteAtelierAnimation(String(req.params.id), String(req.params.animId));
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.delete(
    "/api/ateliers/:id/effets/:effetId",
    wrap(async (req) => {
      try {
        return await F().deleteAtelierEffect(String(req.params.id), String(req.params.effetId));
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.put(
    "/api/ateliers/:id/conception",
    wrap(async (req) => {
      const b = body(req);
      try {
        const elems = Array.isArray(b.elements)
          ? b.elements
              .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
              .map((x) => ({
                piece: String(x.piece ?? ""),
                titre: String(x.titre ?? ""),
                description: String(x.description ?? ""),
                ...(typeof x.dimensions === "string" ? { dimensions: x.dimensions } : {}),
                ...(typeof x.couleur === "string" ? { couleur: x.couleur } : {}),
                ...(Array.isArray(x.criteres) ? { criteres: x.criteres.map(String) } : {}),
                ...(Array.isArray(x.dependances) ? { dependances: x.dependances.map(String) } : {}),
                ...(typeof x.priorite === "number" ? { priorite: x.priorite } : {}),
                ...(typeof x.jalon === "string" ? { jalon: x.jalon } : {}),
              }))
          : undefined;
        const jalons = Array.isArray(b.jalons)
          ? b.jalons
              .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
              .map((x) => ({
                ...(typeof x.id === "string" ? { id: x.id } : {}),
                title: String(x.title ?? ""),
                ...(typeof x.objectif === "string" ? { objectif: x.objectif } : {}),
                ...(Array.isArray(x.sortie) ? { sortie: x.sortie.map(String) } : {}),
              }))
          : undefined;
        return await F().updateAtelierConception(
          String(req.params.id),
          {
            ...(typeof b.resume === "string" ? { resume: b.resume } : {}),
            ...(typeof b.dimensions === "string" ? { dimensions: b.dimensions } : {}),
            ...(typeof b.style === "string" ? { style: b.style } : {}),
            ...(typeof b.couleurs === "string" ? { couleurs: b.couleurs } : {}),
            ...(typeof b.animations === "string" ? { animations: b.animations } : {}),
            ...(typeof b.points === "string" ? { points: b.points } : {}),
            ...(jalons !== undefined ? { jalons } : {}),
            ...(elems !== undefined ? { elements: elems } : {}),
          },
          "humain",
        );
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.post(
    "/api/ateliers/:id/conception/soumettre",
    wrap(async (req) => {
      const b = body(req);
      try {
        return await F().submitAtelierConception(
          String(req.params.id),
          typeof b.note === "string" && b.note.trim() ? b.note.trim() : null,
          "humain",
        );
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.post(
    "/api/ateliers/:id/conception/approuver",
    wrap(async (req) => {
      const b = body(req);
      try {
        return await F().approveAtelierConception(
          String(req.params.id),
          typeof b.note === "string" && b.note.trim() ? b.note.trim() : null,
        );
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.post(
    "/api/ateliers/:id/conception/rejeter",
    wrap(async (req) => {
      const b = body(req);
      const note = typeof b.note === "string" ? b.note.trim() : "";
      if (!note) throw new HttpError(400, "note obligatoire");
      try {
        return await F().rejectAtelierConception(String(req.params.id), note);
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.post(
    "/api/ateliers/:id/cycle",
    wrap(async (req) => {
      const b = body(req);
      const intent = typeof b.intent === "string" ? b.intent.trim() : "";
      if (!intent) throw new HttpError(400, "intent obligatoire");
      try {
        return await F().continueAtelierCycle(String(req.params.id), intent);
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.post(
    "/api/ateliers/:id/jalons",
    wrap(async (req) => {
      const b = body(req);
      const title = typeof b.title === "string" ? b.title.trim() : "";
      if (!title) throw new HttpError(400, "title obligatoire");
      const sortie = Array.isArray(b.sortie)
        ? b.sortie.map(String)
        : typeof b.sortie === "string"
          ? b.sortie.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
          : [];
      try {
        return await F().insertAtelierMilestone(String(req.params.id), {
          ...(typeof b.id === "string" && b.id.trim() ? { id: b.id.trim() } : {}),
          title,
          ...(typeof b.objectif === "string" && b.objectif.trim() ? { objectif: b.objectif.trim() } : {}),
          sortie,
          ...(b.afterId === null ? { afterId: null } : (typeof b.afterId === "string" ? { afterId: b.afterId } : {})),
        }, "humain");
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.post(
    "/api/ateliers/:id/jalons/:jid/fiche",
    wrap(async (req) => {
      try {
        return await F().generateAtelierMilestoneSheet(String(req.params.id), String(req.params.jid));
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.post(
    "/api/ateliers/:id/jalons/:jid/valider",
    wrap(async (req) => {
      const b = body(req);
      try {
        return await F().validateAtelierMilestone(
          String(req.params.id),
          String(req.params.jid),
          typeof b.note === "string" && b.note.trim() ? b.note.trim() : null,
        );
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.post(
    "/api/ateliers/:id/jalons/:jid/refuser",
    wrap(async (req) => {
      const b = body(req);
      const note = typeof b.note === "string" ? b.note.trim() : "";
      if (!note) throw new HttpError(400, "note obligatoire");
      try {
        return await F().rejectAtelierMilestone(String(req.params.id), String(req.params.jid), note);
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.get(
    "/api/ateliers/:id/personnel",
    wrap(async (req) => F().atelierStaffView(String(req.params.id))),
  );
  app.put(
    "/api/ateliers/:id/personnel",
    wrap(async (req) => {
      const b = body(req);
      try {
        return await F().updateAtelierStaff(String(req.params.id), b as Parameters<AssetFactory["updateAtelierStaff"]>[1]);
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );

  // --------------------------------------------------------------- bibliothèque locale (modèles acceptés + exemples Three.js + textures)
  const collectTextureExtras = (atelierId?: string) => {
    const extra: { fichier: string; nom?: string; source: "atelier" | "jeu"; createdAt?: number }[] = [];
    if (atelierId) {
      try {
        const av = F().atelierView(atelierId);
        for (const it of av.bibliotheque ?? []) {
          if (it.source === "atelier") extra.push({ fichier: it.chemin, source: "atelier" });
        }
        for (const reg of Object.values(av.assemblage?.materiaux ?? {})) {
          if (reg?.texture) extra.push({ fichier: reg.texture, source: "atelier" });
        }
      } catch { /* atelier inconnu : ignorer */ }
    }
    try {
      for (const a of listAssets(F().m, F().m.tickets.prefix)) {
        if (
          a.kind === "texture" &&
          a.assembly?.role !== "preview" &&
          (/(^|\/)textures\//i.test(a.path) || a.path.startsWith("game/"))
        ) {
          extra.push({ fichier: a.path, source: "jeu", createdAt: a.mtime });
        }
      }
    } catch { /* ignore */ }
    return extra;
  };

  app.get(
    "/api/bibliotheque",
    wrap((req) => {
      const q = typeof req.query.q === "string" ? req.query.q : undefined;
      const category = typeof req.query.category === "string" ? req.query.category : undefined;
      const root = F().m.root;
      return {
        models: listModelLibrary(root, q),
        examples: listThreeExamples(root, { query: q, category }),
        textures: listTextureLibrary(root, { query: q, extra: collectTextureExtras() }),
        textureCategories: TEXTURE_CATEGORIES,
      };
    }),
  );
  app.get(
    "/api/bibliotheque/textures",
    wrap((req) => {
      const q = typeof req.query.q === "string" ? req.query.q : undefined;
      const category = typeof req.query.category === "string" ? req.query.category : undefined;
      const source = typeof req.query.source === "string" ? req.query.source : undefined;
      const atelierId = typeof req.query.atelierId === "string" ? req.query.atelierId : undefined;
      return {
        categories: TEXTURE_CATEGORIES,
        textures: listTextureLibrary(F().m.root, {
          query: q,
          category,
          source,
          extra: collectTextureExtras(atelierId),
        }),
      };
    }),
  );
  app.post(
    "/api/bibliotheque/textures",
    express.raw({ type: ["image/png", "image/jpeg", "application/octet-stream"], limit: "20mb" }),
    wrap((req, res) => {
      const parseTags = (raw: unknown): string[] => {
        if (Array.isArray(raw)) return raw.map(String).filter(Boolean);
        if (typeof raw === "string") return raw.split(",").map((s) => s.trim()).filter(Boolean);
        return [];
      };
      const optNum = (v: unknown): number | undefined => {
        if (v === undefined || v === null || v === "") return undefined;
        const n = Number(v);
        return Number.isFinite(n) ? n : undefined;
      };
      try {
        if (Buffer.isBuffer(req.body)) {
          if (!req.body.length) throw new HttpError(400, "Fichier texture vide");
          const rawName = String(req.query.name ?? req.query.nom ?? "texture.png");
          const ct = String(req.headers["content-type"] ?? "").toLowerCase();
          const isJpg = ct.includes("jpeg") || /\.jpe?g$/i.test(rawName);
          const nom = String(req.query.nom ?? "").trim() || rawName.replace(/\.[^.]+$/, "");
          const { entry } = addTextureToLibrary(F().m.root, {
            nom,
            categorie: typeof req.query.categorie === "string" ? req.query.categorie : undefined,
            tags: parseTags(req.query.tags),
            metal: optNum(req.query.metal),
            rugosite: optNum(req.query.rugosite),
            buffer: req.body,
            ext: isJpg ? "jpg" : "png",
          });
          res.status(201);
          return { texture: entry };
        }
        const b = body(req);
        const sourcePath = typeof b.sourcePath === "string" ? b.sourcePath.trim() : "";
        if (!sourcePath) throw new HttpError(400, "sourcePath ou fichier PNG/JPG requis");
        const { entry } = addTextureToLibrary(F().m.root, {
          nom: typeof b.nom === "string" ? b.nom : "",
          categorie: typeof b.categorie === "string" ? b.categorie : undefined,
          tags: parseTags(b.tags),
          metal: optNum(b.metal),
          rugosite: optNum(b.rugosite),
          sourcePath,
        });
        res.status(201);
        return { texture: entry };
      } catch (e) {
        if (e instanceof HttpError) throw e;
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.delete(
    "/api/bibliotheque/textures/:id",
    wrap((req) => {
      try {
        deleteTextureFromLibrary(F().m.root, String(req.params.id));
        return { ok: true, id: String(req.params.id) };
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.get(
    "/api/bibliotheque/exemples/:id",
    wrap((req) => {
      try {
        return { example: readThreeExample(F().m.root, String(req.params.id)) };
      } catch (e) {
        throw new HttpError(404, e instanceof Error ? e.message : String(e));
      }
    }),
  );
  app.post(
    "/api/bibliotheque/exemples/importer",
    wrap(async (req) => {
      const rawId = body(req).id;
      const exId = typeof rawId === "string" ? rawId.trim() : "";
      if (!exId) throw new HttpError(400, "id requis");
      try {
        return { example: await importThreeExample(F().m.root, exId) };
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : String(e));
      }
    }),
  );

}
