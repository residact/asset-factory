// Vues complémentaires de la factory d'assets :
// - Personnel indépendant par atelier (GET/PUT /api/ateliers/:id/personnel)
// - Bibliothèque locale : modèles acceptés (assets_utilisateur/bibliotheque/) + exemples Three.js r187 lisibles & importables
import { api, fileUrl } from "./api.js";
import { h, fill, toast, modal, confirmBox, lightbox, fmtTokens, fmtAgo, statTile, sectionLabel } from "./ui.js";
import { icon } from "./icons.js";
import { assetViewer } from "./viewer3d.js";
import { createVideoRecordButton, isVideoFile } from "./media-capture.js";

const THINKING = [
  ["off", "off", "Pas de réflexion"], ["minimal", "min", "Minimale"], ["low", "low", "Faible"],
  ["medium", "med", "Moyenne"], ["high", "high", "Élevée"], ["xhigh", "xhigh", "Très élevée"],
];

const ATELIER_ROLES = {
  pilote: { letter: "P", label: "Pilote d'assets", desc: "Orchestre la conception, reçoit les demandes des Chefs et découpe dans leur strict périmètre.", now: true },
  chef_modele: { letter: "M", label: "Chef Modèle 3D", desc: "Discute géométrie/proportions avec toi et formalise uniquement pour Modèle 3D.", now: true },
  chef_texture: { letter: "T", label: "Chef Textures", desc: "Recueille matériaux PBR, couleurs et UV puis formalise uniquement pour Textures.", now: true },
  chef_animation: { letter: "A", label: "Chef Animations", desc: "Consulte Three.js et formalise uniquement clips glTF et points d'attache.", now: true },
  ouvrier_modele: { letter: "O", label: "Ouvrier Modèle 3D", desc: "Exécute les tickets géométrie & assemblage (piece, retouche, assemblage) en couleurs unies.", now: false },
  ouvrier_texture: { letter: "O", label: "Ouvrier Textures", desc: "Exécute uniquement les tickets texture (PNG raccordable et réglages PBR).", now: false },
  ouvrier_animation: { letter: "O", label: "Ouvrier Animations", desc: "Exécute uniquement les tickets animation (clips glTF & sockets sur pièces existantes).", now: false },
  valideur_modele: { letter: "V", label: "Valideur Modèle 3D", desc: "Inspecte 6 angles + angles custom pour valider géométrie et contacts.", now: false },
  valideur_texture: { letter: "V", label: "Valideur Textures", desc: "Inspecte PNG + 6 vues + zooms pour valider matériaux, raccords et UV.", now: false },
  valideur_animation: { letter: "V", label: "Valideur Animations", desc: "Inspecte les séquences multi-instants (0→100%) et angles zoomés pour voir l'animation bouger.", now: false },
};

const ATELIER_LIMITS = [
  ["parallel", "Ouvriers 3D en parallèle", "ouvriers", 1, 8, (s) => `Hérité de la grande usine (${s.parallelEffective}). Définir entre 1 et 8.`],
  ["maxAttempts", "Tentatives par ticket", "essais", 1, 6, (s) => `Hérité de la grande usine (${s.maxAttemptsEffective}). Au-delà, le ticket passe « bloqué ».`],
];

