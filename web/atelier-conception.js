// Vue Conception de l'atelier d'assets — alignée sur factory/web/conception.js
// (frise des cycles, fiche de cycle / bandeau d'approbation, chat + champ d'envoi sans coupure, document de conception & jalons à droite).
import { api, fileUrl, isMissingRoute, RESTART_HINT } from "./api.js";
import { h, clear, fill, md, toast, confirmBox, lightbox, fmtDateTime, projectPhaseBadge, gatePill, IN_DESIGN } from "./ui.js";
import {
  AT_CYCLE_ETAT, atCycleName, atelierCyclesOf, cycleEtatPill, cycleProgress,
  startedAtelierMilestoneIds, canInsertAtelierAfter, openInsertAtelierMilestoneModal,
} from "./atelier-tree.js";
import { icon } from "./icons.js";

const nf = new Intl.NumberFormat("fr-FR");

const SECTIONS = [
  { id: "resume", titre: "Résumé & objectif visuel", minChars: 12, rows: 4, placeholder: "Description générale de l'asset, rôle en jeu, proportion et allure attendue…" },
  { id: "dimensions", titre: "Dimensions cibles (m)", minChars: 3, rows: 2, placeholder: "ex. 12 × 10 × 3 m (longueur, envergure, hauteur)" },
  { id: "style", titre: "Style / silhouette", minChars: 5, rows: 2, placeholder: "ex. Low-poly facetté propre, arêtes franches, cockpit vitré" },
  { id: "couleurs", titre: "Couleurs unies par pièce", minChars: 8, rows: 3, placeholder: "ex. Coque bleu-gris #5c768d, ailes orange #f37b1d (couleurs unies distinctes, aucune texture sans demande explicite)" },
  { id: "animations", titre: "Animations prévues", minChars: 0, rows: 2, placeholder: "ex. pivot_360 sur propulseurs, train_atterrissage, poussee_plasma (facultatif)" },
  { id: "points", titre: "Points d'attache / sockets glTF", minChars: 0, rows: 2, placeholder: "ex. socket_reacteur_g, socket_reacteur_d, cockpit (facultatif)" },
];

function conceptionOf(a) {
  const u = a?.usine || {};
  const tasks = u.tasks || [];
  const uPhase = u.phase || (tasks.length || (a?.versions?.length ?? 0) ? "production" : "conception");
  return u.conception ?? {
    statut: uPhase === "production" ? "approuvee" : uPhase === "validation_conception" ? "soumise" : "brouillon",
    resume: a?.description || "",
    dimensions: "",
    style: "",
    couleurs: "Couleur unie distincte par pièce (aucune texture sans demande explicite)",
    animations: "",
    points: "",
    jalons: [],
    elements: [],
    updatedAt: a?.updatedAt || 0,
    approvedAt: null,
    noteValidation: null,
  };
}

function jalonsListOf(a, conc) {
  const u = a?.usine || {};
  const fromConc = conc?.jalons || [];
  const fromUsine = u.milestones || [];
  if (fromConc.length) {
    // Complète avec les éventuels jalons matérialisés absents de conc.jalons
    const seen = new Set(fromConc.map((j) => String(j.id).toUpperCase()));
    const merged = [...fromConc];
    for (const m of fromUsine) {
      if (!seen.has(String(m.id).toUpperCase())) {
        merged.push({ id: m.id, title: m.title, objectif: m.objectif, sortie: m.sortie, cycle: m.cycle });
      }
    }
    return merged;
  }
  return fromUsine.map((m) => ({ id: m.id, title: m.title, objectif: m.objectif, sortie: m.sortie, cycle: m.cycle }));
}

function computeMissingProblems(conc, jalons) {
  const probs = [];
  const resume = (conc.resume || "").trim();
  const dims = (conc.dimensions || "").trim();
  if (resume.length < 12) probs.push("Résumé & objectif visuel trop court (minimum 12 caractères).");
  if (dims.length < 3) probs.push("Dimensions cibles (m) non renseignées.");
  if (!(conc.elements || []).length) probs.push("Aucun élément découpé : ajoute ou fais découper au moins une pièce.");
  for (const j of jalons) {
    if (!j.sortie || !j.sortie.length) {
      probs.push(`Jalon ${j.id} (« ${j.title} ») : critères de sortie manquants.`);
    }
  }
  return probs;
}

