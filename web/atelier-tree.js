// Vue Arbre, Jalons et Cycles pour la factory d'assets d'un atelier (alignée sur arbre.js, cycles.js, jalon.js).
import { api, isMissingRoute, RESTART_HINT } from "./api.js";
import { h, fill, toast, modal, segBar, statTile, sectionLabel, gatePill, fmtDateTime } from "./ui.js";
import { icon } from "./icons.js";

export const AT_CYCLE_ETAT = {
  conception: "en conception",
  validation_conception: "en validation",
  production: "en production",
  termine: "terminé",
};

const BAR_ORDER = ["termine", "test_humain", "revue", "verification", "en_cours", "bloque", "pret", "brouillon"];
const DONE = new Set(["termine", "abandonne"]);
const IN_FACTORY = new Set(["en_cours", "verification", "revue"]);
const NONE = "__hors_jalon";

const norm = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

function shortIntent(s, max = 34) {
  const t = String(s || "").trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
}

export const atCycleName = (cy) => (cy.n === 1 && !shortIntent(cy.intent) ? "Création de l'asset" : shortIntent(cy.intent, 76) || `Cycle ${cy.n}`);

export function atelierCyclesOf(a) {
  const u = a?.usine || {};
  const cur = Number.isFinite(u.cycle) ? u.cycle : 1;
  const phase = u.phase || "production";
  const raw = u.cycles?.length
    ? u.cycles
    : [{ n: 1, intent: a?.description || u.conception?.resume || "Création de l'asset", startedAt: a?.createdAt || null, approvedAt: u.conception?.approvedAt ?? null }];
  if (raw.every((x) => x.etat && Array.isArray(x.tasks) && x.progress)) return [...raw].sort((p, q) => p.n - q.n);
  const ms = u.milestones || [];
  const tasks = u.tasks || [];
  return [...raw].sort((p, q) => p.n - q.n).map((x) => {
    const cyMs = ms.filter((m) => (m.cycle ?? 1) === x.n).map((m) => m.id);
    const cyTasks = tasks.filter((t) => (t.cycle ?? 1) === x.n);
    const cyWork = cyTasks.filter((t) => t.type !== "test_humain" && t.status !== "abandonne");
    const done = cyWork.filter((t) => t.status === "termine").length;
    const allMsValid = cyMs.length > 0 && cyMs.every((mid) => ms.find((m) => m.id === mid)?.status === "valide");
    const etat = a?.statut === "valide" || (allMsValid && !(x.n === cur && phase !== "production"))
      ? "termine"
      : (x.n === cur && phase !== "production")
        ? phase
        : "production";
    return {
      ...x,
      courant: x.n === cur,
      etat,
      milestones: cyMs,
      tasks: cyTasks.map((t) => t.id),
      progress: { done, total: cyWork.length },
    };
  });
}

const cycleStorageKey = (atelierId) => `usine-at-cycle:${atelierId}`;

export function getSelectedAtelierCycle(atelierId, cycles) {
  try {
    const raw = JSON.parse(localStorage.getItem(cycleStorageKey(atelierId)) || "null");
    const v = raw?.v;
    if (v === "tous") return "tous";
    if (typeof v === "number" && cycles.some((c) => c.n === v)) return v;
  } catch { /* ignore */ }
  return cycles.find((c) => c.courant)?.n ?? cycles.at(-1)?.n ?? 1;
}

export function setSelectedAtelierCycle(atelierId, v, cycles) {
  const cur = cycles.find((c) => c.courant)?.n ?? cycles.at(-1)?.n;
  localStorage.setItem(cycleStorageKey(atelierId), JSON.stringify({ v: v === cur ? "auto" : v }));
}

export function cycleEtatPill(etat) {
  return h("span.cy-etat.cy-" + etat, AT_CYCLE_ETAT[etat] || etat);
}

export function cycleProgress(p, { wide = false } = {}) {
  const total = p?.total || 0;
  const done = p?.done || 0;
  const pct = total ? Math.round((done / total) * 100) : 0;
  return h("span.cy-prog" + (wide ? ".wide" : ""), { title: `${done} ticket(s) terminé(s) sur ${total}` },
    h("span.cy-bar", h("i", { style: { width: pct + "%" } })), h("span.mono.small", total ? `${done}/${total}` : "—"));
}