/** Onglet Personnel indépendant pour un atelier donné (visuellement aligné sur Personnel de la factory principale). */
export function mountAtelierPersonnel(container, id, opts = {}) {
  let staff = null;
  let draft = null;
  let custom = new Set();
  let serverError = null;
  let saving = false;
  let alive = true;
  const parts = {};
  const fieldRefs = new Map();
  const cardRefs = new Map();

  const snapshot = (s) => ({
    parallel: s.parallel ?? null,
    maxAttempts: s.maxAttempts ?? null,
    roles: Object.fromEntries(s.roles.map((r) => [r.role, { model: r.model, thinking: r.thinking, maxTokens: r.maxTokensOwn ?? null }])),
  });

  function diff() {
    if (!staff || !draft) return {};
    const base = snapshot(staff);
    const out = {};
    if (draft.parallel !== base.parallel) out.parallel = draft.parallel;
    if (draft.maxAttempts !== base.maxAttempts) out.maxAttempts = draft.maxAttempts;
    for (const [rk, v] of Object.entries(draft.roles)) {
      const o = base.roles[rk] || {};
      const ch = {};
      if (v.model !== o.model && String(v.model || "").trim()) ch.model = String(v.model).trim();
      if (v.thinking !== o.thinking) ch.thinking = v.thinking;
      if ((v.maxTokens ?? null) !== (o.maxTokens ?? null) && !Number.isNaN(v.maxTokens)) ch.maxTokens = v.maxTokens ?? null;
      if (Object.keys(ch).length) (out.roles ??= {})[rk] = ch;
    }
    return out;
  }

  function hints() {
    const w = {};
    const cw = staff?.contextWindow || 0;
    if (draft.parallel != null && (!Number.isInteger(draft.parallel) || draft.parallel < 1 || draft.parallel > 8)) {
      w.parallel = "Entre 1 et 8 ouvriers.";
    }
    if (draft.maxAttempts != null && (!Number.isInteger(draft.maxAttempts) || draft.maxAttempts < 1 || draft.maxAttempts > 6)) {
      w.maxAttempts = "Entre 1 et 6 tentatives.";
    }
    for (const [role, v] of Object.entries(draft.roles)) {
      const m = v.maxTokens;
      if (m == null) continue;
      if (!Number.isInteger(m) || m < 1024 || m > 262144) w[`role:${role}`] = "Entre 1 024 et 262 144 jetons.";
      else if (cw && m * 2 > cw) w[`role:${role}`] = `× 2 (${fmtTokens(m * 2)}) dépasse la fenêtre (${fmtTokens(cw)}).`;
    }
    return w;
  }

  async function save() {
    const patch = diff();
    if (!Object.keys(patch).length || saving) return;
    saving = true;
    serverError = null;
    live();
    try {
      staff = await api.atelierStaffPut(id, patch);
      if (!alive) return;
      draft = snapshot(staff);
      custom = new Set();
      toast("Personnel de l'atelier enregistré", "ok");
      opts.onSaved?.();
      render();
    } catch (e) {
      serverError = e.message;
      live();
    } finally {
      saving = false;
      if (alive) live();
    }
  }

  function reset() {
    if (!staff) return;
    draft = snapshot(staff);
    custom = new Set();
    serverError = null;
    render();
  }

  async function resetRole(rk) {
    saving = true;
    serverError = null;
    live();
    try {
      staff = await api.atelierStaffPut(id, { roles: { [rk]: { model: "", maxTokens: null } } });
      if (!alive) return;
      draft = snapshot(staff);
      custom.delete(rk);
      toast("Rôle réinitialisé aux valeurs de la grande usine", "ok");
      opts.onSaved?.();
      render();
    } catch (e) {
      serverError = e.message;
      live();
    } finally {
      saving = false;
      if (alive) live();
    }
  }

  function numField([key, label, unit, min, max, helpFn]) {
    const input = h("input", {
      type: "number", min: String(min), max: String(max), step: "1",
      placeholder: `hérité (${key === "parallel" ? staff.parallelEffective : staff.maxAttemptsEffective})`,
      value: draft[key] == null ? "" : String(draft[key]),
      oninput: (e) => {
        const raw = e.target.value.trim();
        draft[key] = raw === "" ? null : Number(raw);
        live();
      },
    });
    const clrBtn = h("button.icon-btn.small", {
      type: "button", title: "Hériter de la grande usine", hidden: draft[key] == null,
      onclick: () => { draft[key] = null; input.value = ""; live(); },
    }, icon("x", 14));
    const help = helpFn(staff);
    const hint = h("span.hint", help);
    const wrap = h("div.field", h("span.field-label", label), h("div.unit-input", input, h("span", unit), clrBtn), hint);
    fieldRefs.set(key, { wrap, input, clrBtn, hint, help });
    return wrap;
  }

  function roleCard(r, ch) {
    const role = r.role;
    const def = ATELIER_ROLES[role] || { letter: role[0]?.toUpperCase() || "?", label: role, desc: "", now: false };
    const d = draft.roles[role];
    const dirty = !!ch.roles?.[role];
    const available = r.available ?? staff.available ?? [];
    const models = [...available];
    if (r.model && !models.includes(r.model)) models.push(r.model);
    const isCustom = custom.has(role) || (d.model && !models.includes(d.model));
    const sel = h("select", {
      value: isCustom ? "__autre" : d.model,
      onchange: (e) => {
        if (e.target.value === "__autre") {
          custom.add(role);
          render();
          container.querySelector(`input[data-at-model="${role}"]`)?.focus();
          return;
        }
        custom.delete(role);
        d.model = e.target.value;
        render();
      },
    },
      models.map((m) => h("option", { value: m }, m + (available.includes(m) ? "" : " (non servi)"))),
      h("option", { value: "__autre" }, "Autre (saisie libre)…"));
    const free = isCustom ? h("input", {
      type: "text", value: d.model, placeholder: r.defaultModel || "nom du modèle", "data-at-model": role,
      oninput: (e) => { d.model = e.target.value.trim(); live(); },
    }) : null;
    const badge = h("span.badge.accent", { hidden: !dirty }, "modifié");
    const mtInput = h("input", {
      type: "number", min: "1024", max: "262144", step: "1024",
      value: d.maxTokens ?? "",
      placeholder: `global (${fmtTokens(staff.maxTokens)})`,
      oninput: (e) => { const v = e.target.value.trim(); d.maxTokens = v === "" ? null : Number(v); live(); },
    });
    const mtReset = h("button.icon-btn.small", {
      type: "button", title: "Revenir à la limite globale", hidden: d.maxTokens == null,
      onclick: () => { d.maxTokens = null; mtInput.value = ""; live(); },
    }, icon("x", 14));
    const mtHint = h("span.hint");
    const mtWrap = h("div.field.role-mt", h("span.field-label", "Jetons de réponse max"), h("div.unit-input", mtInput, h("span", "jetons"), mtReset), mtHint);

    const card = h("article.role-card" + (dirty ? ".dirty" : ""),
      h("div.role-top", h("span.avatar." + role, def.letter),
        h("div", h("div.role-name", def.label), h("div.role-apply" + (def.now ? ".now" : ""), def.now ? "appliqué tout de suite" : "à sa prochaine tâche")),
        h("span.spacer"),
        !r.inherited ? h("button.btn.ghost.small", { type: "button", title: "Hériter de la grande usine", onclick: () => resetRole(role) }, "Défaut") : null,
        badge),
      h("div.role-desc", def.desc),
      h("div.model-select", h("span.field-label", "Modèle · " + (r.provider ?? "local")), sel, free,
        r.model && !available.includes(r.model) ? h("span.small.warn-text", `« ${r.model} » n'est pas annoncé par le serveur de modèles.`) : null),
      h("div.field", h("span.field-label", "Réflexion"),
        h("div.think", THINKING.map(([v, short, long]) => h("button" + (d.thinking === v ? ".active" : ""), {
          type: "button", title: long, onclick: () => { d.thinking = v; render(); },
        }, short)))),
      mtWrap,
      h("div.role-stats",
        statTile(r.conversationId ? `#${r.conversationId}` : "auto", "conversation"),
        statTile(fmtTokens(r.usage?.input ?? 0), "entrée"),
        statTile(fmtTokens(r.usage?.output ?? 0), "sortie")));
    cardRefs.set(role, { card, badge, mtInput, mtReset, mtHint, mtWrap });
    return card;
  }

  function live() {
    if (!staff || !draft) return;
    const ch = diff();
    const w = hints();
    const nChanges = Object.keys(ch.roles || {}).length + (ch.parallel !== undefined ? 1 : 0) + (ch.maxAttempts !== undefined ? 1 : 0);
    const hasBad = Object.keys(w).length > 0;
    fill(parts.err, serverError ? h("div.error-box", h("strong", "Refusé par la factory : "), serverError) : null);
    for (const [key, ref] of fieldRefs) {
      const dirty = key in ch;
      ref.wrap.classList.toggle("dirty", dirty);
      ref.wrap.classList.toggle("bad", !!w[key]);
      ref.clrBtn.hidden = draft[key] == null;
      ref.hint.className = w[key] ? "field-err" : "hint";
      const curLabel = staff[key] == null ? "hérité" : String(staff[key]);
      ref.hint.textContent = w[key] || ref.help + (dirty ? ` (actuel : ${curLabel})` : "");
    }
    for (const [role, ref] of cardRefs) {
      const dirty = !!ch.roles?.[role];
      ref.card.classList.toggle("dirty", dirty);
      ref.badge.hidden = !dirty;
      const bad = w[`role:${role}`];
      const own = draft.roles[role]?.maxTokens;
      ref.mtWrap.classList.toggle("bad", !!bad);
      ref.mtWrap.classList.toggle("dirty", !!ch.roles?.[role] && "maxTokens" in ch.roles[role]);
      ref.mtInput.placeholder = `global (${fmtTokens(staff.maxTokens)})`;
      ref.mtReset.hidden = own == null;
      ref.mtHint.className = bad ? "field-err" : "hint";
      ref.mtHint.textContent = bad || (own == null ? `Suit la limite globale (${fmtTokens(staff.maxTokens)}).` : `Propre à ce rôle ; la limite globale reste ${fmtTokens(staff.maxTokens)}.`);
    }
    fill(parts.head,
      h("h2", `Personnel · ${staff.atelierId}`),
      h("a.btn", { href: "#/personnel/provider", title: "Configurer les fournisseurs par rôle dans la factory principale",
        ...(nChanges ? { target: "_blank", rel: "noopener" } : {}) }, icon("server", 14), "Provider de la factory"),
      h("span.server-chip" + (staff.modelOk ? ".ok" : ""), { title: staff.modelOk ? "Serveur de modèles joignable" : "Serveur de modèles injoignable" },
        h("span.dot"), icon("server", 13), h("span.mono", staff.endpoint || "—")),
      h("span.muted.small", `${staff.available.length} modèle${staff.available.length > 1 ? "s" : ""} servi${staff.available.length > 1 ? "s" : ""}`),
      h("span.spacer"),
      nChanges ? h("span.small.beige", `${nChanges} modification${nChanges > 1 ? "s" : ""} non enregistrée${nChanges > 1 ? "s" : ""}`) : h("span.muted.small", "À jour"),
      h("button.btn.ghost", { type: "button", disabled: !nChanges || saving, onclick: reset }, "Annuler"),
      h("button.btn.primary", { type: "button", disabled: !nChanges || saving || hasBad, onclick: save }, icon("save", 14), saving ? "Enregistrement…" : "Enregistrer"));
  }

  function render() {
    if (!container.isConnected) { alive = false; return; }
    if (!staff) {
      fill(container, h("div.at-wait", h("div.spinner"), h("span.muted", "Chargement du personnel de l'atelier…")));
      return;
    }
    const ch = diff();
    const scroll = container.scrollTop;
    fieldRefs.clear();
    cardRefs.clear();
    parts.head = h("div.staff-head");
    parts.err = h("div");
    const totalTokens = staff.roles.reduce((acc, r) => acc + (r.usage?.input || 0) + (r.usage?.output || 0), 0);
    fill(container,
      h("div.staff.at-staff-page",
        h("div.staff-top", parts.head, parts.err),
        h("div.note", "Le Pilote d'assets et les 3 Chefs sont reconfigurés tout de suite ; les Ouvriers 3D et Valideurs visuels prennent la nouvelle configuration à leur prochaine tâche. Ces réglages sont propres à cet atelier (indépendants de usine.yaml)."),
        h("div.roles", staff.roles.map((r) => roleCard(r, ch))),
        h("div.limits",
          h("section.panel", sectionLabel("Usine d'assets", "autonomie de cet atelier"),
            h("div.limit-grid", ATELIER_LIMITS.map((x) => numField(x)))),
          h("section.panel", sectionLabel("Limites du modèle", "héritées du serveur de modèles"),
            h("div.limit-grid",
              h("div.field", h("span.field-label", "Fenêtre de contexte"),
                h("div.static.mono", fmtTokens(staff.contextWindow), h("span.muted", " jetons (usine)"))),
              h("div.field", h("span.field-label", "Jetons de réponse max (global)"),
                h("div.static.mono", fmtTokens(staff.maxTokens), h("span.muted", ` jetons · ${fmtTokens(totalTokens)} utilisés`)))),
            h("div.field", h("span.field-label", "État des rôles"),
              h("div.spec-list", staff.roles.map((r) =>
                h("span.tag", ATELIER_ROLES[r.role]?.label || r.role, h("b", r.inherited ? "hérité" : "propre")))))))));
    live();
    container.scrollTop = scroll;
  }

  render();
  api.atelierStaff(id)
    .then((s) => {
      if (!alive) return;
      staff = s;
      draft = snapshot(s);
      render();
    })
    .catch((e) => {
      if (!alive) return;
      fill(container, h("div.unavailable", icon("users", 30), h("h2", "Personnel indisponible"), h("p", e.message),
        h("button.btn", { type: "button", onclick: () => mountAtelierPersonnel(container, id, opts) }, icon("refresh", 14), "Réessayer")));
    });
}

