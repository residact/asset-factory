import { type Contract, type Workshop } from "meta-factory";
import {
  ATELIER_FACTORY_STATUSES, atelierReadinessProblems, normalizeAtelierTaskStatus,
  type Atelier, type AtelierTask, type DelegateAtelierArgs,
} from "./atelier.ts";

function text(value: unknown) {
  if (typeof value !== "string") throw new Error("Texte attendu");
  return value;
}

export const delegate: Contract<DelegateAtelierArgs, string> = {
  name: "atelier.delegate/v1",
  input(value) {
    if (!value || typeof value !== "object") throw new Error("Demande invalide");
    const a = value as DelegateAtelierArgs;
    text(a.titre);
    text(a.description);
    for (const field of [a.kind, a.cible, a.usage, a.ticket_id]) if (field !== undefined) text(field);
    if (a.taches !== undefined) {
      if (!Array.isArray(a.taches)) throw new Error("Liste de tâches attendue");
      for (const task of a.taches) {
        text(task.titre);
        text(task.description);
        text(task.piece);
        for (const list of [task.criteres, task.dependances]) {
          if (list !== undefined && (!Array.isArray(list) || list.some(x => typeof x !== "string"))) throw new Error("Liste de textes attendue");
        }
        if (task.priorite !== undefined && ![1, 2, 3].includes(task.priorite)) throw new Error("Priorité invalide");
      }
    }
    return a;
  },
  output: text,
};

export const progress: Contract<null, string> = {
  name: "atelier.progress/v1",
  input(value) {
    if (value !== null) throw new Error("Aucun paramètre attendu");
    return null;
  },
  output: text,
};

export function assetWorkshop(a: Atelier, start: Workshop<AtelierTask>["start"],
  reject: Workshop<AtelierTask>["reject"]): Workshop<AtelierTask> {
  const tasks = a.usine?.tasks ?? [];
  return {
    id: a.id, tasks, start, reject, parallel: a.usine?.staff?.parallel ?? undefined,
    get paused() { return a.statut !== "en_cours" || !a.worktree || a.usine?.paused; },
    resource: t => t.type === "assemblage" || t.type === "animation" ? "__assemblage__" : t.piece,
    status(t) {
      if (ATELIER_FACTORY_STATUSES.includes(normalizeAtelierTaskStatus(t.status))) return "active";
      if (t.status === "termine") return "done";
      const ms = a.usine?.milestones ?? [];
      if (ms.length && t.milestone && ms.find(m => m.status === "en_cours")?.id !== t.milestone) return "waiting";
      return t.status === "pret" && t.type !== "test_humain" ? "ready" : "waiting";
    },
    validate: t => atelierReadinessProblems(t, tasks, { strict: false }),
  };
}