export function mountAtelierCyclePicker(host, { getAtelier, getSelected, onSelect, onNewCycle }) {
  let open = false, sig = "";
  const button = h("button.cypick-btn", { type: "button", onclick: (e) => { e.stopPropagation(); toggle(); } });
  const menu = h("div.cypick-menu", { hidden: true, onclick: (e) => e.stopPropagation() });
  fill(host, button, menu);
  const onDocClick = () => { if (open) toggle(false); };
  const onDocKey = (e) => { if (e.key === "Escape" && open) toggle(false); };
  document.addEventListener("click", onDocClick);
  document.addEventListener("keydown", onDocKey);

  function toggle(v = !open) {
    open = v;
    menu.hidden = !open;
    button.classList.toggle("open", open);
    if (open) renderMenu();
  }

  function renderMenu() {
    const a = getAtelier();
    if (!a) return;
    const list = atelierCyclesOf(a);
    const sel = getSelected(list);
    const uPhase = a.usine?.phase || "production";
    const canNew = a.statut === "valide" || (a.statut === "en_cours" && uPhase === "production");
    const why = canNew ? "" : "Termine d'abord la conception du cycle courant.";
    const total = (a.usine?.tasks || []).length;
    const item = (cls, onclick, num, line1, line2, on) => h("button.cypick-item" + cls, {
      type: "button", role: "menuitemradio", "aria-checked": on ? "true" : "false", onclick,
    }, num, h("span.cypick-body", h("span.cypick-row", line1), h("span.cypick-meta", line2)), on ? h("span.cypick-check", icon("check", 15)) : null);

    fill(menu,
      h("div.cypick-title", "Cycle affiché dans l'atelier"),
      h("div.cypick-list", { role: "menu" },
        [...list].reverse().map((cy) => item((sel === cy.n ? ".active" : "") + (cy.courant ? ".courant" : ""), () => { toggle(false); onSelect(cy.n); },
          h("span.cy-num", String(cy.n)),
          [h("strong", { title: cy.intent || "" }, atCycleName(cy)), cy.courant ? h("span.badge.accent", "courant") : null],
          [cycleEtatPill(cy.etat), cycleProgress(cy.progress),
            h("span", cy.milestones?.length ? `jalons ${cy.milestones.join(", ")}` : cy.startedAt ? `depuis le ${fmtDateTime(cy.startedAt)}` : "")],
          sel === cy.n)),
        list.length > 1 ? [
          h("div.cypick-sep"),
          item(sel === "tous" ? ".active" : "", () => { toggle(false); onSelect("tous"); },
            h("span.cy-num", icon("layers", 13)),
            h("strong", "Tous les cycles"), h("span", `${list.length} cycles · ${total} tickets`), sel === "tous"),
        ] : null),
      h("div.cypick-foot",
        h("button.btn.small" + (canNew ? ".primary" : ""), {
          type: "button", disabled: !canNew, title: why || "Ouvrir un nouveau cycle de développement sur cet asset",
          onclick: () => { toggle(false); onNewCycle?.(); },
        }, icon("plus", 13), "Nouveau cycle…"),
        h("span.muted.small", why || "Conserve pièces, textures et animations.")));
  }

  function render() {
    const a = getAtelier();
    if (!a) return;
    const list = atelierCyclesOf(a);
    const sel = getSelected(list);
    const cy = sel === "tous" ? null : list.find((x) => x.n === sel);
    const s = JSON.stringify([a.id, a.statut, a.usine?.phase, sel, list.map((x) => [x.n, x.intent, x.etat, x.courant, x.progress, x.milestones])]);
    if (s === sig) return;
    sig = s;
    fill(button,
      h("span.cy-ico", icon("cycle", 13)),
      cy ? [h("span.cypick-n", `Cycle ${cy.n}`), h("span.cypick-intent", atCycleName(cy))] : h("span.cypick-n", "Tous les cycles"),
      cy && !cy.courant ? h("span.cypick-flag", { title: "Cycle précédent" }, "passé") : null,
      h("span.pswitch-caret", "▾"));
    button.classList.toggle("filtering", !!cy && list.length > 1 && !cy.courant);
    button.title = cy ? `Cycle ${cy.n} — ${cy.intent || ""}` : "Tous les cycles";
    if (open) renderMenu();
  }

  return {
    render,
    destroy() {
      document.removeEventListener("click", onDocClick);
      document.removeEventListener("keydown", onDocKey);
    },
  };
}

const AT_MS_ID_RE = /^(?:J\d+|M\d+|[A-Za-z0-9_-]{1,12})$/;

export function startedAtelierMilestoneIds(a) {
  const s = new Set();
  const u = a?.usine || {};
  const tasks = u.tasks || [];
  for (const m of u.milestones || []) {
    const hasTasks = tasks.some((t) => t.milestone === m.id);
    if (m.locked || (m.status && m.status !== "a_venir") || hasTasks) s.add(m.id);
  }
  return s;
}

export function canInsertAtelierAfter(jalons, index, started) {
  return !(jalons || []).slice(index + 1).some((x) => started.has(x.id));
}

function defaultAtelierAfterId(jalons, started, a) {
  if (!jalons.length) return null;
  const msMap = new Map((a?.usine?.milestones || []).map((m) => [m.id, m.status]));
  const active = jalons.findIndex((j) => msMap.get(j.id) === "en_cours" || msMap.get(j.id) === "test_humain");
  if (active >= 0 && canInsertAtelierAfter(jalons, active, started)) return jalons[active].id;
  for (let i = jalons.length - 1; i >= 0; i--) {
    if (started.has(jalons[i].id) && canInsertAtelierAfter(jalons, i, started)) return jalons[i].id;
  }
  return jalons.at(-1)?.id ?? null;
}

function suggestAtelierMilestoneId(jalons, afterId) {
  const used = new Set(jalons.map((x) => String(x.id || "").toUpperCase()));
  if (!jalons.length) return "J1";
  if (afterId === null || afterId === "") {
    if (!used.has("J0")) return "J0";
    for (let code = 65; code <= 90; code++) {
      const cand = `J1${String.fromCharCode(code)}`;
      if (!used.has(cand)) return cand;
    }
    for (let k = 2; ; k++) {
      const cand = `J0_${k}`;
      if (!used.has(cand)) return cand;
    }
  }
  const pos = jalons.findIndex((x) => String(x.id).toUpperCase() === String(afterId).toUpperCase());
  if (pos === jalons.length - 1) {
    const m = /^([A-Za-z]+)(\d+)$/.exec(String(afterId));
    if (m) {
      let n = Number(m[2]) + 1;
      for (;;) {
        const cand = `${m[1].toUpperCase()}${n}`;
        if (!used.has(cand) && AT_MS_ID_RE.test(cand)) return cand;
        n++;
      }
    }
  }
  const stripped = /^([A-Za-z]+\d+)[A-Za-z]$/i.exec(String(afterId))?.[1]?.toUpperCase() ?? String(afterId).toUpperCase();
  for (let code = 66; code <= 90; code++) {
    const cand = `${stripped}${String.fromCharCode(code)}`;
    if (!used.has(cand) && AT_MS_ID_RE.test(cand)) return cand;
  }
  const root = stripped.slice(0, 8);
  for (let k = 2; ; k++) {
    const cand = `${root}_${k}`;
    if (!used.has(cand)) return cand;
  }
}