function renderExampleReaderPane(target, initialId, opts = {}) {
  let activeId = initialId;
  let detail = null;
  let loading = false;
  let error = null;

  async function load(id) {
    activeId = id;
    loading = true;
    error = null;
    draw();
    try {
      const res = await api.threeExample(id);
      if (activeId !== id) return;
      detail = res.example;
    } catch (e) {
      error = e.message;
    } finally {
      loading = false;
      draw();
    }
  }

  function draw() {
    if (!activeId) {
      fill(target, h("div.at-lib-empty.muted", "Choisis un exemple Three.js à gauche pour lire son code complet."));
      return;
    }
    if (loading) {
      fill(target, h("div.at-wait", h("div.spinner"), h("span.muted", `Lecture de ${activeId}…`)));
      return;
    }
    if (error) {
      fill(target, h("div.error-box", error));
      return;
    }
    if (!detail) return;
    fill(target,
      h("div.at-lib-code-head",
        h("div",
          h("strong", detail.title), " ",
          h("span.badge.accent", detail.source), " ",
          h("span.mono.muted.small", detail.id)),
        h("span.spacer"),
        h("button.btn.ghost.small", {
          type: "button",
          onclick: async () => {
            await navigator.clipboard?.writeText(detail.code).catch(() => {});
            toast("Code copié", "ok");
          },
        }, "Copier"),
        detail.url ? h("a.btn.ghost.small", { href: detail.url, target: "_blank", rel: "noopener" }, "threejs.org ↗") : null,
        opts.onCiteExample ? h("button.btn.primary.small", {
          type: "button",
          onclick: () => opts.onCiteExample(detail),
        }, icon("chat", 13), "Envoyer au Chef Animations") : null),
      h("div.muted.small", detail.summary),
      h("pre.at-lib-pre", h("code", detail.code)));
  }

  if (initialId) load(initialId);
  else draw();
  return { load };
}