export function mountAtelierConception(host, {
  getAtelier,
  chatBox,
  composerBox,
  getSelectedCycle,
  onSelectCycle,
  onAtelierUpdated,
  onOpenTask,
  onOpenElementModal,
  onOpenNewCycle,
  onGoTree,
  onGoTickets,
  onResetContext,
  renderDebriefCard,
}) {
  const sigs = {};
  let selected = "resume";
  let editingSec = null;
  let editText = "";
  let savingSec = false;

  const frise = h("nav.cy-frise");
  const head = h("div.toolbar.cc-toolbar");
  const sheetBox = h("div.cc-sheet");
  const banner = h("div.cc-banner");
  const convBox = h("div.cc-conv");
  const compSlot = h("div.cc-at-composer");
  const docBox = h("div.cc-doc-inner");

  const wrap = h("div.conception-wrap",
    frise,
    h("div.conception",
      h("div.cc-main", head, h("div.cc-scroll", sheetBox, banner, convBox, compSlot)),
      h("aside.cc-doc", docBox)));
  fill(host, wrap);

  function zone(name, data, fn, force = false) {
    const s = JSON.stringify(data);
    if (!force && sigs[name] === s) return;
    sigs[name] = s;
    fn();
  }

  function ensureConvMounted(showConv, showComposer) {
    convBox.hidden = !showConv;
    compSlot.hidden = !showComposer;
    if (showConv && chatBox && !convBox.contains(chatBox)) convBox.append(chatBox);
    if (showComposer && composerBox && !compSlot.contains(composerBox)) compSlot.append(composerBox);
  }

  function render() {
    const a = getAtelier();
    if (!a) return;
    const u = a.usine || {};
    const tasks = u.tasks || [];
    const uPhase = u.phase || (tasks.length || (a.versions?.length ?? 0) ? "production" : "conception");
    const conc = conceptionOf(a);
    const jalons = jalonsListOf(a, conc);
    const curCycle = Number.isFinite(u.cycle) ? u.cycle : 1;
    const list = atelierCyclesOf(a);
    const selN = getSelectedCycle(list);
    const cy = (selN === "tous" ? null : list.find((x) => x.n === selN)) ?? list.find((x) => x.courant) ?? list.at(-1);
    const isOpen = a.statut === "en_cours";
    const canNewCycle = a.statut === "valide" || (isOpen && uPhase === "production");
    const live = !!cy?.courant && a.statut !== "valide" && IN_DESIGN.includes(uPhase);

    ensureConvMounted(!!cy?.courant, !!cy?.courant && isOpen);

    zone("frise", [list, selN, uPhase, a.statut, canNewCycle], () => renderFrise(a, list, cy, selN, canNewCycle));
    zone("head", [a.id, a.statut, uPhase, curCycle, cy?.n, cy?.courant, live, canNewCycle], () => renderHead(a, uPhase, cy, live, canNewCycle));
    zone("sheet", [a.statut, uPhase, cy, live, u.milestones, jalons, conc.noteValidation, a.ticketId, a.versions?.length, a.debrief?.at, a.debrief?.sentToMainPilotAt], () =>
      fill(sheetBox, live ? null : cycleSheet(a, cy, uPhase, conc, jalons, canNewCycle)));
    banner.hidden = !live;
    zone("banner", [a.id, a.statut, uPhase, curCycle, conc.statut, conc.noteValidation, (conc.elements || []).length, u.milestones], () =>
      live ? renderBanner(a, uPhase, conc, curCycle) : clear(banner));
    zone("doc", [
      a.id, a.statut, uPhase, curCycle, conc, jalons, u.milestones,
      tasks.map((t) => [t.id, t.status, t.producedVersion, t.cycle, t.milestone, t.piece]),
      a.description, a.usage, a.images, selected, editingSec,
    ], () => renderDoc(a, uPhase, conc, jalons, curCycle, live));
  }

  /* ----- Frise des cycles ----- */

  function renderFrise(a, list, cy, selN, canNewCycle) {
    const items = [];
    list.forEach((x, i) => {
      if (i) items.push(h("span.cy-arrow", icon("chevron", 14)));
      items.push(h("button.cy-step" + (cy?.n === x.n ? ".active" : "") + (x.courant ? ".courant" : "") + ".cy-" + x.etat, {
        type: "button",
        title: `${x.intent || ""} — ${AT_CYCLE_ETAT[x.etat] || x.etat}`,
        onclick: () => onSelectCycle(x.n),
      },
        h("span.cy-num", String(x.n)),
        h("span.cy-step-body",
          h("span.cy-step-title", atCycleName(x)),
          h("span.cy-step-meta", cycleEtatPill(x.etat), cycleProgress(x.progress)))));
    });
    items.push(h("span.cy-arrow", icon("chevron", 14)));
    items.push(h("button.cy-step.add", {
      type: "button",
      disabled: !canNewCycle,
      onclick: () => onOpenNewCycle?.(),
      title: canNewCycle
        ? "Ouvrir un nouveau cycle de développement tout en conservant les pièces, textures et animations"
        : "Termine d'abord la conception en cours avant d'ouvrir le cycle suivant",
    }, h("span.cy-num", icon("plus", 13)),
      h("span.cy-step-body",
        h("span.cy-step-title", "Nouveau cycle"),
        h("span.cy-step-meta.muted.small", canNewCycle ? "conserve l'existant" : "en production seulement"))));
    fill(frise, h("div.cy-frise-track", items),
      selN === "tous" ? h("span.muted.small.cy-frise-hint", "Tous les cycles sont affichés ailleurs ; ici, le cycle courant.") : null);
  }

  /* ----- En-tête ----- */

  function renderHead(a, uPhase, cy, live, canNewCycle) {
    const curCycle = a.usine?.cycle ?? 1;
    fill(head,
      h("h2", "Conception"),
      projectPhaseBadge(uPhase),
      a.statut === "valide" ? h("span.badge.ok", "Validé") : null,
      cy ? h("span.badge.accent", icon("cycle", 12), `cycle ${cy.n}${cy.courant ? "" : " (passé)"}`) : null,
      h("span.muted", live
        ? curCycle > 1
          ? "Le Pilote d'assets prépare l'évolution de l'asset ; les pièces et animations existantes restent conservées."
          : "Le Pilote d'assets découpe les pièces, les jalons et prépare les fiches de production."
        : cy && !cy.courant
          ? "Cycle passé : consultation seule."
          : "Conception approuvée : consultation des jalons et de la fiche."),
      h("span.spacer"),
      a.statut === "en_cours" && onResetContext
        ? h("button.btn.ghost.small", {
            type: "button",
            title: "Vider la conversation du Pilote d'assets tout en conservant la conception",
            onclick: () => onResetContext(),
          }, icon("refresh", 13), "Vider")
        : null,
      canNewCycle
        ? h("button.btn.primary", {
            type: "button",
            onclick: () => onOpenNewCycle?.(),
            title: `Ouvrir le cycle ${curCycle + 1} tout en conservant les versions, textures et animations`,
          }, icon("plus", 14), `Nouveau cycle (${curCycle + 1})`)
        : null);
  }

  /* ----- Fiche de lecture d'un cycle (en production, validé ou passé) ----- */

  function cycleSheet(a, cy, uPhase, conc, jalons, canNewCycle) {
    if (!cy) return null;
    const u = a.usine || {};
    const allMs = u.milestones || [];
    const ms = allMs.filter((m) => (cy.milestones?.length ? cy.milestones.includes(m.id) : (m.cycle ?? 1) === cy.n));
    const started = startedAtelierMilestoneIds(a);
    const pct = cy.progress?.total ? Math.round((cy.progress.done / cy.progress.total) * 100) : 0;

    return [
      h("section.cy-sheet" + (cy.courant ? ".courant" : ""),
        h("div.cy-sheet-head",
          h("span.cy-num.big", String(cy.n)),
          h("div.cy-sheet-title",
            h("div.eyebrow", cy.n === 1 ? "Cycle 1 · création de l'asset" : `Cycle ${cy.n} · évolution de l'asset`),
            h("h3", cy.intent || atCycleName(cy))),
          h("span.spacer"),
          cycleEtatPill(cy.etat),
          cy.courant ? h("span.badge.accent", "cycle courant") : null),
        h("div.cy-sheet-facts",
          h("div", h("span.field-label", "Commencé"), h("span", cy.startedAt ? fmtDateTime(cy.startedAt) : fmtDateTime(a.createdAt))),
          h("div", h("span.field-label", "Conception approuvée"), h("span", cy.approvedAt ? fmtDateTime(cy.approvedAt) : (conc.approvedAt && cy.courant ? fmtDateTime(conc.approvedAt) : "pas encore"))),
          h("div", h("span.field-label", "Livrable"),
            (cy.ticketId || (cy.courant && a.ticketId))
              ? h("a.link.mono", { href: `#/ticket/${cy.ticketId || a.ticketId}` }, cy.ticketId || a.ticketId)
              : h("span", `${(a.versions || []).length} version(s)`)),
          h("div", h("span.field-label", "Avancement"), h("span", `${cy.progress?.done ?? 0} / ${cy.progress?.total ?? 0} tickets · ${pct} %`))),
        cycleProgress(cy.progress || { done: 0, total: 0 }, { wide: true }),
        h("div.section-head",
          h("h3", "Jalons du cycle ", h("span.muted", String(ms.length))),
          h("span.spacer"),
          a.statut !== "abandonne" ? h("button.btn.small", {
            type: "button",
            onclick: () => openInsertAtelierMilestoneModal(a, {
              onDone: (nextA) => onAtelierUpdated(nextA),
            }),
          }, icon("plus", 13), "Insérer un jalon") : null,
          h("button.btn.small.ghost", { type: "button", onclick: () => onGoTree?.(cy.n) }, icon("tree", 13), "Dans l'arbre"),
          h("button.btn.small.ghost", { type: "button", onclick: () => onGoTickets?.(cy.n, "") }, icon("kanban", 13), `Tickets (${cy.tasks?.length ?? 0})`)),
        ms.length
          ? h("div.milestones", ms.map((m) => {
              const total = m.total ?? (u.tasks || []).filter((t) => t.milestone === m.id && t.type !== "test_humain" && t.status !== "abandonne").length;
              const done = m.done ?? (u.tasks || []).filter((t) => t.milestone === m.id && t.type !== "test_humain" && t.status === "termine").length;
              const p = total ? Math.round((done / total) * 100) : 0;
              const jIdx = jalons.findIndex((x) => x.id === m.id);
              const canAfter = jIdx >= 0 && canInsertAtelierAfter(jalons, jIdx, started);
              return h("a.ms-row.ms-" + m.status, {
                href: `#/atelier/${encodeURIComponent(a.id)}?tab=tickets&milestone=${encodeURIComponent(m.id)}`,
                onclick: (e) => { e.preventDefault(); onGoTickets?.(cy.n, m.id); },
              },
                h("div.ms-head",
                  h("strong", m.id),
                  h("span.ms-title", { title: m.title }, m.title),
                  h("span.spacer"),
                  canAfter ? h("button.btn.ghost.small.cc-jalon-after", {
                    type: "button",
                    title: `Insérer un nouveau jalon juste après ${m.id}`,
                    onclick: (e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      openInsertAtelierMilestoneModal(a, { afterId: m.id, onDone: (nextA) => onAtelierUpdated(nextA) });
                    },
                  }, icon("plus", 12), "Après") : null,
                  h("span.mono.muted.small", `${done}/${total}`),
                  gatePill(m.status)),
                m.objectif ? h("div.small.muted", m.objectif) : null,
                h("div.ms-bar", h("div.ms-fill", { style: { width: p + "%" } })));
            }))
          : h("div.empty", IN_DESIGN.includes(cy.etat)
              ? "Le Pilote d'assets proposera les jalons de ce cycle."
              : "Aucun jalon matérialisé pour ce cycle — clique sur « Insérer un jalon » pour en créer.")),
      cy.courant && canNewCycle ? buildContinueCard(a) : null,
      cy.courant && renderDebriefCard ? renderDebriefCard() : null,
    ];
  }

  function buildContinueCard(a) {
    const next = (a.usine?.cycle ?? 1) + 1;
    const ta = h("textarea", {
      rows: "3",
      placeholder: "Que veux-tu pour le cycle suivant ? Nouvelles pièces, retouches de géométrie, nouvelles textures, nouvelles animations glTF…",
    });
    const btn = h("button.btn.primary", { type: "button", onclick: () => launch() }, icon("sparkles", 14), `Lancer le cycle ${next}`);
    async function launch() {
      const intent = ta.value.trim();
      if (!intent) { toast("Décris l'objectif du cycle suivant.", "error"); ta.focus(); return; }
      btn.disabled = true;
      try {
        const updated = await api.atelierNewCycle(a.id, intent);
        ta.value = "";
        toast(`Cycle ${next} ouvert — le Pilote d'assets prend la suite`, "ok");
        onAtelierUpdated(updated);
      } catch (e) {
        toast(isMissingRoute(e) ? `Nouveau cycle atelier ${RESTART_HINT}.` : e.message, "error");
        btn.disabled = false;
      }
    }
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) launch(); });
    return h("section.continue-card",
      h("div.continue-head", icon("sparkles", 18), h("h3", "Continuer l'asset"), h("span.spacer"), h("span.badge.accent", `cycle ${next}`)),
      h("p", "Ouvre un nouveau cycle de conception pour faire évoluer cet asset. Les versions 3D, textures, animations, snapshots et jalons déjà validés restent intacts et figés."),
      h("label.field", h("span.field-label", `Objectif du cycle ${next}`), ta),
      h("div.cc-actions", h("span.muted.small", "Ctrl+Entrée pour lancer"), h("span.spacer"), btn));
  }

  /* ----- Bandeau validation / conception en direct ----- */

  function cycleNote(a, curCycle) {
    if (curCycle < 2) return null;
    const cur = (a.usine?.cycles || []).find((x) => x.n === curCycle);
    const locked = (a.usine?.milestones || []).filter((m) => m.locked || m.status !== "a_venir").map((m) => m.id);
    return h("div.note.cc-cycle-note",
      h("strong", `Cycle ${curCycle} : évolution de l'asset. `),
      cur?.intent ? ["Ton intention : « ", cur.intent, " ». "] : null,
      locked.length ? `Jalons figés (déjà commencés ou validés) : ${locked.join(", ")}. ` : "",
      "Tout l'existant (pièces, assemblage, textures, animations) est conservé.");
  }

  async function askAgentDesign(a) {
    try {
      const updated = await api.atelierMessage(a.id,
        "Établis la conception complète de cet asset, son découpage en jalons (J1, J2…) et ses pièces pour notre usine d'assets : " +
        "appelle definir_conception_atelier (dimensions, style, couleurs unies distinctes sans texture, animations éventuelles, jalons[] et elements[] avec pièce, jalon, titre, description, dimensions, couleur, critères et dépendances), " +
        "puis soumettre_conception_atelier.",
        [], null, null, "pilote");
      toast("Demande de conception envoyée au Pilote d'assets", "ok");
      onAtelierUpdated(updated);
    } catch (e) { toast(e.message, "error"); }
  }

  async function approveConception(a, noteText = "") {
    if (!(await confirmBox("Approuver la conception",
      "Les jalons sont créés dans l'Arbre et les tickets du premier jalon partent aussitôt aux ouvriers 3D.", "Approuver", "primary"))) return false;
    const updated = await api.atelierConceptionApprove(a.id, noteText || undefined);
    toast("Conception approuvée : lancement du premier jalon", "ok");
    onAtelierUpdated(updated);
    return true;
  }

  function renderBanner(a, uPhase, conc, curCycle) {
    const elems = conc.elements || [];
    if (uPhase === "validation_conception") {
      const note = h("textarea", { rows: "2", placeholder: "Note (facultative pour approuver, obligatoire pour refuser) : ajustements à apporter sur le découpage, les jalons ou les cotes…" });
      const approveBtn = h("button.btn.primary", { type: "button", disabled: !elems.length, onclick: () => decide("approve") }, icon("check", 14), "Approuver la conception");
      const rejectBtn = h("button.btn.danger", { type: "button", onclick: () => decide("reject") }, "Refuser");
      async function decide(kind) {
        const text = note.value.trim();
        if (kind === "reject" && !text) { toast("Pour refuser, indique ce qu'il faut modifier dans la note.", "error"); note.focus(); return; }
        approveBtn.disabled = rejectBtn.disabled = true;
        try {
          if (kind === "approve") {
            const ok = await approveConception(a, text);
            if (!ok) approveBtn.disabled = rejectBtn.disabled = !elems.length;
          } else {
            const updated = await api.atelierConceptionReject(a.id, text);
            toast("Conception refusée : remarques envoyées au Pilote d'assets", "ok");
            onAtelierUpdated(updated);
          }
        } catch (e) {
          toast(e.message, "error");
          approveBtn.disabled = false;
          rejectBtn.disabled = false;
        }
      }
      fill(banner, cycleNote(a, curCycle), h("section.cc-approval",
        h("div.cc-approval-head", h("strong", "La conception est prête à être relue"),
          conc.updatedAt ? h("span.muted.small", `mise à jour le ${fmtDateTime(conc.updatedAt)}`) : null),
        h("p.muted", "Relis la fiche, les jalons et le découpage des pièces à droite, puis approuve-la pour lancer la production jalon par jalon, ou refuse-la avec une note."),
        note,
        h("div.cc-actions", approveBtn, rejectBtn,
          !elems.length ? h("span.muted.small", "Ajoute au moins un élément découpé avant d'approuver.") : null)));
      return;
    }

    const items = [cycleNote(a, curCycle)];
    if (conc.noteValidation) {
      items.push(h("div.cc-info", h("div.small", h("strong", "Note / retour précédent : "), conc.noteValidation)));
    }
    if (a.statut === "en_cours") {
      items.push(h("div.note.cc-readonly",
        "Conception en cours avec le Pilote d'assets : discute ci-dessous ou clique sur « Faire découper » puis approuve.",
        h("span.spacer"),
        h("div.cc-actions",
          h("button.btn.small", { type: "button", onclick: () => askAgentDesign(a) }, icon("sparkles", 13), "Faire découper par le pilote"),
          elems.length ? h("button.btn.small.primary", {
            type: "button",
            onclick: async () => { try { await approveConception(a); } catch (e) { toast(e.message, "error"); } },
          }, icon("check", 13), "Approuver & lancer") : null)));
    }
    fill(banner, ...items);
  }

  /* ----- Colonne droite : Document de conception, Ce qui manque, Jalons, Éléments, Références ----- */

  function renderDoc(a, uPhase, conc, jalons, curCycle, live) {
    const u = a.usine || {};
    const tasks = u.tasks || [];
    const lockedIds = new Set((u.milestones || []).filter((m) => m.locked || m.status !== "a_venir").map((m) => m.id));
    const started = startedAtelierMilestoneIds(a);
    const gates = new Map((u.milestones || []).map((m) => [m.id, m.status]));
    const elems = conc.elements || [];

    const taskByPiece = new Map();
    const taskInCurCycle = new Set();
    for (const t of tasks) {
      taskByPiece.set(t.piece, t);
      if ((t.cycle ?? 1) === curCycle) taskInCurCycle.add(t.piece);
    }
    const missingElemsCount = elems.filter((el) => {
      if (taskInCurCycle.has(el.piece)) return false;
      if (taskByPiece.has(el.piece) && (el.cycle ?? 1) < curCycle) return false;
      return true;
    }).length;

    const secStatus = SECTIONS.map((s) => {
      const text = String(conc[s.id] || "").trim();
      const chars = text.length;
      const done = s.minChars === 0 ? chars > 0 : chars >= s.minChars;
      const partial = !done && chars > 0;
      return { ...s, text, chars, done, partial };
    });
    const requiredSecs = secStatus.filter((s) => s.minChars > 0);
    const writtenCount = secStatus.filter((s) => s.done).length;
    const pctDoc = Math.round((secStatus.filter((s) => s.done || (s.minChars === 0 && s.chars > 0)).length / SECTIONS.length) * 100);
    const problems = computeMissingProblems(conc, jalons);

    const viewerEl = h("div.cc-viewer");
    renderViewer(a, viewerEl, secStatus, a.statut === "en_cours");

    fill(docBox,
      // 1. Document de conception (sections cliquables + viewer/éditeur markdown)
      h("section.cc-doc-block",
        h("div.section-head",
          h("h3", "Document de conception"),
          h("span.spacer"),
          h("span.muted.small", `${writtenCount} / ${SECTIONS.length} sections`)),
        h("div.ms-bar", h("div.ms-fill", { style: { width: pctDoc + "%" } })),
        h("ul.cc-sections", secStatus.map((s) => h("li",
          h("button.cc-section" + (selected === s.id ? ".active" : ""), {
            type: "button",
            onclick: () => {
              editingSec = null;
              selected = selected === s.id ? null : s.id;
              sigs.doc = "";
              render();
            },
          },
            h("span.cc-dot." + (s.done ? "done" : s.partial ? "partial" : "missing"), {
              title: s.done ? "écrite" : s.partial ? "incomplète" : "vide",
            }),
            h("span.cc-section-title", s.titre),
            h("span.muted.small.mono", s.chars ? `${nf.format(s.chars)} car.` : "—"))))),
        viewerEl),

      // 2. Ce qui manque (en conception / validation)
      live ? h("section.cc-doc-block",
        h("h3", "Ce qui manque"),
        problems.length
          ? h("ul.cc-problems", problems.map((p) => h("li", p)))
          : h("div.muted.small", `Rien (${requiredSecs.length}/${requiredSecs.length} obligatoires remplies) : prêt à approuver.`)) : null,

      // 3. Jalons (fidèle à jalonsBlock de conception.js)
      h("section.cc-doc-block",
        h("div.section-head",
          h("h3", "Jalons ", h("span.muted", String(jalons.length)),
            curCycle > 1 && lockedIds.size ? h("span.muted", ` · ${lockedIds.size} figé${lockedIds.size > 1 ? "s" : ""}`) : null),
          h("span.spacer"),
          a.statut !== "abandonne" ? h("button.btn.small", {
            type: "button",
            onclick: () => openInsertAtelierMilestoneModal(a, { onDone: (nextA) => onAtelierUpdated(nextA) }),
          }, icon("plus", 13), "Nouveau jalon") : null),
        curCycle > 1 && lockedIds.size
          ? h("div.muted.small", "Les jalons figés sont déjà commencés ou validés : on ajoute uniquement la suite.")
          : null,
        jalons.length ? h("div.cc-jalons", jalons.map((j, idx) => {
          const isLocked = lockedIds.has(j.id);
          const fresh = curCycle > 1 && !isLocked && IN_DESIGN.includes(uPhase);
          const canAfter = a.statut !== "abandonne" && canInsertAtelierAfter(jalons, idx, started);
          return h("div.cc-jalon" + (isLocked ? ".locked" : "") + (fresh ? ".fresh" : ""),
            h("div.ms-head",
              h("strong", j.id),
              h("span.ms-title", j.title),
              h("span.spacer"),
              isLocked ? h("span.badge.locked", icon("lock", 11), "figé") : fresh ? h("span.badge.accent", `cycle ${curCycle}`) : null,
              gates.has(j.id) ? gatePill(gates.get(j.id)) : null,
              canAfter ? h("button.btn.ghost.small.cc-jalon-after", {
                type: "button",
                title: `Insérer un nouveau jalon juste après ${j.id}`,
                onclick: () => openInsertAtelierMilestoneModal(a, { afterId: j.id, onDone: (nextA) => onAtelierUpdated(nextA) }),
              }, icon("plus", 12), "Après") : null),
            j.objectif ? h("div.small", j.objectif) : null,
            j.sortie?.length ? h("ul.cc-sortie", j.sortie.map((x) => h("li", x))) : h("div.small.warn-text", "Critères de sortie manquants"));
        })) : h("div.muted.small", "Pas encore de jalons explicites (clique sur « Nouveau jalon » ou un jalon J1 par défaut sera créé à l'approbation).")),

      // 4. Découpage des éléments
      h("section.cc-doc-block",
        h("div.section-head",
          h("h3", "Découpage des éléments ", h("span.muted", String(elems.length))),
          h("span.spacer"),
          a.statut === "en_cours" ? [
            h("button.btn.small", { type: "button", onclick: () => onOpenElementModal?.(null, -1) }, icon("plus", 13), "Ajouter"),
            uPhase === "production" && missingElemsCount > 0
              ? h("button.btn.small.primary", {
                  type: "button",
                  onclick: async () => {
                    try {
                      const updated = await api.atelierConceptionApprove(a.id);
                      toast(`${missingElemsCount} ticket(s) généré(s)`, "ok");
                      onAtelierUpdated(updated);
                    } catch (e) { toast(e.message, "error"); }
                  },
                }, icon("play", 13), `Générer (${missingElemsCount})`)
              : null,
          ] : null),
        elems.length ? h("div.cc-elem-list", elems.map((el, idx) => {
          const linked = taskByPiece.get(el.piece);
          const lockedTask = linked && ["en_cours", "verification", "revue"].includes(linked.status);
          return h("div.at-elem-card",
            h("div.at-elem-head",
              h("span.mono.muted.small", `#${idx + 1}`),
              h("span.badge.accent", el.piece),
              el.jalon ? h("span.badge", el.jalon) : null,
              h("strong", el.titre),
              el.dimensions ? h("span.badge", el.dimensions) : null,
              el.couleur ? h("span.at-elem-color", h("i", { style: { background: el.couleur } }), el.couleur) : null,
              h("span.badge", `P${el.priorite ?? 2}`),
              h("span.spacer"),
              linked
                ? h("button.btn.small.ghost", { type: "button", onclick: () => onOpenTask?.(linked.id) },
                    `${linked.id} · ${linked.status}`, linked.producedVersion ? ` (v${linked.producedVersion})` : "")
                : h("span.muted.small", "À générer"),
              a.statut === "en_cours" ? [
                h("button.icon-btn", { type: "button", title: "Modifier l'élément", onclick: () => onOpenElementModal?.(el, idx) }, icon("pen", 13)),
                !lockedTask ? h("button.icon-btn", {
                  type: "button",
                  title: "Retirer du découpage",
                  onclick: async () => {
                    try {
                      const updated = await api.atelierConceptionPut(a.id, { elements: elems.filter((_, j) => j !== idx) });
                      onAtelierUpdated(updated);
                    } catch (e) { toast(e.message, "error"); }
                  },
                }, icon("trash", 13)) : null,
              ] : null),
            el.description ? h("div.small.muted", el.description) : null,
            (el.dependances?.length || el.criteres?.length) ? h("div.at-elem-meta.small",
              el.dependances?.length ? h("span.badge", `Dépend de : ${el.dependances.join(", ")}`) : null,
              (el.criteres || []).map((c) => h("span.at-elem-crit", `• ${c}`))) : null);
        })) : h("div.muted.small", "Aucun élément découpé. Clique sur « Faire découper » ou « Ajouter ».")),

      // 5. Demande & images de référence
      h("section.cc-doc-block",
        h("h3", "Demande & références ", h("span.muted", String((a.images || []).length))),
        a.description ? h("div.small", a.description) : null,
        a.usage ? h("div.small.muted", "Usage : ", a.usage) : null,
        (a.images || []).length ? h("div.cc-files", a.images.map((p) =>
          h("div.cc-file",
            h("img.cc-file-thumb", { src: fileUrl(p), alt: p.split("/").pop(), loading: "lazy", onclick: () => lightbox(fileUrl(p)) }),
            h("a.mono.small", { href: fileUrl(p), target: "_blank", rel: "noopener noreferrer", title: p }, p.split("/").pop())))) : h("div.muted.small", "Aucune image de référence.")),
    );
  }

  function renderViewer(a, viewerEl, secStatus, canEdit) {
    const s = secStatus.find((x) => x.id === selected);
    if (!s) { clear(viewerEl); viewerEl.hidden = true; return; }
    viewerEl.hidden = false;
    const isEditing = canEdit && editingSec === s.id;
    const top = h("div.cc-viewer-head",
      h("strong", s.titre),
      h("span.mono.muted.small", s.chars ? `${nf.format(s.chars)} car.` : "vide"),
      h("span.spacer"),
      canEdit && !isEditing ? h("button.btn.ghost.small", {
        type: "button",
        onclick: () => {
          editingSec = s.id;
          editText = s.text;
          sigs.doc = "";
          render();
        },
      }, icon("pen", 12), "Modifier") : null,
      h("button.btn.ghost.small", {
        type: "button",
        onclick: () => { editingSec = null; selected = null; sigs.doc = ""; render(); },
      }, "Fermer"));

    if (isEditing) {
      const ta = h("textarea", {
        rows: String(s.rows),
        placeholder: s.placeholder,
        value: editText,
        oninput: (e) => { editText = e.target.value; },
      });
      const saveBtn = h("button.btn.primary.small", {
        type: "button",
        disabled: savingSec,
        onclick: async () => {
          savingSec = true;
          saveBtn.disabled = true;
          try {
            const updated = await api.atelierConceptionPut(a.id, { [s.id]: editText });
            editingSec = null;
            sigs.doc = "";
            toast(`${s.titre} enregistré`, "ok");
            onAtelierUpdated(updated);
          } catch (e) {
            toast(e.message, "error");
            saveBtn.disabled = false;
          } finally {
            savingSec = false;
          }
        },
      }, icon("save", 13), "Enregistrer");
      const cancelBtn = h("button.btn.ghost.small", {
        type: "button",
        onclick: () => { editingSec = null; sigs.doc = ""; render(); },
      }, "Annuler");
      fill(viewerEl, top, h("div.cc-viewer-edit", ta, h("div.cc-actions", saveBtn, cancelBtn)));
      return;
    }

    if (!s.chars) {
      fill(viewerEl, top, h("div.empty", "Section pas encore écrite."));
      return;
    }
    fill(viewerEl, top, md(s.text, "cc-section-md"));
  }

  render();
  return {
    render,
    destroy() {
      editingSec = null;
    },
  };
}