export function openInsertAtelierMilestoneModal(a, { afterId = undefined, onDone } = {}) {
  const existing = (a.usine?.milestones?.length ? a.usine.milestones : a.usine?.conception?.jalons) ?? [];
  const started = startedAtelierMilestoneIds(a);
  const gates = new Map((a.usine?.milestones || []).map((m) => [m.id, m.status]));

  const options = [];
  if (canInsertAtelierAfter(existing, -1, started)) {
    options.push({ value: "", label: existing.length ? "En tout début (avant le 1er jalon)" : "Premier jalon" });
  }
  existing.forEach((m, i) => {
    if (!canInsertAtelierAfter(existing, i, started)) return;
    const st = gates.get(m.id);
    const stLabel = st && st !== "a_venir" ? ` (${st})` : "";
    options.push({ value: m.id, label: `Après ${m.id} — ${m.title}${stLabel}` });
  });

  const preferredVal = afterId === undefined ? undefined : (afterId ?? "");
  const fallbackVal = defaultAtelierAfterId(existing, started, a) ?? "";
  const initialAfter = preferredVal !== undefined && options.some((o) => o.value === preferredVal)
    ? preferredVal
    : options.some((o) => o.value === fallbackVal) ? fallbackVal : (options[0]?.value ?? "");

  let idTouched = false;
  let busy = false;
  const afterSel = h("select", options.map((o) => h("option", { value: o.value, selected: o.value === initialAfter }, o.label)));
  afterSel.value = initialAfter;
  const idInp = h("input.mono", { type: "text", maxlength: 12, value: suggestAtelierMilestoneId(existing, initialAfter || null), placeholder: "J1" });
  const titleInp = h("input", { type: "text", placeholder: "ex. Détails, Armement, Finitions PBR, Animations de vol…" });
  const objInp = h("textarea", { rows: "2", placeholder: "But visuel attendu à l'issue de ce jalon…" });
  const sortInp = h("textarea", { rows: "3", placeholder: "Un critère de validation par ligne…" });
  const preview = h("div.ms-insert-preview.small.muted");
  const errBox = h("div.form-error", { hidden: true });

  function updatePreview() {
    const afterVal = afterSel.value || null;
    const newId = idInp.value.trim().toUpperCase() || "?";
    const pos = afterVal ? existing.findIndex((x) => x.id === afterVal) + 1 : 0;
    const seq = [
      ...existing.slice(0, pos).map((x) => h("span.mono", x.id)),
      h("span.badge.accent.mono.ms-insert-new", newId),
      ...existing.slice(pos).map((x) => h("span.mono", x.id)),
    ];
    const spaced = [];
    seq.forEach((node, i) => { if (i) spaced.push(h("span.muted", " → ")); spaced.push(node); });
    fill(preview, h("span.muted", "Ordre : "), spaced);
  }
  afterSel.addEventListener("change", () => {
    if (!idTouched) idInp.value = suggestAtelierMilestoneId(existing, afterSel.value || null);
    updatePreview();
  });
  idInp.addEventListener("input", () => { idTouched = idInp.value.trim().length > 0; updatePreview(); });
  updatePreview();

  const showErr = (msg) => { errBox.textContent = msg; errBox.hidden = !msg; };

  modal({
    title: `Insérer un nouveau jalon · ${a.titre}`,
    body: h("div.ticket-form",
      errBox,
      h("label.field", h("span.field-label", "Placer après"), afterSel, preview),
      h("div.grid2",
        h("label.field", h("span.field-label", "Identifiant *"), idInp, h("span.hint", "J1, J2, J1b…")),
        h("label.field", h("span.field-label", "Titre *"), titleInp)),
      h("label.field", h("span.field-label", "Objectif"), objInp),
      h("label.field", h("span.field-label", "Critères de sortie"), sortInp, h("span.hint", "Un critère par ligne."))),
    actions: [
      { label: "Annuler", onClick: (c) => c() },
      {
        label: "Insérer le jalon",
        kind: "primary",
        onClick: async (close) => {
          if (busy) return;
          const jid = idInp.value.trim().toUpperCase();
          const title = titleInp.value.trim();
          if (!AT_MS_ID_RE.test(jid)) { showErr("Identifiant invalide (J1, M2, ou 1 à 12 car. alphanumériques/_/-)."); idInp.focus(); return; }
          if (existing.some((x) => String(x.id).toUpperCase() === jid)) { showErr(`L'identifiant « ${jid} » existe déjà.`); idInp.focus(); return; }
          if (!title) { showErr("Le titre est obligatoire."); titleInp.focus(); return; }
          showErr("");
          busy = true;
          const body = {
            id: jid,
            title,
            ...(objInp.value.trim() ? { objectif: objInp.value.trim() } : {}),
            sortie: sortInp.value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean),
            afterId: afterSel.value ? afterSel.value : null,
          };
          try {
            const updated = await api.atelierInsertMilestone(a.id, body);
            close();
            toast(`Jalon ${jid} inséré dans ${a.id}`, "ok");
            onDone?.(updated);
          } catch (e) {
            showErr(isMissingRoute(e) ? `Insertion de jalon ${RESTART_HINT}.` : e.message);
            busy = false;
          }
        },
      },
    ],
  });
}