/** Onglet Bibliothèque locale : modèles acceptés (assets_utilisateur/bibliotheque/) + exemples Three.js r187. */
export function mountAtelierLibrary(container, opts = {}) {
  let sub = opts.initialSub || "models"; // "models" | "textures" | "three"
  let q = "";
  let cat = "";
  let texCat = "";
  let data = { models: [], examples: [], textures: [], textureCategories: [] };
  let selectedEx = null;
  let importing = false;
  let loaded = false;
  let alive = true;

  async function refresh() {
    try {
      const res = await api.bibliotheque(q, cat);
      if (!alive) return;
      data = res;
      loaded = true;
      if (!selectedEx && res.examples?.length) selectedEx = res.examples[0].id;
      draw();
    } catch (e) {
      if (!alive) return;
      fill(container, h("div.unavailable", icon("box", 28), h("h3", "Bibliothèque indisponible"), h("p", e.message)));
    }
  }

  function openModel3D(m) {
    const vw = assetViewer(".glb", {});
    vw.load(fileUrl(m.fichier));
    modal({
      title: `${m.titre} · Bibliothèque (${m.atelierId})`,
      wide: true,
      onClose: () => vw.destroy(),
      body: h("div.at-lib-modal-view",
        h("div.at-lib-stage", vw.el),
        h("div.muted.small",
          `${m.fichier} · ${m.triangles} triangles · pièces : ${m.pieces?.join(", ") || "unique"}`,
          m.animations?.length ? ` · animations : ${m.animations.map((a) => `${a.nom} (${a.mode}, ${a.duree}s)`).join(", ")}` : "")),
      actions: [{ label: "Fermer", onClick: (c) => c() }],
    });
  }

  function draw() {
    if (!container.isConnected) { alive = false; return; }
    if (!loaded) {
      fill(container, h("div.at-wait", h("div.spinner"), h("span.muted", "Chargement de la bibliothèque locale…")));
      return;
    }

    const searchInp = h("input.search", {
      type: "search", value: q,
      placeholder: sub === "models" ? "Rechercher un modèle accepté…" : sub === "textures" ? "Rechercher une texture PBR…" : "Rechercher un exemple Three.js…",
      onkeydown: (e) => { if (e.key === "Enter") { q = e.target.value.trim(); refresh(); } },
    });
    const searchBtn = h("button.btn.small", { type: "button", onclick: () => { q = searchInp.value.trim(); refresh(); } }, icon("search", 13), "Filtrer");

    const texFileInp = h("input", {
      type: "file", accept: "image/png,image/jpeg", multiple: true, hidden: true,
      onchange: async (e) => {
        const files = [...(e.target.files ?? [])];
        e.target.value = "";
        if (!files.length) return;
        let okCount = 0;
        for (const f of files) {
          try {
            await api.uploadTextureLibrary(f, {
              nom: f.name.replace(/\.[^.]+$/, ""),
              categorie: texCat || "autre",
            });
            okCount++;
          } catch (err) { toast(err.message, "error"); }
        }
        if (okCount) {
          toast(`${okCount} texture${okCount > 1 ? "s" : ""} ajoutée${okCount > 1 ? "s" : ""} à la bibliothèque`, "ok");
          await refresh();
        }
      },
    });

    const importInp = h("input", { type: "text", placeholder: "Importer ex. webgl_animation_skinning_ik", style: { minWidth: "240px" } });
    const importBtn = h("button.btn.small.primary", {
      type: "button",
      disabled: importing,
      onclick: async () => {
        const exId = importInp.value.trim().replace(/^#/, "");
        if (!exId) return;
        importing = true;
        draw();
        try {
          const res = await api.importThreeExample(exId);
          toast(`Exemple ${res.example.id} importé localement`, "ok");
          selectedEx = res.example.id;
          await refresh();
        } catch (e) {
          toast(e.message, "error");
        } finally {
          importing = false;
          if (alive) draw();
        }
      },
    }, icon("download", 13), importing ? "Import…" : "Importer threejs.org");

    const bar = h("div.toolbar",
      h("div.seg",
        h("button" + (sub === "models" ? ".on" : ""), { type: "button", onclick: () => { sub = "models"; draw(); } }, icon("box", 13), ` Modèles acceptés (${data.models.length})`),
        h("button" + (sub === "textures" ? ".on" : ""), { type: "button", onclick: () => { sub = "textures"; draw(); } }, icon("palette", 13), ` Textures PBR (${(data.textures ?? []).length})`),
        h("button" + (sub === "three" ? ".on" : ""), { type: "button", onclick: () => { sub = "three"; draw(); } }, icon("code", 13), ` Exemples Three.js (${data.examples.length})`)),
      searchInp, searchBtn,
      sub === "textures" ? h("select", {
        value: texCat,
        onchange: (e) => { texCat = e.target.value; draw(); },
      }, h("option", { value: "" }, "Toutes catégories"), ...(data.textureCategories ?? []).map((c) => h("option", { value: c.id }, c.label))) : null,
      sub === "three" ? h("select", {
        value: cat,
        onchange: (e) => { cat = e.target.value; refresh(); },
      }, h("option", { value: "" }, "Toutes catégories"), h("option", { value: "animation" }, "Animations"), h("option", { value: "texture" }, "Textures & PBR"), h("option", { value: "autre" }, "Autres")) : null,
      h("span.spacer"),
      sub === "textures" ? [texFileInp, h("button.btn.small.primary", { type: "button", onclick: () => texFileInp.click() }, icon("plus", 13), "Importer PNG / JPG")] : null,
      sub === "three" ? [importInp, importBtn] : null);

    let bodyEl;
    if (sub === "models") {
      bodyEl = data.models.length
        ? h("div.at-lib-models", data.models.map((m) =>
            h("article.at-lib-card",
              m.apercu
                ? h("img.at-lib-thumb", { src: fileUrl(m.apercu), alt: m.titre, onclick: () => openModel3D(m) })
                : h("div.at-lib-thumb.empty", icon("box", 28)),
              h("div.at-lib-card-body",
                h("div.at-lib-card-head",
                  h("strong", m.titre),
                  h("span.badge.accent", m.atelierId),
                  h("span.badge", m.kind)),
                h("div.muted.small", `${m.triangles} tris · ${m.pieces?.length || 1} pièce(s) · accepté ${fmtAgo(m.acceptedAt)}`),
                (m.animations?.length || m.points?.length) ? h("div.at-snap-chips",
                  m.animations?.length ? h("span.badge", `${m.animations.length} anim.`) : null,
                  m.points?.length ? h("span.badge", `${m.points.length} pts`) : null) : null,
                h("div.at-lib-actions",
                  h("button.btn.small.primary", { type: "button", onclick: () => openModel3D(m) }, icon("box", 13), "Voir en 3D"),
                  h("a.btn.small.ghost", { href: fileUrl(m.fichier), download: "" }, icon("download", 13), ".glb"))))))
        : h("div.empty", "Aucun modèle accepté pour le moment : valide un modèle ou assemblage dans un atelier pour l'ajouter automatiquement ici.");
    } else if (sub === "textures") {
      const catLabel = Object.fromEntries((data.textureCategories ?? []).map((c) => [c.id, c.label]));
      const texList = (data.textures ?? []).filter((t) => !texCat || t.categorie === texCat);
      bodyEl = texList.length
        ? h("div.at-lib-tex-grid", texList.map((t) =>
            h("article.at-lib-card.at-lib-tex-card",
              h("img.at-lib-tex-thumb", { src: fileUrl(t.fichier), alt: t.nom, loading: "lazy", onclick: () => lightbox(fileUrl(t.fichier)) }),
              h("div.at-lib-card-body",
                h("div.at-lib-card-head",
                  h("strong", t.nom),
                  h("span.badge" + (t.source === "utilisateur" ? ".accent" : ""), t.source === "builtin" ? "intégrée" : t.source)),
                h("div.muted.small",
                  catLabel[t.categorie] || t.categorie,
                  t.largeur && t.hauteur ? ` · ${t.largeur}×${t.hauteur}` : "",
                  t.metal !== undefined ? ` · métal ${t.metal}` : ""),
                h("div.at-lib-actions",
                  h("button.btn.small.ghost", { type: "button", onclick: () => lightbox(fileUrl(t.fichier)) }, icon("search", 12), "Voir"),
                  h("a.btn.small.ghost", { href: fileUrl(t.fichier), download: "" }, icon("download", 12), "PNG"),
                  t.source === "utilisateur" ? h("button.btn.small.danger.ghost", {
                    type: "button",
                    onclick: async () => {
                      if (!(await confirmBox({ title: `Supprimer « ${t.nom} » ?`, message: "La texture sera retirée de la bibliothèque utilisateur.", confirm: "Supprimer", danger: true }))) return;
                      try { await api.deleteTextureLibrary(t.id); toast("Texture supprimée", "ok"); await refresh(); }
                      catch (err) { toast(err.message, "error"); }
                    },
                  }, icon("trash", 12)) : null)))))
        : h("div.empty", "Aucune texture ne correspond à ce filtre. Clique « Importer PNG / JPG » pour enrichir la bibliothèque.");
    } else {
      const readerBox = h("div.at-lib-reader");
      const reader = renderExampleReaderPane(readerBox, selectedEx, opts);
      const listBox = h("div.at-lib-ex-list", data.examples.map((ex) =>
        h("button.at-lib-ex-item" + (ex.id === selectedEx ? ".on" : ""), {
          type: "button",
          onclick: () => {
            selectedEx = ex.id;
            for (const el of listBox.children) el.classList.toggle("on", el.dataset.id === ex.id);
            reader.load(ex.id);
          },
          dataset: { id: ex.id },
        },
        h("div.at-lib-ex-title", h("strong", ex.title), h("span.badge", ex.category)),
        h("div.muted.small", ex.summary))));
      bodyEl = h("div.at-lib-split", listBox, readerBox);
    }

    fill(container, h("div.at-lib-page", bar, bodyEl));
  }

  refresh();
}

/** Ouvre la bibliothèque Three.js dans une modale rapide depuis l'onglet Animations. */
export function openThreeExamplesModal(onCiteExample) {
  const host = h("div", { style: { minHeight: "65vh", display: "flex", flexDirection: "column" } });
  const closeRef = { fn: () => {} };
  mountAtelierLibrary(host, {
    initialSub: "three",
    onCiteExample: (ex) => {
      closeRef.fn();
      onCiteExample?.(ex);
    },
  });
  closeRef.fn = modal({
    title: "Bibliothèque locale Three.js — Exemples d'animations",
    wide: true,
    body: host,
    actions: [{ label: "Fermer", onClick: (c) => c() }],
  });
}

/** Feuille de test humain d'atelier (même structure que testsheet.js dans la factory principale). */
export function mountAtelierTestSheet(root, { atelierId, getTask, onAction, onPreview }) {
  const t0 = getTask();
  const key = `usine-atelier-test:${atelierId}:${t0.id}`;
  const loadDraft = () => {
    try { return JSON.parse(localStorage.getItem(key)) ?? null; } catch { return null; }
  };
  const blank = () => ({ verdicts: {}, notes: {}, shots: {}, touched: {}, extras: [], general: "" });
  let draft = loadDraft() || blank();
  draft.touched ??= {};

  function applyPrefill(prefill, points, { force = false } = {}) {
    if (!prefill?.items) return false;
    let changed = false;
    for (const p of points) {
      const item = prefill.items[p.key];
      if (!item) continue;
      if (force) {
        delete draft.touched[p.key];
        changed = true;
      }
      if (!draft.touched[p.key]) {
        if ((item.verdict === "ok" || item.verdict === "ko") && draft.verdicts[p.key] !== item.verdict) {
          draft.verdicts[p.key] = item.verdict;
          changed = true;
        }
        if (item.verdict === "ko" && item.preuve && !(draft.notes[p.key] || "").trim()) {
          draft.notes[p.key] = item.preuve;
          changed = true;
        }
      }
      if (Array.isArray(item.medias) && item.medias.length) {
        const cur = draft.shots[p.key] ?? [];
        const add = item.medias.filter((m) => !cur.includes(m));
        if (add.length) {
          draft.shots[p.key] = [...cur, ...add];
          changed = true;
        }
      }
    }
    return changed;
  }
  let sig = "";
  let current = [];
  const foot = h("div.ts-foot");
  const progress = h("div.ts-progress");
  const save = () => { try { localStorage.setItem(key, JSON.stringify(draft)); } catch { /* ignore */ } };
  const short = (s, n = 160) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

  function extractPoints(task) {
    const pts = [];
    const seen = new Set();
    const push = (section, raw) => {
      const txt = String(raw || "").trim();
      if (!txt || seen.has(txt)) return;
      seen.add(txt);
      pts.push({ key: `${section}|${txt.slice(0, 80)}`, section, text: txt });
    };
    for (const c of task.criteres ?? []) push("Critères d'acceptation", c);
    if (!pts.length && task.description) {
      for (const line of String(task.description).split("\n")) {
        const m = /^\s*(?:\d+[.)]|[-*+])\s+(?:\[[ xX]\]\s+)?(.+?)\s*$/.exec(line);
        if (m?.[1] && !m[1].endsWith(":")) push("Points à vérifier", m[1].replace(/\*\*/g, ""));
      }
    }
    return pts;
  }

  function pasteShot(e, k) {
    const files = [...(e.clipboardData?.files ?? [])];
    if (!files.some((f) => f.type.startsWith("image/") || isVideoFile(f))) return;
    e.preventDefault();
    uploadFiles(files, k);
  }

  async function uploadFiles(files, k) {
    const media = files.filter((f) => f.type.startsWith("image/") || isVideoFile(f));
    if (!media.length) { if (files.length) toast("Seules les images et vidéos sont acceptées ici", "error"); return; }
    for (const f of media) {
      try {
        const isVid = isVideoFile(f);
        const defExt = isVid ? "mp4" : "png";
        const ext = (f.name.match(/\.(\w+)$/)?.[1] || f.type.split("/")[1] || defExt).toLowerCase().replace("jpeg", "jpg").split(";")[0];
        const named = new File([f], `at-test-${atelierId}-${getTask().id}-${Date.now().toString(36)}.${ext}`, { type: f.type || (isVid ? `video/${ext}` : `image/${ext}`) });
        const { path } = await api.upload(named, "piece");
        (draft.shots[k] ??= []).push(path);
        save();
      } catch (err) {
        toast(`Média non envoyé : ${err.message}`, "error");
      }
    }
    toast(`${media.length} média${media.length > 1 ? "s" : ""} joint${media.length > 1 ? "s" : ""}`, "ok");
    render();
  }

  function shotList(k) {
    const list = draft.shots[k] ?? [];
    const input = h("input", {
      type: "file", accept: "image/*,video/*", multiple: true, hidden: true,
      onchange: (e) => { uploadFiles([...e.target.files], k); e.target.value = ""; },
    });
    const recBtn = createVideoRecordButton({
      label: "Capturer vidéo",
      title: "Enregistrer une capture vidéo (jeu / écran) et la joindre à ce point",
      onCaptured: (file) => uploadFiles([file], k),
    });
    return h("div.ts-shots", {
      ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add("over"); },
      ondragleave: (e) => e.currentTarget.classList.remove("over"),
      ondrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove("over"); uploadFiles([...e.dataTransfer.files], k); },
    },
      list.map((p, i) => {
        const url = fileUrl(p);
        const mediaEl = isVideoFile(p)
          ? h("span.ts-shot-vidwrap", { onclick: () => lightbox(url), title: `${p} — cliquer pour lire` },
              h("video.ts-shot-vid", { src: url, muted: true, loop: true, playsInline: true, preload: "metadata" }),
              h("span.ts-shot-play", "▶"))
          : h("img", { src: url, alt: p.split("/").pop(), title: p, loading: "lazy", onclick: () => lightbox(url) });
        return h("span.ts-shot",
          mediaEl,
          h("button.chip-x", { type: "button", title: "Retirer", onclick: () => { list.splice(i, 1); save(); render(); } }, "×"));
      }),
      input,
      h("button.btn.small.ghost.ts-attach", { type: "button", onclick: () => input.click() }, "📎 Joindre image / vidéo"),
      recBtn.el,
      h("span.muted.small", list.length ? "" : "ou glisse ici, ou Ctrl+V"));
  }

  function addExtra(kind) {
    draft.extras.push({ id: Date.now().toString(36), kind, text: "" });
    save();
    render();
    root.querySelector(`textarea[data-at-extra="${draft.extras.length - 1}"]`)?.focus();
  }

  function compose(points) {
    const shots = (k) => (draft.shots[k]?.length ? ` [captures : ${draft.shots[k].join(", ")}]` : "");
    const out = [];
    const ko = [], ok = [], nt = [];
    points.forEach((p, i) => {
      const v = draft.verdicts[p.key];
      const n = (draft.notes[p.key] ?? "").trim();
      if (v === "ko") ko.push(`D${ko.length + 1}. (point ${i + 1}) ${short(p.text)}\n    Constaté : ${n || (draft.shots[p.key]?.length ? "(voir images)" : "(pas de description)")}${shots(p.key)}`);
      else if (v === "ok") ok.push(String(i + 1));
      else nt.push(`${i + 1}${n ? ` (${short(n, 80)})` : ""}`);
    });
    for (const e of draft.extras.filter((x) => x.kind === "defaut" && x.text.trim())) {
      ko.push(`D${ko.length + 1}. (hors liste) ${e.text.trim()}${shots(`extra:${e.id}`)}`);
    }
    const adds = draft.extras.filter((x) => x.kind === "ajout" && x.text.trim()).map((e, i) => `A${i + 1}. ${e.text.trim()}${shots(`extra:${e.id}`)}`);
    const ideas = draft.extras.filter((x) => x.kind === "idee" && x.text.trim()).map((e, i) => `I${i + 1}. ${e.text.trim()}${shots(`extra:${e.id}`)}`);
    if (ko.length) out.push(`DÉFAUTS :\n${ko.join("\n")}`);
    if (adds.length) out.push(`DEMANDES D'AJOUT :\n${adds.join("\n")}`);
    if (ideas.length) out.push(`IDÉES :\n${ideas.join("\n")}`);
    if (ok.length) out.push(`OK, ne pas toucher : points ${ok.join(", ")}`);
    if (nt.length) out.push(`Non testés : points ${nt.join(", ")}`);
    if (draft.general.trim() || draft.shots.general?.length) out.push(`Remarque générale : ${draft.general.trim() || "(voir images)"}${shots("general")}`);
    return { text: `Retour de la feuille de test (atelier ${atelierId}) :\n\n${out.join("\n\n")}` };
  }

  async function send(action, points) {
    const untested = points.filter((p) => !["ok", "ko"].includes(draft.verdicts[p.key])).length;
    const missing = points.filter((p) => draft.verdicts[p.key] === "ko" && !(draft.notes[p.key] ?? "").trim() && !draft.shots[p.key]?.length).length;
    if (action === "refuser" && missing && !(await confirmBox("Défauts sans description", `${missing} défaut(s) n'ont pas de description. Envoyer quand même ?`, "Envoyer", "warn"))) return;
    if (action === "valider" && untested && !(await confirmBox("Points non testés", `${untested} point(s) ne sont pas marqués OK. Valider quand même ?`, "Valider", "primary"))) return;
    const { text } = compose(points);
    const allMedia = [...new Set(Object.values(draft.shots || {}).flat())];
    await onAction(action, text, allMedia);
    if (action === "refuser") {
      for (const [k, v] of Object.entries(draft.verdicts)) if (v === "ko") { delete draft.verdicts[k]; delete draft.notes[k]; delete draft.shots[k]; }
      draft.extras = [];
      draft.general = "";
      delete draft.shots.general;
      for (const k of Object.keys(draft.shots)) if (k.startsWith("extra:")) delete draft.shots[k];
      save();
    } else {
      localStorage.removeItem(key);
    }
  }

  function updateFoot() {
    const points = current;
    const count = { ok: 0, ko: 0, nt: 0, none: 0 };
    for (const p of points) count[draft.verdicts[p.key] ?? "none"]++;
    const extraKo = draft.extras.filter((e) => e.kind === "defaut" && e.text.trim()).length;
    const extraAdd = draft.extras.filter((e) => e.kind !== "defaut" && e.text.trim()).length;
    const defects = count.ko + extraKo;
    const untested = count.nt + count.none;
    const missing = points.filter((p) => draft.verdicts[p.key] === "ko" && !(draft.notes[p.key] ?? "").trim() && !draft.shots[p.key]?.length).length;
    const pl = (n, w) => `${n} ${w}${n > 1 ? "s" : ""}`;
    const done = points.length - count.none;
    fill(progress,
      h("span", `${done}/${points.length} points jugés`),
      h("span.bar", ["ok", "ko", "nt"].map((k) => h("i", {
        style: { width: `${points.length ? (100 * count[k]) / points.length : 0}%`, background: { ok: "var(--ok)", ko: "var(--err)", nt: "var(--muted)" }[k] },
      }))));
    fill(foot,
      h("div.ts-count",
        h("span.ok", `${count.ok} OK`),
        h("span.ko", pl(defects, "défaut")),
        h("span", pl(extraAdd, "demande")),
        untested ? h("span.muted", pl(untested, "non testé")) : null),
      h("span.spacer"),
      missing ? h("span.ts-warn.small", `${pl(missing, "défaut")} sans description`) : null,
      h("button.btn.danger", { type: "button", disabled: !defects, onclick: () => send("refuser", points) },
        defects ? `Refuser : ${pl(defects, "défaut")}${extraAdd ? ` + ${pl(extraAdd, "demande")}` : ""}` : "Refuser"),
      h("button.btn.primary", { type: "button", disabled: !!defects, onclick: () => send("valider", points) },
        extraAdd ? `Valider + envoyer ${pl(extraAdd, "demande")}` : "Valider"));
  }

  function render() {
    const task = getTask();
    const points = extractPoints(task);
    const prefill = task.prefill ?? null;
    if (applyPrefill(prefill, points)) save();
    sig = JSON.stringify([task.criteres, task.description, prefill]);
    current = points;
    const VERDICTS = [["ok", "✓ OK"], ["ko", "✗ Défaut"], ["nt", "Pas testé"]];
    const KINDS = [["defaut", "Défaut"], ["ajout", "Demande d'ajout"], ["idee", "Idée (pour plus tard)"]];

    const autoBadge = (meta) => {
      if (!prefill && !meta) return null;
      const mode = meta?.verification || "humain";
      const labels = { auto_test: "Auto · Test unitaire", auto_video: "Auto · Vidéo", humain: "Test humain" };
      const cls = mode + (meta?.verdict === "ko" ? ".ko" : "");
      return h(`span.ts-auto-badge.${cls}`, labels[mode] || "Test humain");
    };

    const autoMedia = (meta) => {
      if (!meta?.medias?.length) return null;
      return h("div.ts-auto-media", meta.medias.map((mp) => {
        const url = fileUrl(mp);
        return isVideoFile(mp)
          ? h("div.ts-auto-vid",
              h("video", { src: url, controls: true, muted: true, playsInline: true, preload: "metadata" }),
              h("span.muted.small", mp.split("/").pop()))
          : h("img", { src: url, alt: mp.split("/").pop(), title: mp, loading: "lazy", onclick: () => lightbox(url) });
      }));
    };

    const pointRow = (p, i) => {
      const v = draft.verdicts[p.key] ?? null;
      const meta = prefill?.items?.[p.key] ?? null;
      return h("div.ts-point" + (v ? "." + v : ""),
        h("div.ts-point-head",
          h("span.ts-num", String(i + 1)),
          h("div.ts-text",
            h("div.ts-text-line", autoBadge(meta), h("span", p.text)),
            meta?.preuve ? h("div.ts-auto-preuve", meta.preuve) : null,
            autoMedia(meta)),
          h("div.seg-group", VERDICTS.map(([id, label]) => h("button.seg-btn" + (v === id ? ".active." + id : ""), {
            type: "button",
            onclick: () => {
              draft.touched[p.key] = true;
              draft.verdicts[p.key] = v === id ? undefined : id;
              save();
              render();
              if (draft.verdicts[p.key] === "ko") root.querySelector(`textarea[data-at-note="${CSS.escape(p.key)}"]`)?.focus();
            },
          }, label)))),
        v === "ko" || v === "nt" || draft.notes[p.key] || draft.shots[p.key]?.length
          ? h("div.ts-detail",
              h("textarea", {
                rows: "2", "data-at-note": p.key, value: draft.notes[p.key] ?? "",
                placeholder: v === "ko" ? "Ce que tu as vu, et ce que tu attendais (📎 ou Ctrl+V)" : "Pourquoi (facultatif)",
                oninput: (e) => { draft.touched[p.key] = true; draft.notes[p.key] = e.target.value; save(); updateFoot(); },
                onpaste: (e) => pasteShot(e, p.key),
              }),
              shotList(p.key))
          : null);
    };

    const extraRow = (e, i) => h("div.ts-extra",
      h("select", { value: e.kind, onchange: (ev) => { e.kind = ev.target.value; save(); render(); } }, KINDS.map(([id, l]) => h("option", { value: id }, l))),
      h("textarea", {
        rows: "2", value: e.text, "data-at-extra": String(i),
        placeholder: e.kind === "defaut" ? "Défaut hors liste : ce qui ne va pas" : "Ce que tu veux en plus, le plus précisément possible",
        oninput: (ev) => { e.text = ev.target.value; save(); updateFoot(); },
        onpaste: (ev) => pasteShot(ev, `extra:${e.id}`),
      }),
      shotList(`extra:${e.id}`),
      h("button.btn.ghost.small", { type: "button", title: "Retirer", onclick: () => { draft.extras.splice(i, 1); save(); render(); } }, "×"));

    const autoBar = prefill ? h("div.ts-auto-bar",
      h("span.ts-auto-summary",
        prefill.summary.autoTest ? h("span.ts-auto-badge.auto_test", `${prefill.summary.autoTest} test(s) auto`) : null,
        prefill.summary.autoVideo ? h("span.ts-auto-badge.auto_video", `${prefill.summary.autoVideo} vidéo(s)`) : null,
        h("span.ok", `${prefill.summary.autoOk} auto OK`),
        prefill.summary.autoKo ? h("span.ko", `${prefill.summary.autoKo} défaut(s)`) : null,
        h("span.muted", `${prefill.summary.manual} à confirmer`)),
      h("span.spacer"),
      h("button.btn.small.ghost", {
        type: "button",
        onclick: () => { applyPrefill(prefill, points, { force: true }); save(); render(); toast("Pré-remplissage réappliqué", "ok"); },
      }, "Réappliquer pré-remplissage")) : null;

    fill(root,
      h("div.section-head", h("h3", "Feuille de test"), h("span.spacer"),
        onPreview ? h("button.btn.small", { type: "button", onclick: onPreview }, task.type === "animation" ? "▶ Voir l'animation" : "👁 Voir en 3D") : null,
        h("button.btn.small.ghost", {
          type: "button", title: "Effacer le brouillon",
          onclick: async () => {
            if (!(await confirmBox("Effacer la feuille de test ?", "Les verdicts et notes de ce brouillon seront perdus.", "Effacer"))) return;
            draft = blank(); save(); render();
          },
        }, "Effacer")),
      progress,
      points.length
        ? h("div.ts-points",
            h("div.ts-group", points[0].section, h("span.muted", `${points.filter((p) => draft.verdicts[p.key]).length}/${points.length}`)),
            points.map(pointRow))
        : h("div.empty", "Aucun critère listé : note tes retours ou ajouts ci-dessous."),
      h("div.ts-extras",
        h("div.field-label", "Ajouts : défauts hors liste, demandes, idées"),
        draft.extras.map(extraRow),
        h("div.ts-add",
          h("button.btn.small", { type: "button", onclick: () => addExtra("defaut") }, "+ Défaut"),
          h("button.btn.small", { type: "button", onclick: () => addExtra("ajout") }, "+ Demande d'ajout"),
          h("button.btn.small", { type: "button", onclick: () => addExtra("idee") }, "+ Idée"))),
      h("label.field", h("span.field-label", "Remarque générale (facultatif)"),
        h("textarea", { rows: "2", value: draft.general, oninput: (e) => { draft.general = e.target.value; save(); }, onpaste: (e) => pasteShot(e, "general") }),
        shotList("general")),
      foot);
    updateFoot();
  }

  render();
  return {
    update() {
      const task = getTask();
      if (JSON.stringify([task.criteres, task.description]) === sig) return;
      if (root.contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
      render();
    },
  };
}