export function openValidateAtelierMilestoneModal(a, ms, { onDone } = {}) {
  const ta = h("textarea", { rows: "3", placeholder: "Note pour le journal du jalon (facultative)…" });
  modal({
    title: `Valider le jalon ${ms.id} — ${ms.title}`,
    body: h("div.ticket-form",
      h("p.muted.small", "Un snapshot complet de sécurité est pris automatiquement, le jalon est figé et le jalon suivant démarre aussitôt."),
      h("label.field", h("span.field-label", "Note (optionnelle)"), ta)),
    actions: [
      { label: "Annuler", onClick: (c) => c() },
      {
        label: `Valider ${ms.id}`,
        kind: "primary",
        onClick: async (close) => {
          try {
            const updated = await api.atelierValidateMilestone(a.id, ms.id, ta.value.trim());
            close();
            toast(`Jalon ${ms.id} validé`, "ok");
            onDone?.(updated);
          } catch (e) {
            toast(isMissingRoute(e) ? `Validation de jalon ${RESTART_HINT}.` : e.message, "error");
          }
        },
      },
    ],
  });
}

export function openRejectAtelierMilestoneModal(a, ms, { onDone } = {}) {
  const ta = h("textarea", { rows: "4", placeholder: "Décris les corrections attendues sur ce jalon…" });
  modal({
    title: `Demander des retouches sur ${ms.id}`,
    body: h("div.ticket-form",
      h("p.muted.small", `Le jalon ${ms.id} repasse en cours et tes remarques partent au Pilote d'atelier pour créer les tickets correctifs.`),
      h("label.field", h("span.field-label", "Retouches demandées"), ta)),
    actions: [
      { label: "Annuler", onClick: (c) => c() },
      {
        label: "Renvoyer au Pilote",
        kind: "primary",
        onClick: async (close) => {
          const note = ta.value.trim();
          if (!note) { ta.focus(); return; }
          try {
            const updated = await api.atelierRejectMilestone(a.id, ms.id, note);
            close();
            toast(`Retouches envoyées sur ${ms.id}`, "ok");
            onDone?.(updated);
          } catch (e) {
            toast(isMissingRoute(e) ? `Refus de jalon ${RESTART_HINT}.` : e.message, "error");
          }
        },
      },
    ],
  });
}

/** Monte ou rafraîchit la vue Arbre de l'atelier dans `host`. */
export function mountAtelierTree(host, {
  getAtelier,
  statuses,
  typeLabel,
  onOpenTask,
  onOpenKanbanMilestone,
  onAtelierUpdated,
  onNewCycle,
  onSelectCycle,
  getSelectedCycle,
  onGoConception,
}) {
  const a0 = getAtelier();
  const KEY = `usine-at-arbre:${a0?.id ?? "?"}`;
  const saved = (() => { try { return JSON.parse(localStorage.getItem(KEY) || "null"); } catch { return null; } })();
  const open = new Set(saved?.open ?? []);
  let initialized = !!saved;
  let hideDone = !!saved?.hideDone;
  let q = "";
  let selected = saved?.selected ?? null;
  let lastSig = "", lastSideSig = "";
  const persist = () => localStorage.setItem(KEY, JSON.stringify({ open: [...open], hideDone, selected }));

  const search = h("input.search", {
    type: "search", placeholder: "Filtrer : id, titre, pièce, type…",
    oninput: (e) => { q = norm(e.target.value.trim()); render(true); },
  });
  const hideBox = h("input", {
    type: "checkbox", checked: hideDone,
    onchange: (e) => { hideDone = e.target.checked; persist(); render(true); },
  });
  const info = h("span.muted.small");
  const treeBox = h("ul.tree");
  const cycleBox = h("div.arbre-cycle");
  const scroller = h("div.arbre-scroll", cycleBox, treeBox);
  const side = h("div.arbre-side-inner");
  const addMsBtn = h("button.btn.small.ghost", {
    type: "button",
    onclick: () => openInsertAtelierMilestoneModal(getAtelier(), { onDone: (u) => { onAtelierUpdated(u); render(true); } }),
  }, icon("plus", 13), "Jalon");

  host.replaceChildren(h("div.arbre",
    h("div.arbre-main",
      h("div.view-head", h("h2", "Arbre de l'asset"), h("span.sub", "Cycles, jalons de progression et tickets par pièce.")),
      h("div.arbre-tools", search,
        h("button.btn.small", { type: "button", title: "Tout déplier", onclick: () => setAll(true) }, icon("expand", 14), "Tout déplier"),
        h("button.btn.small", { type: "button", title: "Tout replier", onclick: () => setAll(false) }, icon("collapse", 14), "Tout replier"),
        addMsBtn,
        h("label.check", hideBox, "Masquer les terminés"),
        h("span.spacer"), info),
      scroller),
    h("aside.arbre-side", side)));

  const statusMeta = (id) => statuses.find((s) => s.id === id) || { id, label: id, color: "#6f7785" };

  function hl(text, query) {
    const s = String(text ?? "");
    if (!query) return s;
    const n = norm(s), out = [];
    let i = 0, j;
    while ((j = n.indexOf(query, i)) !== -1) {
      if (j > i) out.push(s.slice(i, j));
      out.push(h("mark", s.slice(j, j + query.length)));
      i = j + query.length;
    }
    out.push(s.slice(i));
    return out;
  }

  function buildModel() {
    const a = getAtelier();
    const u = a.usine || {};
    const tasks = (u.tasks || []).map((t) => ({ ...t, type: t.type ?? "piece" }));
    const cycles = atelierCyclesOf(a);
    const curCycle = cycles.find((c) => c.courant) ?? cycles.at(-1);
    const sel = cycles.length > 1 ? getSelectedCycle(cycles) : "tous";

    const msList = [...(u.milestones || [])];
    const known = new Set(msList.map((m) => m.id));
    for (const j of u.conception?.jalons || []) {
      if (!known.has(j.id)) {
        known.add(j.id);
        msList.push({ id: j.id, title: j.title, objectif: j.objectif, sortie: j.sortie || [], cycle: j.cycle ?? curCycle?.n ?? 1, status: "a_venir", proposed: true });
      }
    }
    const tops = new Map();
    for (const t of tasks) {
      const b = t.milestone && known.has(t.milestone) ? t.milestone : NONE;
      if (!tops.has(b)) tops.set(b, []);
      tops.get(b).push(t);
    }
    for (const list of tops.values()) list.sort((p, q2) => (p.priority - q2.priority) || p.id.localeCompare(q2.id, "fr", { numeric: true }));
    const currentMs = msList.find((m) => m.status === "en_cours" || m.status === "test_humain") ?? msList.find((m) => m.status === "a_venir") ?? null;
    const tCycle = new Map();
    for (const t of tasks) tCycle.set(t.id, t.cycle ?? 1);
    const msCycle = new Map();
    for (const ms of msList) msCycle.set(ms.id, ms.cycle ?? 1);
    return { a, u, tasks, cycles, curCycle, sel, msList, tops, currentMs, tCycle, msCycle };
  }

  const matches = (t) => !q || norm(`${t.id} ${t.title} ${t.piece} ${t.type} ${typeLabel[t.type] || ""}`).includes(q);
  const vis = (t) => matches(t) && !(hideDone && DONE.has(t.status));

  function barFor(list, opts) {
    const counts = {};
    for (const t of list) counts[t.status] = (counts[t.status] || 0) + 1;
    const total = list.filter((t) => t.status !== "abandonne").length;
    const parts = BAR_ORDER.map((id) => ({ n: counts[id] || 0, color: statusMeta(id).color })).filter((p) => p.n);
    const title = BAR_ORDER.filter((id) => counts[id]).map((id) => `${statusMeta(id).label} : ${counts[id]}`).join(" · ");
    return { bar: segBar(parts, total, { title, ...opts }), total, done: counts.termine || 0, n: counts };
  }

  function toggle(key) {
    open.has(key) ? open.delete(key) : open.add(key);
    persist();
    render(true);
  }

  function setAll(v) {
    const m = buildModel();
    if (v) {
      open.add("root");
      for (const cy of m.cycles) { open.add("cy:" + cy.n); open.add(`ms:${NONE}:${cy.n}`); }
      for (const ms of m.msList) open.add("ms:" + ms.id);
      open.add("ms:" + NONE);
    } else {
      open.clear(); open.add("root");
    }
    persist();
    render(true);
  }

  function node(key, cls, rowContent, kids, { onRow, forceOpen = false, hasKids = true } = {}) {
    const isOpen = forceOpen || open.has(key);
    const chev = h("button.chev" + (hasKids ? "" : ".leaf"), {
      type: "button", title: isOpen ? "Replier" : "Déplier",
      onclick: (e) => { e.stopPropagation(); if (hasKids) toggle(key); },
    }, icon("chevron", 14));
    const row = h("div.row", { onclick: onRow || (() => hasKids && toggle(key)) }, chev, rowContent);
    const li = h("li.node" + (cls ? "." + cls : "") + (isOpen && hasKids ? ".open" : ""), { dataset: { key } }, row);
    if (hasKids && isOpen) {
      const children = kids();
      li.append(h("ul", children.length ? children : h("li.tree-empty", "Rien à afficher.")));
    }
    return li;
  }

  function ticketNode(t) {
    const s = statusMeta(t.status);
    const live = IN_FACTORY.includes(t.status);
    const lead = h("span.st-dot" + (live ? ".live" : ""), { style: { "--c": s.color }, title: s.label });
    const right = [
      t.piece ? h("span.tag", t.piece) : null,
      t.producedVersion ? h("span.badge.ok", `v${t.producedVersion}`) : null,
      h("span.pill.type", { dataset: { type: t.type } }, typeLabel[t.type] || t.type),
      h("span.pill", { style: { "--c": s.color, background: `color-mix(in srgb, ${s.color} 18%, transparent)`, color: s.color } }, s.label),
    ];
    const content = [
      lead,
      h("a.tid", { href: `#/atelier/${buildModel().a.id}?tab=tickets&t=${t.id}`, onclick: (e) => { e.preventDefault(); e.stopPropagation(); onOpenTask(t.id); } }, hl(t.id, q)),
      h("span.row-title", { title: t.title }, hl(t.title, q)),
      h("span.row-right", right),
    ];
    const cls = "ticket" + (t.status === "termine" ? ".done" : "") + (t.status === "abandonne" ? ".gone" : "");
    return node("t:" + t.id, cls, content, () => [], { hasKids: false, onRow: () => onOpenTask(t.id) });
  }

  function genAtelierSheetButton(m, ms, { small = false, label = null, className = "primary" } = {}) {
    let busy = false;
    const btn = h(`button.btn.${className}` + (small ? ".small" : ""), {
      type: "button",
      title: `Générer et pré-remplir la fiche de test du jalon ${ms.id} (contrôle GLB + vidéos 360°/animations)`,
      onclick: async (e) => {
        e.stopPropagation();
        if (busy) return;
        busy = true;
        btn.disabled = true;
        btn.textContent = "Génération…";
        try {
          const res = await api.atelierGenererFicheJalon(m.a.id, ms.id);
          toast(`Fiche de test ${ms.id} générée (${res.task?.id || ""})`, "ok");
          if (res.atelier) onAtelierUpdated?.(res.atelier);
          render(true);
          if (res.task?.id) onOpenTask?.(res.task.id);
        } catch (err) {
          toast(isMissingRoute(err) ? `La génération de fiche sera ${RESTART_HINT}.` : err.message, "error");
        } finally {
          busy = false;
          btn.disabled = false;
          btn.textContent = label || "Générer la fiche de test";
        }
      },
    }, icon("play", small ? 12 : 13), label || "Générer la fiche de test");
    return btn;
  }

  function milestoneNode(m, ms, onlyCycle = null) {
    const list = (m.tops.get(ms.id) || []).filter((t) => onlyCycle == null || m.tCycle.get(t.id) === onlyCycle);
    const shown = list.filter(vis);
    const isNone = ms.id === NONE;
    if (isNone && !list.length) return null;
    if (q && !shown.length) return null;
    const { bar, total, done, n } = barFor(list);
    const isCurrent = !isNone && m.currentMs?.id === ms.id;
    const key = "ms:" + ms.id + (isNone && onlyCycle != null ? ":" + onlyCycle : "");
    const counts = h("span.ms-counts", BAR_ORDER.filter((id) => n[id] && id !== "termine").slice(0, 4)
      .map((id) => h("span", { style: { "--c": statusMeta(id).color }, title: statusMeta(id).label }, String(n[id]))));

    const content = isNone
      ? [h("span.node-icon", icon("inbox", 15)), h("span.row-title", "Hors jalon"), h("span.row-sub", "tickets sans jalon"),
        h("span.row-right", counts, bar, h("span.ms-frac", `${done}/${total}`))]
      : [
          h("span.node-icon", icon("flag", 15)),
          h("span.ms-id", ms.id),
          h("span.row-title", { title: ms.title }, hl(ms.title, q)),
          isCurrent ? h("span.badge.accent", "jalon courant") : null,
          ms.locked ? h("span.badge.locked", icon("lock", 11), "figé") : null,
          ms.proposed ? h("span.badge", "proposé") : null,
          h("span.row-right", counts, bar, h("span.ms-frac", `${ms.done ?? done}/${ms.total ?? total}`), gatePill(ms.status),
            !ms.proposed && (ms.readyForSheet || ms.canValidate) && m.a.statut === "en_cours" && !ms.testTicketId
              ? genAtelierSheetButton(m, ms, { small: true, label: "Générer la fiche de test" })
              : null,
            !ms.proposed && ms.testTicketId
              ? h("button.btn.small.ghost", {
                  type: "button",
                  title: `Ouvrir la fiche ${ms.testTicketId}`,
                  onclick: (e) => { e.stopPropagation(); onOpenTask?.(ms.testTicketId); },
                }, "Fiche")
              : null,
            !ms.proposed && ms.canValidate && m.a.statut === "en_cours"
              ? h("button.btn.small.primary", {
                  type: "button",
                  onclick: (e) => { e.stopPropagation(); openValidateAtelierMilestoneModal(m.a, ms, { onDone: (u) => { onAtelierUpdated(u); render(true); } }); },
                }, icon("check", 13), "Valider")
              : null),
        ];

    const li = node(key, "ms" + (isCurrent ? ".current" : "") + (ms.locked ? ".locked" : ""), content,
      () => shown.map((t) => ticketNode(t)).concat(!list.length
        ? [h("li.tree-empty", "Aucun ticket rattaché à ce jalon.")]
        : !shown.length ? [h("li.tree-empty", "Tous les tickets de ce jalon sont terminés.")] : []),
      {
        forceOpen: !!q,
        onRow: () => {
          if (!isNone && selected !== ms.id) { selected = ms.id; open.add(key); persist(); render(true); return; }
          toggle(key);
        },
      });
    if (selected === ms.id) li.querySelector(".row")?.classList.add("selected");
    return li;
  }

  function cycleNode(m, cy) {
    const ms = m.msList.filter((x) => m.msCycle.get(x.id) === cy.n).map((x) => milestoneNode(m, x)).filter(Boolean);
    const none = milestoneNode(m, { id: NONE, title: "Hors jalon", status: null }, cy.n);
    if (q && !ms.length && !none) return null;
    const list = m.tasks.filter((t) => m.tCycle.get(t.id) === cy.n);
    const { bar } = barFor(list, { max: 28 });
    const content = [
      h("span.node-icon", icon("cycle", 15)),
      h("span.cy-num", String(cy.n)),
      h("span.row-title", { title: cy.intent || "" }, atCycleName(cy)),
      cycleEtatPill(cy.etat),
      cy.courant ? h("span.badge.accent", "cycle courant") : null,
      h("span.row-right",
        h("span.muted.small", cy.milestones?.length ? `${cy.milestones.length} jalon${cy.milestones.length > 1 ? "s" : ""}` : ""),
        bar,
        h("span.ms-frac", `${cy.progress?.done ?? 0}/${cy.progress?.total ?? 0}`),
        h("button.link-btn.small", {
          type: "button", title: "N'afficher que ce cycle",
          onclick: (e) => { e.stopPropagation(); onSelectCycle(cy.n); },
        }, "ce cycle seul")),
    ];
    return node("cy:" + cy.n, "cycle" + (cy.courant ? ".current" : "") + ".cy-" + cy.etat, content,
      () => [...ms, ...(none ? [none] : [])].length
        ? [...ms, ...(none ? [none] : [])]
        : [h("li.tree-empty", "Aucun jalon ni ticket dans ce cycle.")],
      { forceOpen: !!q });
  }

  function rootChildren(m) {
    const out = [];
    if (m.cycles.length < 2) {
      out.push(...m.msList.map((ms) => milestoneNode(m, ms)).filter(Boolean));
      const none = milestoneNode(m, { id: NONE, title: "Hors jalon", status: null });
      if (none) out.push(none);
    } else if (m.sel === "tous") {
      for (const cy of [...m.cycles].sort((p, q2) => p.n - q2.n)) {
        const n = cycleNode(m, cy);
        if (n) out.push(n);
      }
    } else {
      out.push(...m.msList.filter((ms) => m.msCycle.get(ms.id) === m.sel).map((ms) => milestoneNode(m, ms)).filter(Boolean));
      const none = milestoneNode(m, { id: NONE, title: "Hors jalon", status: null }, m.sel);
      if (none) out.push(none);
    }
    if (!out.length) out.push(h("li.tree-empty", q ? "Aucun ticket ne correspond au filtre." : "Pas encore de jalon ni de ticket (définis-les en Conception ou via + Jalon)."));
    return out;
  }

  function rootNode(m) {
    const cy = m.sel !== "tous" ? m.cycles.find((x) => x.n === m.sel) : null;
    const all = cy ? m.tasks.filter((t) => m.tCycle.get(t.id) === cy.n) : m.tasks;
    const { bar, total, done } = barFor(all, { max: 40 });
    const content = [
      h("span.node-icon", icon("box", 18)),
      h("span.row-title", m.a.titre),
      h("span.badge", m.u.phase || "production"),
      cy ? h("span.badge.accent", { title: cy.intent || "" }, `cycle ${cy.n} · ${atCycleName(cy)}`)
        : m.cycles.length > 1 ? h("span.badge", `${m.cycles.length} cycles`) : null,
      h("span.row-right", bar, h("span.ms-frac", `${done}/${total}`)),
    ];
    return node("root", "root", content, () => rootChildren(m), { forceOpen: !!q });
  }

  function renderSide(m) {
    const msSel = selected && m.msList.find((x) => x.id === selected);
    const sig = JSON.stringify([selected, m.sel, m.cycles, m.a.statut, m.u.phase, m.msList, m.tasks.map((t) => [t.status, t.milestone])]);
    if (sig === lastSideSig && side.childElementCount) return;
    lastSideSig = sig;
    const counts = {};
    for (const t of m.tasks) counts[t.status] = (counts[t.status] || 0) + 1;
    const total = m.tasks.length;
    const inFactory = m.tasks.filter((t) => IN_FACTORY.includes(t.status)).length;
    const curCycle = m.curCycle?.n ?? 1;

    fill(side,
      msSel ? h("section.ms-detail",
        h("div.section-label", h("span", "Jalon sélectionné"),
          h("button.icon-btn", { type: "button", title: "Fermer", onclick: () => { selected = null; persist(); lastSideSig = ""; render(true); } }, icon("x", 14))),
        h("div.ms-detail-title", h("span.ms-id", msSel.id), h("strong", msSel.title), gatePill(msSel.status),
          msSel.locked ? h("span.badge.locked", icon("lock", 11), "figé") : null),
        !msSel.proposed && msSel.status !== "valide" && m.a.statut === "en_cours" ? h("div.jv",
          msSel.canValidate
            ? h("div.jv-state.ok", icon("check", 13), h("span", h("b", "Jalon prêt à valider"), " : tous ses tickets de travail sont terminés."))
            : h("div.jv-blocker.small", icon("lock", 12), " ", msSel.blocker || "Tickets en cours."),
          msSel.prefill?.summary
            ? h("div.jv-state.prep", icon("check", 13), h("span",
                h("b", "Fiche pré-remplie"), ` : ${msSel.prefill.summary.autoOk} auto OK`,
                msSel.prefill.summary.autoKo ? `, ${msSel.prefill.summary.autoKo} KO` : "",
                `, ${msSel.prefill.summary.manual} à confirmer.`))
            : null,
          h("div.cc-actions",
            (msSel.readyForSheet || msSel.canValidate) && !msSel.testTicketId
              ? genAtelierSheetButton(m, msSel, { label: "Générer la fiche de test" })
              : null,
            msSel.testTicketId
              ? h("button.btn.small", { type: "button", onclick: () => onOpenTask?.(msSel.testTicketId) }, "Ouvrir la fiche")
              : null,
            (msSel.readyForSheet || msSel.canValidate) && msSel.testTicketId
              ? genAtelierSheetButton(m, msSel, { small: true, className: "ghost", label: "Régénérer / auto-vérifier" })
              : null,
            h("button.btn.primary.small", {
              type: "button", disabled: !msSel.canValidate,
              onclick: () => openValidateAtelierMilestoneModal(m.a, msSel, { onDone: (u) => { onAtelierUpdated(u); render(true); } }),
            }, icon("check", 13), `Valider ${msSel.id}`),
            h("button.btn.ghost.small", {
              type: "button",
              onclick: () => openRejectAtelierMilestoneModal(m.a, msSel, { onDone: (u) => { onAtelierUpdated(u); render(true); } }),
            }, "Retouches"))) : null,
        msSel.snapshotId ? h("div.muted.small", `Snapshot de jalon : ${msSel.snapshotId}`) : null,
        msSel.note ? h("div.note.small", msSel.note) : null,
        barFor(m.tops.get(msSel.id) || [], { max: 40 }).bar,
        msSel.objectif ? h("div", h("div.field-label", "Objectif"), h("div.small", msSel.objectif)) : null,
        msSel.sortie?.length ? h("div", h("div.field-label", "Critères de sortie"), h("ul", msSel.sortie.map((x) => h("li", x)))) : null,
        h("div.cc-actions",
          h("button.btn.small", { type: "button", onclick: () => onOpenKanbanMilestone(msSel.id) }, icon("kanban", 13), "Voir dans Tickets"),
          h("button.btn.small.ghost", {
            type: "button",
            onclick: () => openInsertAtelierMilestoneModal(m.a, { afterId: msSel.id, onDone: (u) => { onAtelierUpdated(u); render(true); } }),
          }, icon("plus", 13), "Jalon après"))) : null,
      h("section.side-block",
        h("div.eyebrow", "Asset d'atelier"),
        h("div.side-title", m.a.titre),
        h("div.cc-actions",
          h("span.badge", m.u.phase || "production"),
          h("span.badge", `cycle ${curCycle}`),
          m.currentMs ? h("span.badge.accent", `jalon courant ${m.currentMs.id}`) : null),
        h("div.stats",
          statTile(String(total), "tickets"),
          statTile(String(counts.termine || 0), "terminés", "ok"),
          statTile(String(inFactory), "en usine", inFactory ? "accent" : ""),
          statTile(String(counts.bloque || 0), "bloqués", counts.bloque ? "err" : ""))),
      h("section.side-block",
        sectionLabel("Statuts", `${(m.u.milestones || []).filter((x) => x.status === "valide").length}/${(m.u.milestones || []).length} jalons validés`),
        h("div.status-legend", statuses.map((s) => h("span", h("i.st-dot", { style: { "--c": s.color } }), s.label, h("b", String(counts[s.id] || 0)))))),
      h("section.side-block",
        sectionLabel("Cycles", h("span.muted.small", "clic : filtrer")),
        h("div.cy-cards",
          [...m.cycles].reverse().map((cy) => h("button.cy-card" + (m.sel === cy.n ? ".active" : "") + (cy.courant ? ".courant" : ""), {
            type: "button", onclick: () => onSelectCycle(m.sel === cy.n ? "tous" : cy.n),
          },
            h("span.cy-num", String(cy.n)),
            h("span.cypick-body",
              h("span.cypick-row", h("strong", atCycleName(cy)), cy.courant ? h("span.badge.accent", "courant") : null),
              h("span.cypick-row", cycleEtatPill(cy.etat), cycleProgress(cy.progress))))),
          m.cycles.length > 1 ? h("button.cy-card.all" + (m.sel === "tous" ? ".active" : ""), {
            type: "button", onclick: () => onSelectCycle("tous"),
          }, h("span.cy-num", icon("layers", 13)), h("span.cypick-body", h("strong", "Tous les cycles"))) : null),
        (m.a.statut === "valide" || (m.a.statut === "en_cours" && (m.u.phase || "production") === "production"))
          ? h("div.cc-actions", h("button.btn.small.primary", { type: "button", onclick: onNewCycle }, icon("plus", 13), "Nouveau cycle"))
          : null),
      (m.u.phase !== "production" && curCycle >= 2)
        ? h("div.note.cc-cycle-note", `Cycle ${curCycle} en conception : les jalons précédents restent figés. `,
            h("button.link-btn", { type: "button", onclick: onGoConception }, "Aller à Conception"))
        : null);
  }

  function render(force = false) {
    const m = buildModel();
    const sig = JSON.stringify([q, hideDone, [...open].sort(), selected, m.sel, m.cycles, m.msList, m.a.statut, m.u.phase,
      m.tasks.map((t) => [t.id, t.title, t.status, t.type, t.milestone, t.producedVersion, t.cycle])]);
    if (force || sig !== lastSig) {
      lastSig = sig;
      if (!initialized) {
        open.add("root");
        if (m.curCycle) open.add("cy:" + m.curCycle.n);
        if (m.currentMs) open.add("ms:" + m.currentMs.id);
        initialized = true;
      }
      const top = scroller.scrollTop;
      const activeCy = m.sel !== "tous" && m.cycles.length > 1 ? m.cycles.find((c) => c.n === m.sel) : null;
      fill(cycleBox, activeCy ? h("div.cycle-note",
        icon("cycle", 13),
        h("span", h("b", `Cycle ${activeCy.n} seulement`), ` · ${atCycleName(activeCy)}`),
        h("button.link-btn", { type: "button", onclick: () => onSelectCycle("tous") }, "afficher tous les cycles")) : null);
      fill(treeBox, rootNode(m));
      scroller.scrollTop = top;
      const shown = treeBox.querySelectorAll(".node.ticket").length;
      info.textContent = q || hideDone ? `${shown} ticket${shown > 1 ? "s" : ""} affiché${shown > 1 ? "s" : ""} sur ${m.tasks.length}` : `${m.tasks.length} tickets`;
    }
    renderSide(m);
  }

  render(true);
  return { render };
}
