// Vue Atelier (#/atelier/A-n) : un agent « asset » propose des versions, l'humain les regarde en 3D, commente
// (texte, images, capture annotée de la visionneuse) et valide celle qui lui plaît : elle est commitée et un ticket
// l'intègre au jeu. Statut validé ou abandonné : lecture seule.
// Asset en plusieurs pièces : un onglet par pièce (ses versions) et un onglet « Assemblage » où l'humain place les
// pièces (gizmo ou valeurs), choisit la version de chacune et règle la matière/texture de chaque élément ; les
// changements sont enregistrés par le serveur, qui les signale à l'agent avec le message suivant.
import { api, fileUrl, isMissingRoute, RESTART_HINT } from "./api.js";
import { h, fill, clear, md, toast, modal, confirmBox, lightbox, colorPicker, fmtDateTime, fmtAgo, fmtDur, fmtTime, segBar, statTile, phaseBar, RUN_STATUS, splitList, splitLines } from "./ui.js";
import { icon } from "./icons.js";
import { imageAttacher } from "./images.js";
import { conversationComponent } from "./conversation.js";
import { assetViewer, viewer3d, annotateCapture, extOf } from "./viewer3d.js";
import { createVideoRecordButton } from "./media-capture.js";
import { atelierPill, compareView, sliderCompare, assetThumb, createSimplifyWidget, KIND_LABEL, KIND_ICON, baseName } from "./assets.js";
import { mountAtelierLibrary, mountAtelierPersonnel, mountAtelierTestSheet, openThreeExamplesModal } from "./atelier-extras.js";
import { atelierCyclesOf, getSelectedAtelierCycle, setSelectedAtelierCycle, mountAtelierCyclePicker, mountAtelierTree } from "./atelier-tree.js";
import { mountAtelierConception } from "./atelier-conception.js";

const AT_STATUSES = [
  { id: "brouillon", label: "Brouillon", color: "#6f7785" },
  { id: "pret", label: "Prêt", color: "#3b82f6" },
  { id: "en_cours", label: "En cours", color: "#f59e0b" },
  { id: "verification", label: "Vérification", color: "#8b5cf6" },
  { id: "revue", label: "Revue", color: "#ec4899" },
  { id: "test_humain", label: "Test humain", color: "#ff8997" },
  { id: "bloque", label: "Bloqué", color: "#ef4444" },
  { id: "termine", label: "Terminé", color: "#22c55e" },
  { id: "abandonne", label: "Abandonné", color: "#52525b" },
];
const AT_TYPES = [
  ["piece", "Pièce"],
  ["retouche", "Retouche"],
  ["assemblage", "Assemblage"],
  ["texture", "Texture"],
  ["animation", "Animation"],
  ["test_humain", "Test humain"],
];
const AT_TYPE_LABEL = Object.fromEntries(AT_TYPES);
const AT_IN_FACTORY = ["en_cours", "verification", "revue"];
const normTaskStatus = (s) => (s === "controles" ? "verification" : s);
const atStatusInfo = (id) => AT_STATUSES.find((s) => s.id === normTaskStatus(id)) || { id, label: id, color: "#888" };
const atStatusPill = (id) => { const s = atStatusInfo(id); return h("span.pill.status", { style: { "--c": s.color } }, s.label); };

const SHAPE_DEFS = [
  ["box", "Boîte", [["lx", "Largeur X (m)", 1], ["ly", "Hauteur Y (m)", 1], ["lz", "Profondeur Z (m)", 1]]],
  ["cyl", "Cylindre", [["r", "Rayon (m)", 0.5], ["h", "Hauteur Y (m)", 1], ["segs", "Segments", 24]]],
  ["sphere", "Sphère", [["r", "Rayon (m)", 0.5], ["segs", "Segments", 24]]],
  ["cone", "Cône", [["r0", "Rayon bas (m)", 0.6], ["r1", "Rayon haut (m)", 0.1], ["h", "Hauteur Y (m)", 1], ["segs", "Segments", 24]]],
  ["torus", "Tore", [["R", "Grand rayon (m)", 0.8], ["r", "Petit rayon (m)", 0.25], ["segs", "Segments", 24]]],
  ["pipe", "Tube creux", [["ro", "Rayon ext. (m)", 0.6], ["ri", "Rayon int. (m)", 0.35], ["h", "Hauteur Y (m)", 1]]],
];

const ANIM_PRESETS = [
  ["pivot", "Pivot / Volet", "bascule", 1.2, "smooth", { position: [0, 0, 0], rotation: [90, 0, 0], echelle: [1, 1, 1] }, "Pivoter/ouvrir autour d'une charnière"],
  ["boucle", "Rotation continue", "boucle", 2.0, "linear", { position: [0, 0, 0], rotation: [0, 360, 0], echelle: [1, 1, 1] }, "Tourner en continu (roue, hélice, radar…)"],
  ["glisser", "Coulissement", "bascule", 1.0, "smooth", { position: [0, 0.5, 0], rotation: [0, 0, 0], echelle: [1, 1, 1] }, "Glisser le long d'un axe (piston, trappe…)"],
  ["osciller", "Oscillation", "ping_pong", 1.6, "smooth", { position: [0, 0, 0], rotation: [0, 0, 12], echelle: [1, 1, 1] }, "Va-et-vient doux"],
  ["libre", "Personnalisée", "une_fois", 1.0, "smooth", { position: [0, 0, 0], rotation: [0, 45, 0], echelle: [1, 1, 1] }, "Animation libre"],
];

export function mountAtelier(root, id) {
  let a = null, dead = false, timer = 0, selV = null, followLast = true;
  let cmp = null;            // { a, b } numéros de versions comparées (0 = l'asset d'origine), ou null
  let cmpStyle = "curseur";  // « curseur » (superposées) ou « cote » (côte à côte)
  let viewer = null, viewerExt = null, cmpView = null;
  let conv = null, convId = null, sig = "", headSig = "", stageSig = "", versSig = "", tabsSig = "";
  // Pièces et assemblage
  let view = null;           // « assemblage » ou « version » (null : choisi au premier rendu)
  let pieceSel = null;       // pièce affichée dans la frise (null : toutes)
  let scope = null;          // vue « assemblage » limitée à une pièce (ses matières et textures), null : tout l'assemblage
  let showVersions = false;  // afficher la frise des versions dans l'onglet Assemblage (pliée par défaut pour alléger l'UI)
  let inspTab = "pieces";    // onglet d'inspecteur : "pieces" | "textures" | "animations"
  let texMode = "zones";     // sous-mode de Textures : "zones" | "piece"
  let texSubTab = "biblio";  // sous-onglet de Textures : "biblio" | "reglages" | "zones"
  let texLibItems = null, texLibCats = [], texLibLoading = false; // bibliothèque persistante + intégrées + atelier/jeu
  let texLibCat = "", texLibQuery = "", texApplyPbr = true;
  let chatScope = { cible: "assemblage", piece: null }; // cible du message envoyé à l'agent
  let chatScopeBar = null, chatTextarea = null;
  let draft = null, draftRev = -1, dirty = false, saving = false, again = false, saveTimer = 0, draftEpoch = 0;
  const MAX_UNDO = 50;
  let undoStack = [], redoStack = [], lastSnap = null;
  let asmViewer = null, selPls = [], gizmoMode = "translate", inspSig = "";
  const primaryPl = () => selPls[0] ?? null;
  let zoneSel = null;        // zone de couleur choisie (couleur d'origine #rrggbb)
  let texTarget = null;      // { kind: "zone", key } | { kind: "mat", key } | { kind: "group", keys } : mode « glisser dans la vue »
  let activeUvRefresh = null; // fonction de rafraîchissement des curseurs UV pendant le glisser dans la vue
  let shapeDraft = null;     // création/édition d'une forme simple (ghost 3D)
  let ghostInputs = null;    // champs Position/Rotation/Échelle du ghost synchronisés pendant le drag
  let boolRemoveTool = true; // retirer B après une opération booléenne A ± B
  // Animations & points d'attache
  let selAnimId = null, selPtId = null, animPlaying = false, animTime = 0, animRaf = 0, animLastTs = 0;
  let animPresetOpen = false, animSubTab = "clip", animSpeed = 1;
  const animTrackKeySel = new Map(); // clé sélectionnée par "${clipId}:${trackIdx}"
  let animScrubber = null, animTimeEl = null, animPlayBtn = null;
  let markerTarget = null;   // { kind: "pivot", animId, trackIdx } | { kind: "point", ptId }
  let markerInputs = null;   // [inputX, inputY, inputZ] synchronisés pendant le drag du marqueur 3D
  const sent = new Set();    // textures envoyées pendant cette visite

  const PBR_PRESETS = [
    { label: "Métal brossé", metal: 0.85, rugosite: 0.30 },
    { label: "Acier mat", metal: 0.72, rugosite: 0.52 },
    { label: "Plastique", metal: 0.05, rugosite: 0.35 },
    { label: "Verre", metal: 0.10, rugosite: 0.08 },
    { label: "Caoutchouc", metal: 0.0, rugosite: 0.85 },
    { label: "Émissif", metal: 0.10, rugosite: 0.30, emission: "#4488ff" },
  ];
  // Usine d'assets ("même usine que la grande, pour les assets")
  const initQ = new URLSearchParams((location.hash.split("?")[1] || ""));
  const VALID_AT_TABS = ["conception", "arbre", "tickets", "modele", "textures", "animations", "pilote", "bibliotheque", "snapshots", "personnel", "usine"];
  const STUDIO_TABS = new Set(["modele", "textures", "animations"]);
  const isStudioTab = (t) => STUDIO_TABS.has(t);
  const chefDomainOf = (t) => (t === "conception" || t === "pilote" ? "pilote" : t === "textures" ? "texture" : t === "animations" ? "animation" : "modele");
  const CHEF_META = {
    pilote: { title: "Pilote d'assets", sub: "conception & tickets · jamais modèle" },
    modele: { title: "Chef Modèle 3D", sub: "recueille & formalise → Pilote" },
    texture: { title: "Chef Textures", sub: "recueille & formalise → Pilote" },
    animation: { title: "Chef Animations", sub: "exemples Three.js & formalise → Pilote" },
  };
  const rawInitTab = initQ.get("tab");
  let atTab = rawInitTab === "chef" ? "pilote" : VALID_AT_TABS.includes(rawInitTab) ? rawInitTab : null;
  let openTicketId = initQ.get("t") || null;
  let editingTaskId = null;
  let studioChatOpen = true;
  let kbFilter = { type: "", piece: "", milestone: initQ.get("milestone") || "", q: "" }, kbDragging = null, kbSig = "";
  let selectedCycle = null;
  let treeInstance = null;
  let conceptionInstance = null;
  let composerAtt = null, composerRecBtn = null, drawerAtt = null;
  const cyclePickerHost = h("span.cypick");
  const cyclePicker = mountAtelierCyclePicker(cyclePickerHost, {
    getAtelier: () => a,
    getSelected: () => selectedCycle,
    onSelect: (v) => {
      const cycles = atelierCyclesOf(a);
      setSelectedAtelierCycle(id, v, cycles);
      selectedCycle = getSelectedAtelierCycle(id, cycles);
      kbSig = "";
      stageSig = "";
      cyclePicker.render();
      if (atTab === "conception") conceptionInstance?.render();
      if (atTab === "arbre") treeInstance?.render();
      if (atTab === "tickets") renderTicketsPage();
    },
    onNewCycle: () => openNewCycleModal(),
  });
  let drawerTab = "runs", drawerSig = "", tlLevels = new Set(["info", "ok", "warn", "error"]);
  const tabs = h("div.at-tabs");
  const insp = h("aside.at-insp");

  const topbar = h("div.at-topbar");
  const stage = h("div.at-stage");
  const versions = h("div.at-versions");
  const about = h("div.at-about");
  const chatBox = h("div.at-chat-conv");
  const composerBox = h("div.at-composer");
  const convHost = h("div.at-conv-host", chatBox, composerBox);
  const chatHeadTitle = h("strong", "Chef Modèle 3D");
  const chatHeadPill = h("span.at-domain-pill");
  const chatHeadText = h("div.at-chat-headtext", chatHeadTitle, chatHeadPill);
  const chatHeadTickets = h("button.btn.ghost.small", {
    type: "button",
    title: "Voir les tickets de ce domaine dans le Kanban",
    onclick: () => {
      const dom = chefDomainOf(atTab);
      kbFilter.type = dom === "texture" ? "texture" : dom === "animation" ? "animation" : "";
      switchTab("tickets");
    },
  }, icon("kanban", 12), "Tickets");
  const chatHeadReset = h("button.btn.ghost.small", {
    type: "button",
    title: "Vider le contexte de ce chef : la conversation repart de zéro, tableau de bord et consignes conservés",
    onclick: () => void resetChefContext(),
  }, "Vider");
  const studioChatAside = h("aside.at-chat",
    h("div.at-chat-head", icon("chat", 15), chatHeadText, h("span.spacer"), chatHeadTickets, chatHeadReset),
    about, convHost);
  const studioWrap = h("div.at-body", h("div.at-left", tabs, stage, versions), studioChatAside);
  const mainHost = h("div.at-main");
  const drawerBackdrop = h("div.at-drawer-backdrop", { hidden: true, onclick: () => closeDrawer() });
  const drawer = h("aside.at-drawer", { hidden: true });
  root.append(h("div.atelier.at-shell", topbar, mainHost, drawerBackdrop, drawer));

  /* ---------- Chargement ---------- */

  async function load() {
    clearTimeout(timer);
    try {
      const next = await api.atelier(id);
      if (dead) return;
      a = next;
      render();
    } catch (e) {
      if (dead) return;
      fill(topbar, h("div.at-top-left", h("a.btn.ghost.small", { href: "#/ateliers" }, "← Ateliers"), h("h2", `Atelier ${id}`)));
      fill(mainHost, h("div.unavailable", icon("sparkles", 28),
        h("h3", isMissingRoute(e) ? "Atelier d'assets indisponible" : "Atelier introuvable"),
        h("p", isMissingRoute(e) ? `L'atelier d'assets sera ${RESTART_HINT}.` : e.message),
        h("a.btn", { href: "#/ateliers" }, "Retour aux ateliers")));
      return;
    }
    // En préparation, en cours ou tâches actives : on suit les nouvelles versions et la factory d'assets.
    const hasActiveTasks = (a.usine?.tasks ?? []).some((t) => [...AT_IN_FACTORY, "pret"].includes(normTaskStatus(t.status)));
    timer = setTimeout(load, a.statut === "preparation" ? 1500 : hasActiveTasks ? 2000 : a.statut === "en_cours" ? 4000 : 30000);
  }
  let refetch = 0;
  const soon = () => { clearTimeout(refetch); refetch = setTimeout(load, 400); };

  function syncUrl() {
    if (!atTab) return;
    const target = `#/atelier/${encodeURIComponent(id)}?tab=${atTab}${atTab === "tickets" && openTicketId ? `&t=${encodeURIComponent(openTicketId)}` : ""}`;
    if (location.hash !== target) history.replaceState(null, "", target);
  }

  function switchTab(nextTab) {
    if (nextTab === "chef") nextTab = "modele";
    if (atTab === nextTab) return;
    const wasStudio = isStudioTab(atTab);
    const willStudio = isStudioTab(nextTab);
    if (atTab === "animations" && nextTab !== "animations") {
      stopAnim(true);
      clearMarker();
    }
    if (atTab === "modele" && nextTab !== "modele") clearShape();
    if (atTab === "textures" && nextTab !== "textures") texTarget = null;
    if (wasStudio && !willStudio) {
      stopAnim(true);
      clearShape();
      clearMarker();
      viewer?.destroy(); viewer = null; viewerExt = null;
      asmViewer?.destroy(); asmViewer = null;
      cmpView?.destroy(); cmpView = null;
    }
    if (nextTab !== "tickets") openTicketId = null;
    atTab = nextTab;
    if (nextTab === "modele") {
      inspTab = "pieces";
    } else if (nextTab === "textures") {
      inspTab = "textures";
      if (draft) view = "assemblage";
    } else if (nextTab === "animations") {
      inspTab = "animations";
      scope = null;
      if (draft) view = "assemblage";
    }
    if (willStudio && asmViewer) {
      asmViewer.select(nextTab === "animations" ? [] : selPls, nextTab === "modele" ? gizmoMode : "none");
      syncAnimVisuals();
    }
    if (willStudio) studioChatOpen = true;
    stageSig = "";
    inspSig = "";
    kbSig = "";
    headSig = "";
    tabsSig = "";
    sig = "";
    syncUrl();
    render();
  }

  function closeDrawer() {
    if (!openTicketId) return;
    openTicketId = null;
    editingTaskId = null;
    drawerSig = "";
    drawer.hidden = true;
    drawerBackdrop.hidden = true;
    syncUrl();
  }

  async function deletePiecePermanently(pieceName) {
    if (!pieceName || !open()) return;
    const ok = await confirmBox(
      `Supprimer la pièce « ${pieceName} » ?`,
      "Un snapshot automatique de sécurité est pris avant. Toutes ses versions, placements, matières, points d'attache et pistes d'animation associés seront retirés de l'assemblage.",
      "Supprimer la pièce",
      "danger",
    );
    if (!ok) return;
    try {
      if (dirty || saving) { clearTimeout(saveTimer); await save(); }
      a = await api.atelierDeletePiece(id, pieceName);
      if (scope === pieceName) scope = null;
      if (pieceSel === pieceName) pieceSel = null;
      if (chatScope.piece === pieceName) chatScope = { cible: "assemblage", piece: null };
      selPls = [];
      clearShape();
      clearMarker();
      dirty = false;
      draftRev = -1;
      stageSig = "";
      inspSig = "";
      tabsSig = "";
      syncDraft();
      render();
      await conv?.reload?.();
      toast(`Pièce « ${pieceName} » supprimée (snapshot de sécurité enregistré)`, "ok");
    } catch (e) {
      toast(e.message, "error");
    }
  }

  async function deleteAnimationPermanently(clip) {
    if (!clip || !open()) return;
    const ok = await confirmBox(
      `Supprimer l'animation « ${clip.nom} » ?`,
      "Un snapshot automatique de sécurité est pris avant. Le clip sera retiré de l'assemblage et du fichier .glb.",
      "Supprimer l'animation",
      "danger",
    );
    if (!ok) return;
    stopAnim(true);
    clearMarker();
    try {
      if (dirty || saving) { clearTimeout(saveTimer); await save(); }
      const savedList = a?.assemblage?.animations ?? [];
      const existsOnServer = savedList.some((c) => c.id === clip.id || c.nom === clip.nom);
      if (existsOnServer) {
        a = await api.atelierDeleteAnimation(id, clip.id ?? clip.nom);
        selAnimId = (a.assemblage?.animations ?? [])[0]?.id ?? null;
        dirty = false;
        draftRev = -1;
        stageSig = "";
        inspSig = "";
        tabsSig = "";
        syncDraft();
        render();
        await conv?.reload?.();
        toast(`Animation « ${clip.nom} » supprimée (snapshot de sécurité enregistré)`, "ok");
      } else {
        draft.animations = (draft.animations ?? []).filter((x) => x !== clip);
        selAnimId = draft.animations[0]?.id ?? null;
        changed(true);
        toast(`Animation « ${clip.nom} » supprimée`, "ok");
      }
    } catch (e) {
      toast(isMissingRoute(e) ? `La suppression d'animation sera ${RESTART_HINT}.` : e.message, "error");
    }
  }

  async function deleteEffectPermanently(ef) {
    if (!ef || !open()) return;
    const ok = await confirmBox(
      `Supprimer l'effet « ${ef.id} » ?`,
      "Un snapshot automatique de sécurité est pris avant. L'effet et ses pistes d'animation liées seront retirés.",
      "Supprimer l'effet",
      "danger",
    );
    if (!ok) return;
    stopAnim(true);
    clearMarker();
    try {
      if (dirty || saving) { clearTimeout(saveTimer); await save(); }
      const existsOnServer = (a?.assemblage?.effets ?? []).some((x) => x.id === ef.id);
      if (existsOnServer) {
        a = await api.atelierDeleteEffect(id, ef.id);
        dirty = false;
        draftRev = -1;
        stageSig = "";
        inspSig = "";
        tabsSig = "";
        syncDraft();
        render();
        await conv?.reload?.();
        toast(`Effet « ${ef.id} » supprimé (snapshot de sécurité enregistré)`, "ok");
      } else {
        draft.effets = (draft.effets ?? []).filter((x) => x !== ef);
        changed(true);
        toast(`Effet « ${ef.id} » supprimé`, "ok");
      }
    } catch (e) {
      toast(isMissingRoute(e) ? `La suppression d'effet sera ${RESTART_HINT}.` : e.message, "error");
    }
  }

  /* ---------- Rendu ---------- */

  function chefCidFor(domain) {
    if (!a) return null;
    if (domain === "pilote") return a.chefs?.pilote ?? a.pilotConversationId ?? null;
    if (domain === "modele") return a.chefs?.modele ?? (a.conversationId || null);
    return a.chefs?.[domain] ?? null;
  }

  async function resetChefContext() {
    const domain = chefDomainOf(atTab);
    const meta = CHEF_META[domain];
    if (!(await confirmBox(`Vider le chat et le contexte de ${meta.title} ?`, "Le chat et le contexte repartent de zéro : les messages précédents sont masqués et le chef oublie les échanges passés. Son tableau de bord (recalculé avant chaque requête), ses consignes et ses outils sont conservés.", "Vider", "warn"))) return;
    try {
      await api.atelierResetChef(id, domain);
      await conv?.reload?.();
      toast(`Chat et contexte de ${meta.title} vidés`, "ok");
      soon();
    } catch (e) {
      toast(e.message, "error");
    }
  }

  function syncChefConversation() {
    const domain = chefDomainOf(atTab);
    const meta = CHEF_META[domain];
    chatHeadTitle.textContent = meta.title;
    chatHeadPill.textContent = meta.sub;
    chatHeadPill.dataset.domain = domain;
    chatHeadPill.title = meta.sub;
    const cid = chefCidFor(domain);
    if (cid !== convId) {
      conv?.destroy();
      conv = null;
      convId = cid;
      if (cid) {
        conv = conversationComponent(cid, { agentLabel: meta.title, userLabel: "Toi", onView: soon });
        fill(chatBox, conv.el);
      } else {
        fill(chatBox, h("div.at-chef-empty",
          icon("sparkles", 24),
          h("strong", `${meta.title} prêt`),
          h("p.muted.small", domain === "pilote"
            ? "Le Pilote d'assets coordonne la conception, reçoit les demandes des 3 Chefs et crée les tickets pour les ouvriers 3D."
            : domain === "texture"
              ? "Décris les matériaux PBR, textures raccordables ou projections voulues (ou joins une capture annotée). Ce Chef formalise la demande au Pilote sans toucher directement au modèle."
              : "Décris les animations glTF (rotation, bascule, oscillation, durée) ou points d'attache voulus. Ce Chef consulte la bibliothèque Three.js et formalise pour le Pilote.")));
      }
    }
  }

  function render() {
    const usine = a.usine ?? {};
    const tasks = usine.tasks ?? [];
    const uPhase = usine.phase || (tasks.length || a.versions.length ? "production" : "conception");
    if (atTab === null) {
      atTab = uPhase !== "production" && !tasks.length && !a.versions.length
        ? "conception"
        : (tasks.length ? "tickets" : (a.versions.length ? "modele" : "conception"));
      syncUrl();
    }
    if (atTab === "textures") inspTab = "textures";
    else if (atTab === "animations") { inspTab = "animations"; scope = null; }
    else if (atTab === "modele") inspTab = "pieces";

    if (view === null) view = a.assemblage?.placements.length ? "assemblage" : "version";
    syncDraft();
    if ((atTab === "textures" || atTab === "animations") && draft) view = "assemblage";
    if (view === "assemblage" && !draft) view = "version";
    const shown = shownVersions();
    const last = shown.at(-1);
    if (followLast || !shown.some((v) => v.n === selV)) selV = last?.n ?? null;

    syncChefConversation();

    const s = JSON.stringify([a.statut, a.titre, a.ticketId, a.versions.length, a.cible, view, atTab, a.chefs]);
    if (s !== sig) { sig = s; renderAbout(); renderComposer(); }
    const matCount = Object.keys(a.assemblage?.materiaux ?? {}).length;
    const animCount = (a.assemblage?.animations ?? []).length;
    const msSig = (usine.milestones ?? []).map((m) => [m.id, m.status, m.cycle ?? 1]);
    const hs = JSON.stringify([s, selV, usine.phase, usine.paused, usine.cycle, (usine.cycles ?? []).length, msSig, selectedCycle, tasks.map((t) => [t.id, t.status]), (a.snapshots ?? []).length, a.workers, studioChatOpen, matCount, animCount]);
    if (hs !== headSig) { headSig = hs; renderTopbar(); }

    renderMain();
    renderTicketDrawer();
    updateChatScopeBar();
  }

  const open = () => a.statut === "en_cours";

  function renderTopbar() {
    const cur = a.versions.find((v) => v.n === selV);
    const usine = a.usine ?? { paused: false, tasks: [], phase: "conception" };
    const tasks = usine.tasks ?? [];
    const work = tasks.filter((t) => (t.type ?? "piece") !== "test_humain");
    const doneCount = work.filter((t) => normTaskStatus(t.status) === "termine").length;
    const activeCount = tasks.filter((t) => AT_IN_FACTORY.includes(normTaskStatus(t.status))).length;
    const uPhase = usine.phase || (tasks.length || a.versions.length ? "production" : "conception");
    const w = a.workers ?? { active: 0, free: 0, parallel: 1 };
    const snaps = a.snapshots ?? [];
    const ps = pieces();
    const matCount = Object.keys(a.assemblage?.materiaux ?? {}).length;
    const animCount = (a.assemblage?.animations ?? []).length;

    const openDemands = (usine.demandes ?? []).filter((d) => d.status === "nouvelle").length;
    const msList = usine.milestones ?? [];
    const msDone = msList.filter((m) => m.status === "valide").length;
    const msWait = msList.some((m) => m.status === "test_humain");
    const navDefs = [
      ["conception", "Conception", "pen", uPhase === "validation_conception" ? h("span.badge.warn", "À valider") : (usine.conception?.elements?.length ? h("span.tab-count", String(usine.conception.elements.length)) : null)],
      ["arbre", "Arbre", "tree", msWait ? h("span.badge.warn", "À valider") : (msList.length ? h("span.tab-count", `${msDone}/${msList.length}`) : null)],
      ["tickets", "Tickets", "kanban", tasks.length ? h("span.tab-count", `${doneCount}/${tasks.length}`) : null, activeCount > 0 ? h("span.at-live-dot", { title: `${activeCount} actif(s)` }) : null],
      ["modele", "Modèle 3D", "box", ps.length ? h("span.tab-count", String(a.versions.length)) : null],
      ["textures", "Textures", "palette", matCount ? h("span.tab-count", String(matCount)) : null],
      ["animations", "Animations", "film", animCount ? h("span.tab-count", String(animCount)) : null],
      ["bibliotheque", "Bibliothèque", "layers", null],
      ["snapshots", "Snapshots", "history", snaps.length ? h("span.tab-count", String(snaps.length)) : null],
      ["pilote", "Pilote", "chat", openDemands ? h("span.tab-count", String(openDemands)) : null],
      ["usine", "Usine", "activity", w.active > 0 ? h("span.tab-count", String(w.active)) : null],
      ["personnel", "Personnel", "users", null],
    ];

    const phaseLabel = a.statut === "valide" ? "Validé" : a.statut === "abandonne" ? "Abandonné" : uPhase === "validation_conception" ? "Validation" : uPhase === "production" ? "Production" : "Conception";
    const phaseCls = a.statut === "valide" ? "ok" : a.statut === "abandonne" ? "muted" : uPhase === "validation_conception" ? "warn" : uPhase === "production" ? "ok" : "conception";

    const miniToggle = open() ? h("button.mini-item." + (usine.paused ? "warn" : activeCount ? "busy" : "ok"), {
      type: "button",
      title: usine.paused ? "Usine d'assets en pause (cliquer pour reprendre)" : `Usine d'assets en marche · ${w.active} actif(s), ${w.free}/${w.parallel} ouvriers libres`,
      onclick: async () => {
        try {
          a = await api.atelierUsinePatch(id, { paused: !usine.paused });
          headSig = ""; stageSig = ""; render();
        } catch (e) { toast(e.message, "error"); }
      },
    }, usine.paused ? "En pause" : `En marche · ${w.active}/${w.parallel}`) : null;

    const cycles = atelierCyclesOf(a);
    selectedCycle = getSelectedAtelierCycle(id, cycles);
    cyclePicker.render();
    const cycleNum = usine.cycle ?? 1;
    const canNewCycle = a.statut === "valide" || (open() && uPhase === "production");
    fill(topbar,
      h("div.at-top-left",
        h("a.btn.ghost.small", { href: "#/ateliers" }, icon("chevron-left", 15), "Ateliers"),
        h("h2", a.titre),
        h("span.mono.muted.small", a.id),
        cyclePickerHost,
        h("span.badge.pphase.pphase-" + phaseCls, phaseLabel),
        a.deleguePar === "pilote" ? h("span.badge.accent", { title: "Atelier ouvert par le pilote" }, "délégué pilote",
          a.sourceTicketId ? [" · ", h("a.link", { href: `#/ticket/${a.sourceTicketId}` }, a.sourceTicketId)] : null) : null),
      h("nav.at-nav", navDefs.map(([key, label, ico, ...extra]) =>
        h("button.at-nav-tab" + (atTab === key ? ".active" : ""), { type: "button", onclick: () => switchTab(key) },
          icon(ico, 15), h("span", label), ...extra.filter(Boolean)))),
      h("div.at-top-right",
        miniToggle,
        canNewCycle ? h("button.btn.small" + (a.statut === "valide" ? ".primary" : ".ghost"), {
          type: "button",
          title: `Ouvrir le cycle ${cycleNum + 1} tout en conservant les versions, textures et animations existantes`,
          onclick: openNewCycleModal,
        }, icon("plus", 13), `Nouveau cycle`) : null,
        open() ? [
          h("button.btn.danger.ghost.small", { type: "button", onclick: abandon }, "Abandonner"),
          h("button.btn.primary.small", { type: "button", disabled: !a.versions.length, onclick: validate,
            title: a.versions.length ? "Commiter cette version et créer le ticket d'intégration" : "Attends la première version" },
            icon("check", 14), view === "assemblage" ? "Valider l'assemblage" : cur ? `Valider v${cur.n}` : "Valider"),
        ] : a.statut === "valide" ? h("div.note.at-done.small", icon("check", 13), " Validé ",
          a.ticketId ? h("a.link", { href: `#/ticket/${a.ticketId}` }, `${a.ticketId} →`) : "") : null));
  }

  function renderAbout() {
    fill(about,
      h("details.at-desc", { open: !a.versions.length },
        h("summary", "Demande de départ"),
        h("div.small", a.description),
        a.usage ? h("div.small", h("span.field-label", "Usage dans le jeu"), " ", a.usage) : null,
        h("div.muted.small", `Ouvert ${fmtAgo(a.createdAt)} · copie de travail `, h("span.mono", a.worktree || "—"))));
  }

  function ensureViewer(ext) {
    if (viewer && viewerExt === ext) return viewer;
    viewer?.destroy();
    viewer = assetViewer(ext, {});
    viewerExt = ext;
    return viewer;
  }

  function ensureConvHostIntact() {
    if (!convHost.contains(chatBox)) convHost.append(chatBox);
    if (!convHost.contains(composerBox)) convHost.append(composerBox);
  }

  function renderMain() {
    if (isStudioTab(atTab)) {
      ensureConvHostIntact();
      if (!mainHost.contains(studioWrap)) fill(mainHost, studioWrap);
      if (!studioChatAside.contains(convHost)) studioChatAside.append(about, convHost);
      studioChatAside.hidden = !studioChatOpen;
      studioWrap.classList.toggle("no-chat", !studioChatOpen);
      renderTabs();
      renderStage();
      renderVersions();
      return;
    }
    if (atTab === "conception") { renderConceptionPage(); return; }
    ensureConvHostIntact();
    if (atTab === "arbre") { renderTreePage(); return; }
    if (atTab === "tickets") { renderTicketsPage(); return; }
    if (atTab === "pilote") { renderPilotPage(); return; }
    if (atTab === "bibliotheque") { renderLibraryPage(); return; }
    if (atTab === "snapshots") { renderSnapshotsPage(); return; }
    if (atTab === "personnel") { renderPersonnelPage(); return; }
    renderUsineDashboardPage();
  }

  function renderStage() {
    if (!isStudioTab(atTab)) return;
    if ((atTab === "textures" || atTab === "animations") && !draft) {
      asmViewer?.destroy(); asmViewer = null; viewer?.destroy(); viewer = null; cmpView?.destroy(); cmpView = null;
      stageSig = `need-model:${atTab}:${a.versions.length}`;
      fill(stage, h("div.at-wait",
        icon(atTab === "textures" ? "palette" : "film", 30),
        h("strong", atTab === "textures" ? "Aucune pièce 3D à texturer pour l'instant" : "Aucune pièce 3D à animer pour l'instant"),
        h("span.muted.small", "Modélise d'abord les pièces dans l'onglet Modèle 3D ; tu peux déjà planifier ou créer des tickets avec le Chef ci-contre."),
        h("button.btn.small", { type: "button", onclick: () => switchTab("modele") }, icon("box", 13), "Aller à Modèle 3D")));
      return;
    }
    if (view === "assemblage") { renderAssemblyStage(); return; }
    const s = JSON.stringify([view, a.statut, selV, cmp, a.versions.map((v) => v.fichier)]);
    if (s === stageSig) return;
    stageSig = s;
    asmViewer?.destroy(); asmViewer = null; inspSig = "";
    if (!a.versions.length) {
      viewer?.destroy(); viewer = null; cmpView?.destroy(); cmpView = null;
      fill(stage, h("div.at-wait",
        a.statut === "preparation" ? [h("div.spinner"), h("strong", "Préparation de la copie de travail…"), h("span.muted.small", "L'usine crée un dossier de travail pour l'agent ; il démarre ensuite.")]
          : a.statut === "en_cours" ? [h("div.spinner"), h("strong", "L'agent prépare la première version…"), h("span.muted.small", "Tu peux déjà lui écrire à droite.")]
            : [icon("box", 30), h("strong", "Aucune version proposée.")]));
      return;
    }
    if (cmp) {
      viewer?.destroy(); viewer = null;
      cmpView?.destroy();
      const side = (n) => (n === 0
        ? { url: fileUrl(a.cible), label: "original", sub: a.cible }
        : (({ fichier, at }) => ({ url: fileUrl(fichier), label: `v${n}`, sub: fmtDateTime(at) }))(a.versions.find((v) => v.n === n)));
      const ext = extOf(a.versions.at(-1).fichier);
      const A = side(cmp.a), B = side(cmp.b);
      cmpView = (cmpStyle === "curseur" && sliderCompare(ext, A, B))
        || compareView(ext, { ...A, label: `A · ${A.label}` }, { ...B, label: `B · ${B.label}` });
      fill(stage, cmpView.el);
      return;
    }
    cmpView?.destroy(); cmpView = null;
    const v = a.versions.find((x) => x.n === selV);
    const vw = ensureViewer(extOf(v.fichier));
    if (!stage.contains(vw.el)) fill(stage, vw.el);
    const pv = a.versions.filter((x) => pieceOfV(x) === pieceOfV(v));
    vw.setLabel?.(`${hasPieces() ? `${pieceOfV(v)} · ` : ""}version ${v.n}${v.n === pv.at(-1).n ? " · la plus récente" : ""}`);
    vw.load(fileUrl(v.fichier));
  }

  function renderVersions() {
    const list = shownVersions();
    const inAsm = view === "assemblage";
    const hideFrise = (inAsm && !showVersions && !cmp) || atTab !== "modele";
    versions.hidden = hideFrise;
    if (hideFrise) { versSig = "hidden"; clear(versions); return; }
    const usedN = inAsm && pieceSel ? usedVersion(pieceSel)?.n : null;
    const s = JSON.stringify([selV, cmp, cmpStyle, a.statut, a.versions, a.cible, view, pieceSel, usedN, showVersions]);
    if (s === versSig) return;
    versSig = s;
    const n = list.length;
    // Avec un asset d'origine, on peut comparer n'importe quelle version à lui (« original », n = 0).
    const canCmp = !inAsm && (n >= 2 || (n >= 1 && a.cible));
    const cmpToggle = canCmp ? h("button.btn.small" + (cmp ? ".on" : ".ghost"), {
      type: "button", title: a.cible ? "Comparer une version à l'original ou à une autre version" : "Comparer deux versions",
      onclick: () => { cmp = cmp ? null : { a: a.cible ? 0 : list.at(-2).n, b: list.at(-1).n }; view = "version"; render(); },
    }, icon("compare", 13), cmp ? "Fin de la comparaison" : a.cible ? "Comparer à l'original" : "Comparer A/B") : null;
    const styleSeg = cmp ? h("div.seg", [["curseur", "Curseur"], ["cote", "Côte à côte"]].map(([k, l]) =>
      h("button" + (cmpStyle === k ? ".on" : ""), { type: "button", onclick: () => { cmpStyle = k; stageSig = ""; render(); } }, l))) : null;
    const ab = (k) => cmp ? h("span.ab",
      h("button" + (cmp.a === k ? ".on" : ""), { type: "button", title: "Mettre en A", onclick: (e) => { e.stopPropagation(); if (k !== cmp.b) { cmp.a = k; render(); } } }, "A"),
      h("button" + (cmp.b === k ? ".on" : ""), { type: "button", title: "Mettre en B", onclick: (e) => { e.stopPropagation(); if (k !== cmp.a) { cmp.b = k; render(); } } }, "B")) : null;
    const original = a.cible ? h("div.at-ver.orig" + (cmp && (cmp.a === 0 || cmp.b === 0) ? ".picked" : ""), {
      title: `Asset d'origine : ${a.cible}`,
      onclick: () => { if (!cmp) { cmp = { a: 0, b: selV ?? list.at(-1)?.n }; if (cmp.b == null) cmp = null; view = "version"; render(); } },
    },
      assetThumb(fileUrl(a.cible), extOf(a.cible), a.kind),
      h("div.at-ver-head", h("span.at-ver-n", "Original"), ab(0))) : null;
    fill(versions,
      h("div.section-head", h("h3", inAsm && pieceSel ? `Versions de « ${pieceSel} » ` : pieceSel ? `Versions de « ${pieceSel} » ` : "Versions ", h("span.muted", String(n))), h("span.spacer"),
        cmp ? h("span.muted.small", "Choisis A et B") : inAsm ? h("span.muted.small", pieceSel ? "Clique une version pour l'utiliser dans l'assemblage" : "Sélectionne une pièce pour choisir sa version") : n ? h("span.muted.small", "Clique une version pour l'afficher") : null, styleSeg, cmpToggle),
      h("div.at-frise", inAsm ? null : original, a.cible && !inAsm ? h("span.at-arrow", icon("chevron", 16)) : null,
        n ? list.map((v) => {
          const on = inAsm ? v.n === usedN : !cmp && v.n === selV;
          const lastOfPiece = v.n === a.versions.filter((x) => pieceOfV(x) === pieceOfV(v)).at(-1).n;
          const pick = () => {
            if (cmp) return;
            if (inAsm) { if (pieceSel && open()) { draft.versions[pieceSel] = v.n; if (lastOfPiece) delete draft.versions[pieceSel]; changed(true); } return; }
            selV = v.n; followLast = v.n === list.at(-1).n; render();
          };
          return h("div.at-ver" + (on ? ".on" : "") + (cmp && (cmp.a === v.n || cmp.b === v.n) ? ".picked" : ""), {
            role: "button", tabindex: "0", title: v.note,
            onclick: pick,
            onkeydown: (e) => { if (e.key === "Enter") pick(); },
          },
            assetThumb(fileUrl(v.fichier), extOf(v.fichier), a.kind, `${a.id}:${v.fichier}`),
            h("div.at-ver-head", h("span.at-ver-n", `v${v.n}`), hasPieces() && !pieceSel ? h("span.badge", pieceOfV(v)) : null,
              inAsm && on ? h("span.badge.accent", "assemblée") : lastOfPiece ? h("span.badge.accent", "dernière") : null,
              h("span.spacer"), ab(v.n) || h("span.muted.small", fmtAgo(v.at))),
            h("div.at-ver-note", v.note));
        }) : h("div.at-ver.pending", h("div.athumb", h("span.spinner")), h("div.at-ver-note.muted", a.statut === "preparation" || a.statut === "en_cours" ? "Première version en préparation…" : "Aucune version."))));
  }

  /* ---------- Pièces ---------- */

  const pieceOfV = (v) => v.piece || "principal";
  const pieces = () => [...new Set(a.versions.map(pieceOfV))];
  const hasPieces = () => pieces().length > 1 || !!a.assemblage;
  /** Un modèle 3D suffit pour l'onglet Assemblage (zones de couleur, textures), même d'une seule pièce. */
  const hasGlb = () => a.versions.some((v) => extOf(v.fichier) === ".glb");
  /** Versions montrées dans la frise : celles de la pièce choisie, sinon toutes. */
  const shownVersions = () => (pieceSel ? a.versions.filter((v) => pieceOfV(v) === pieceSel) : a.versions);
  /** Version d'une pièce utilisée dans l'assemblage (brouillon courant). */
  function usedVersion(piece) {
    const vs = a.versions.filter((v) => pieceOfV(v) === piece);
    const want = draft?.versions[piece];
    return vs.find((v) => v.n === want) ?? vs.at(-1);
  }

  function renderTabs() {
    const ps = pieces();
    const s = JSON.stringify([atTab, view, pieceSel, scope, ps, a.versions.length, !!a.assemblage, draft?.placements.map((p) => p.piece), draft?.animations?.length ?? 0, draft?.points?.length ?? 0, undoStack.length, redoStack.length, open(), showVersions, gizmoMode, shapeDraft?.gizmo ?? null, studioChatOpen]);
    if (s === tabsSig) return;
    tabsSig = s;
    const activeGizmo = shapeDraft ? shapeDraft.gizmo : gizmoMode;
    const domain = chefDomainOf(atTab);
    const chatToggle = h("button.btn.small" + (studioChatOpen ? ".on" : ".ghost"), {
      type: "button",
      title: `Afficher ou masquer la discussion avec le ${CHEF_META[domain].title}`,
      onclick: () => { studioChatOpen = !studioChatOpen; tabsSig = ""; headSig = ""; renderMain(); renderTopbar(); },
    }, icon("chat", 13), CHEF_META[domain].title);
    const undoBtns = view === "assemblage" && open() && draft ? [
      h("button.btn.ghost.small", { type: "button", disabled: !undoStack.length, title: "Annuler la dernière action (Ctrl+Z)", onclick: () => undo() }, icon("history", 13), "Annuler"),
      h("button.btn.ghost.small", { type: "button", disabled: !redoStack.length, title: "Rétablir l'action annulée (Ctrl+Y / Ctrl+Maj+Z)", onclick: () => redo() }, icon("refresh", 13), "Rétablir"),
    ] : null;
    if (atTab === "animations") {
      tabs.hidden = false;
      const animN = (draft?.animations ?? []).length;
      const ptN = (draft?.points ?? []).length;
      fill(tabs,
        h("span.at-tab.on", icon("film", 14), "Assemblage · Animations",
          animN || ptN ? h("span.muted.small", `${animN} clip${animN > 1 ? "s" : ""} · ${ptN} pt${ptN > 1 ? "s" : ""}`) : null),
        h("button.btn.ghost.small", {
          type: "button",
          title: "Parcourir et lire le code des exemples Three.js r187 (bibliothèque locale)",
          onclick: () => openThreeExamplesModal((ex) => {
            if (chatTextarea) {
              const cur = chatTextarea.value.trimEnd();
              const ref = `[Référence exemple Three.js : ${ex.id} — ${ex.title}]`;
              chatTextarea.value = cur ? `${cur}\n${ref}` : `${ref}\nDécris comment adapter cet exemple à notre modèle : `;
              chatTextarea.focus();
            }
          }),
        }, icon("code", 13), "Exemples Three.js"),
        h("span.spacer"),
        undoBtns,
        chatToggle);
      return;
    }
    if (!hasPieces() && !hasGlb()) {
      tabs.hidden = false;
      fill(tabs,
        a.versions.length ? h("button.at-tab" + (view === "version" ? ".on" : ""), {
          type: "button", onclick: () => { view = "version"; scope = null; stageSig = ""; renderMain(); },
        }, icon("box", 14), "Aperçu") : null,
        h("span.spacer"),
        chatToggle);
      return;
    }
    tabs.hidden = false;
    const placed = new Set((draft?.placements ?? []).map((p) => p.piece));
    fill(tabs,
      draft ? h("button.at-tab" + (view === "assemblage" && !scope ? ".on" : ""), {
        type: "button",
        title: atTab === "textures"
          ? "Vue d'ensemble : gérer les textures et matières par zone de couleur"
          : "Vue d'ensemble : placer, tourner et dimensionner l'assemblage complet",
        onclick: () => {
          stopAnim(true);
          view = "assemblage"; scope = null; cmp = null; clearShape(); clearMarker();
          pieceSel = primaryPl() ? draft?.placements.find((p) => p.id === primaryPl())?.piece ?? null : null;
          chatScope = { cible: "assemblage", piece: chatScope.piece ?? ps[0] ?? null };
          stageSig = ""; renderMain();
        },
      }, icon("layers", 14), hasPieces() ? "Assemblage" : "Textures et matières") : null,
      h("span.at-tabs-sep"),
      ps.map((p) => {
        const isGlb = a.versions.some((v) => pieceOfV(v) === p && extOf(v.fichier) === ".glb");
        const active = ((scope === p) || (view === "version" && pieceSel === p));
        return h("button.at-tab" + (active ? ".on" : ""), {
          type: "button", title: atTab === "textures" ? `Isoler « ${p} » pour régler ses matières` : `Isoler et modifier la pièce « ${p} »`,
          onclick: () => {
            stopAnim(true);
            clearShape(); clearMarker(); cmp = null; pieceSel = p; followLast = true;
            chatScope = { cible: "piece", piece: p };
            if (draft && isGlb) {
              view = "assemblage"; scope = p; selPls = []; zoneSel = null; texTarget = null;
              inspSig = "";
            } else {
              view = "version"; scope = null;
            }
            stageSig = ""; renderMain();
          },
        }, h("span", p), h("span.muted.small", String(a.versions.filter((v) => pieceOfV(v) === p).length)),
          a.assemblage && !placed.has(p) ? h("span.at-tab-dot", { title: "non placée" }) : null);
      }),
      h("span.spacer"),
      atTab === "modele" && view === "assemblage" && open() && draft ? [
        h("div.seg.at-gizmo-seg", [["translate", "Déplacer"], ["rotate", "Tourner"], ["scale", "Échelle"]].map(([m, l]) =>
          h("button" + (activeGizmo === m ? ".on" : ""), {
            type: "button", title: `Mode gizmo : ${l}`,
            onclick: () => {
              if (shapeDraft) {
                shapeDraft.gizmo = m;
                asmViewer?.updateShapeGhost(shapeDraft, m);
              } else {
                gizmoMode = m;
                asmViewer?.setGizmoMode(m);
              }
              tabsSig = "";
              renderTabs();
            },
          }, l))),
      ] : null,
      undoBtns,
      atTab === "modele" && view === "assemblage" ? h("button.btn.small" + (showVersions ? ".on" : ".ghost"), {
        type: "button", title: "Afficher/masquer l'historique des versions",
        onclick: () => { showVersions = !showVersions; tabsSig = ""; renderTabs(); renderVersions(); },
      }, icon("history", 13), `Versions (${shownVersions().length})`) : null,
      atTab === "modele" && view === "version" && pieceSel ? h("button.btn.ghost.small", { type: "button", onclick: () => { pieceSel = null; followLast = true; stageSig = ""; renderMain(); } }, "Toutes les versions") : null,
      chatToggle);
  }

  /* ---------- Mini-usine de l'atelier (« usine dans la factory ») ---------- */

  const AT_PHASES = ["preparation", "travail", "controles", "relecture", "integration"];
  const AT_PHASE_LABELS = { preparation: "Prép.", travail: "Ouvrier", controles: "Contrôles", relecture: "Relecture", integration: "Intégr." };

  function taskPhaseBar(task) {
    const failed = task.status === "bloque" || task.phase === "echec";
    const at = failed ? (task.failedPhase || task.phase) : task.phase;
    const idx = task.phase === "fini" ? AT_PHASES.length : AT_PHASES.indexOf(at);
    const times = task.phaseTimes || {};
    return h("div.at-task-phases", AT_PHASES.map((p, i) => {
      let st = i < idx ? "done" : i === idx ? "current" : "todo";
      if (failed && i === idx) st = "fail";
      const start = times[p];
      const nextStart = AT_PHASES.slice(i + 1).map((q) => times[q]).find((x) => x !== undefined);
      const end = nextStart ?? (i === idx ? (task.endedAt ?? Date.now()) : undefined);
      const dur = start !== undefined && end !== undefined ? ` · ${fmtDur(Math.max(0, end - start))}` : "";
      return h("div.seg." + st, { title: AT_PHASE_LABELS[p] + dur }, AT_PHASE_LABELS[p]);
    }));
  }

  function gatesChips(gates) {
    if (!gates?.length) return null;
    return h("div.at-gates", gates.map((g) => h("span.at-gate." + (g.ok ? "ok" : "ko"), {
      title: `${g.name}${g.detail ? ` — ${g.detail}` : ""} (${fmtDur(g.durationMs)})`,
    }, g.ok ? "✔ " : "✘ ", g.name, g.durationMs >= 100 ? h("span.muted", ` ${fmtDur(g.durationMs)}`) : null)));
  }

  async function rollbackToSnapshot(snapId) {
    clearTimeout(saveTimer);
    a = await api.atelierSnapshotRestore(id, snapId);
    dirty = false; draftRev = -1; undoStack = []; redoStack = []; lastSnap = null;
    selPls = []; clearShape(); clearMarker(); stopAnim(true);
    stageSig = ""; tabsSig = ""; inspSig = ""; versSig = "";
    render();
    toast("État complet restauré (sauvegarde auto créée avant rollback)", "ok");
  }

  function milestoneOptions(includeExisting = []) {
    const usine = a?.usine ?? {};
    const curCyc = usine.cycle ?? 1;
    const fromUsine = (usine.milestones ?? []).map((m) => ({ id: m.id, title: m.title, cycle: m.cycle ?? curCyc, status: m.status }));
    const fromConc = (usine.conception?.jalons ?? []).map((j) => ({ id: j.id, title: j.title, cycle: curCyc, status: "conception" }));
    const seen = new Set();
    const out = [];
    for (const item of [...fromUsine, ...fromConc]) {
      if (!item.id || seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
    for (const idExtra of includeExisting) {
      if (idExtra && !seen.has(idExtra)) {
        seen.add(idExtra);
        out.push({ id: idExtra, title: idExtra, cycle: curCyc, status: "" });
      }
    }
    return out;
  }

  function openNewTaskModal() {
    const typeSel = h("select", { value: "piece" }, AT_TYPES.map(([k, l]) => h("option", { value: k }, l)));
    const titre = h("input", { type: "text", placeholder: "ex. Modéliser la verrière du cockpit" });
    const pieceListId = `at-pieces-${id}`;
    const pieceInp = h("input", { type: "text", list: pieceListId, value: pieceSel || "", placeholder: "ex. verriere, aile, propulseur (ou assemblage)" });
    const dl = h("datalist", { id: pieceListId }, pieces().map((p) => h("option", { value: p })));
    const dimInp = h("input", { type: "text", placeholder: "ex. 4 × 1.2 × 0.3 m" });
    const colInp = colorPicker({ value: "", allowEmpty: true, title: "Couleur unie de la pièce" });
    const msOpts = milestoneOptions();
    const msSel = h("select", { value: "" },
      h("option", { value: "" }, "Automatique (jalon en cours)"),
      msOpts.map((m) => h("option", { value: m.id }, `${m.id} · ${m.title}`)));
    const desc = h("textarea", { rows: "4", placeholder: "Forme attendue, dimensions en mètres, couleur unie distincte, raccords avec les autres pièces…" });
    const crit = h("textarea", { rows: "3", placeholder: "Un critère par ligne (ex. Épouse le haut de la coque sans morceau flottant)" });
    const prio = h("select", { value: "2" },
      h("option", { value: "1" }, "1 — Urgent"),
      h("option", { value: "2" }, "2 — Normal"),
      h("option", { value: "3" }, "3 — Bas"));
    const deps = h("input", { type: "text", placeholder: "ex. AT-1, AT-2 (optionnel)" });
    const stat = h("select", { value: "pret" },
      h("option", { value: "pret" }, "Prêt (part dès qu'un ouvrier est libre)"),
      h("option", { value: "brouillon" }, "Brouillon"));
    const form = h("div.ticket-form",
      dl,
      h("div.at-usine-form-3",
        h("label.field", h("span.field-label", "Type"), typeSel),
        h("label.field", h("span.field-label", "Titre"), titre),
        h("label.field", h("span.field-label", "Pièce cible"), pieceInp)),
      h("div.at-usine-form-3",
        h("label.field", h("span.field-label", "Jalon"), msSel),
        h("label.field", h("span.field-label", "Dimensions"), dimInp),
        h("label.field", h("span.field-label", "Couleur unie"), colInp)),
      h("label.field", h("span.field-label", "Description pour l'ouvrier"), desc),
      h("label.field", h("span.field-label", "Critères de relecture (un par ligne)"), crit),
      h("div.at-usine-form-3",
        h("label.field", h("span.field-label", "Priorité"), prio),
        h("label.field", h("span.field-label", "Dépendances"), deps),
        h("label.field", h("span.field-label", "Statut initial"), stat)));
    modal({
      title: "Nouveau ticket d'asset",
      wide: true,
      body: form,
      actions: [
        { label: "Annuler", onClick: (c) => c() },
        {
          label: "Créer le ticket",
          kind: "primary",
          onClick: async (close) => {
            const tp = typeSel.value;
            const pc = pieceInp.value.trim() || (tp === "assemblage" || tp === "animation" || tp === "test_humain" ? "assemblage" : "");
            if (!titre.value.trim() || !pc) {
              toast("Titre et pièce obligatoires", "error");
              return;
            }
            try {
              a = await api.atelierTaskCreate(id, {
                titre: titre.value.trim(),
                type: tp,
                piece: pc,
                ...(msSel.value ? { milestone: msSel.value } : {}),
                ...(dimInp.value.trim() ? { dimensions: dimInp.value.trim() } : {}),
                ...(colInp.value.trim() ? { couleur: colInp.value.trim() } : {}),
                description: desc.value.trim() || titre.value.trim(),
                criteres: crit.value.split("\n").map((x) => x.trim()).filter(Boolean),
                dependances: deps.value.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean),
                priorite: Number(prio.value),
                statut: stat.value,
              });
              close();
              toast("Ticket créé dans la factory d'assets", "ok");
              stageSig = ""; kbSig = "";
              render();
            } catch (e) {
              toast(e.message, "error");
            }
          },
        },
      ],
    });
  }

  function openElementModal(existing = null, index = -1) {
    const conc = a.usine?.conception ?? {};
    const allElems = conc.elements ?? [];
    const pieceInp = h("input", { type: "text", value: existing?.piece ?? "", placeholder: "ex. coque, aile, propulseur, verriere" });
    const titreInp = h("input", { type: "text", value: existing?.titre ?? "", placeholder: "ex. Modéliser la coque principale" });
    const dimInp = h("input", { type: "text", value: existing?.dimensions ?? "", placeholder: "ex. 10 × 2.4 × 1.8 m" });
    const colInp = colorPicker({ value: existing?.couleur ?? "", allowEmpty: true, title: "Couleur unie de la pièce" });
    const prioSel = h("select", { value: String(existing?.priorite ?? 2) },
      h("option", { value: "1" }, "1 — Urgent"),
      h("option", { value: "2" }, "2 — Normal"),
      h("option", { value: "3" }, "3 — Bas"));
    const msListId = `at-elem-ms-${id}`;
    const jalonDl = h("datalist", { id: msListId }, milestoneOptions(existing?.jalon ? [existing.jalon] : []).map((m) =>
      h("option", { value: m.id }, `${m.id} · ${m.title}`)));
    const jalonInp = h("input", { type: "text", list: msListId, value: existing?.jalon ?? "", placeholder: "ex. J1, J2 (vide = auto)" });
    const depsInp = h("input", { type: "text", value: (existing?.dependances ?? []).join(", "), placeholder: "ex. coque (pièces préalables)" });
    const descInp = h("textarea", { rows: "4", placeholder: "Forme attendue, proportions, points de raccord avec les pièces voisines…" }, existing?.description ?? "");
    const critInp = h("textarea", { rows: "3", placeholder: "Un critère par ligne (ex. Symétrique selon l'axe X)" }, (existing?.criteres ?? []).join("\n"));

    const form = h("div.ticket-form",
      jalonDl,
      h("div.at-usine-form-row",
        h("label.field", h("span.field-label", "Titre de l'élément"), titreInp),
        h("label.field", h("span.field-label", "Nom de pièce"), pieceInp)),
      h("div.at-usine-form-3",
        h("label.field", h("span.field-label", "Dimensions"), dimInp),
        h("label.field", h("span.field-label", "Couleur unie"), colInp),
        h("label.field", h("span.field-label", "Priorité"), prioSel)),
      h("div.at-usine-form-row",
        h("label.field", h("span.field-label", "Jalon (J1, J2…)"), jalonInp),
        h("label.field", h("span.field-label", "Dépendances (noms de pièces)"), depsInp)),
      h("label.field", h("span.field-label", "Description pour l'ouvrier"), descInp),
      h("label.field", h("span.field-label", "Critères de relecture (un par ligne)"), critInp));

    modal({
      title: existing ? `Modifier l'élément « ${existing.piece} »` : "Ajouter un élément à la conception",
      wide: true,
      body: form,
      actions: [
        { label: "Annuler", onClick: (c) => c() },
        {
          label: existing ? "Enregistrer l'élément" : "Ajouter au découpage",
          kind: "primary",
          onClick: async (close) => {
            const piece = pieceInp.value.trim();
            const titre = titreInp.value.trim();
            if (!piece || !titre) { toast("Nom de pièce et titre obligatoires", "error"); return; }
            const jalonVal = jalonInp.value.trim().toUpperCase();
            const nextItem = {
              piece,
              titre,
              description: descInp.value.trim() || titre,
              ...(jalonVal ? { jalon: jalonVal } : {}),
              ...(dimInp.value.trim() ? { dimensions: dimInp.value.trim() } : {}),
              ...(colInp.value.trim() ? { couleur: colInp.value.trim() } : {}),
              criteres: critInp.value.split("\n").map((x) => x.trim()).filter(Boolean),
              dependances: depsInp.value.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean),
              priorite: Number(prioSel.value),
            };
            const nextElems = [...allElems];
            if (index >= 0) nextElems[index] = nextItem;
            else nextElems.push(nextItem);
            try {
              a = await api.atelierConceptionPut(id, {
                elements: nextElems,
              });
              close();
              stageSig = "";
              render();
              toast(existing ? "Élément mis à jour" : "Élément ajouté au découpage", "ok");
            } catch (e) {
              toast(e.message, "error");
            }
          },
        },
      ],
    });
  }

  function openNewCycleModal() {
    const usine = a.usine ?? {};
    const curCycle = usine.cycle ?? 1;
    const nextCycle = curCycle + 1;
    const ta = h("textarea", {
      rows: "4",
      placeholder: "Que veux-tu ajouter ou modifier dans ce nouveau cycle ? (nouvelles pièces, retouches, nouvelles textures, nouvelles animations, points d'attache…)",
    });
    const cycles = usine.cycles ?? [];
    const launch = async (close) => {
      const intent = ta.value.trim();
      if (!intent) { ta.focus(); toast("Décris l'objectif du nouveau cycle.", "error"); return; }
      try {
        a = await api.atelierNewCycle(id, intent);
        close();
        headSig = ""; stageSig = "";
        switchTab("conception");
        toast(`Cycle ${nextCycle} ouvert — le Pilote d'atelier prend la suite`, "ok");
      } catch (e) {
        toast(isMissingRoute(e) ? `Nouveau cycle atelier ${RESTART_HINT}.` : e.message, "error");
      }
    };
    modal({
      title: `Nouveau cycle — ${a.titre} · Cycle ${nextCycle}`,
      body: h("div.ticket-form",
        h("p.muted.small",
          "Ouvre un nouveau cycle de conception dans l'atelier. Un snapshot de sécurité est pris automatiquement et tout l'existant (pièces, placements, textures, animations, snapshots) est conservé." +
          (a.statut === "valide" ? " L'atelier validé sera réouvert avec son worktree." : "")),
        h("label.field", h("span.field-label", `Objectif du cycle ${nextCycle}`), ta),
        cycles.length ? h("div.at-cycle-strip", cycles.map((cy) =>
          h("div.at-cycle-pill",
            h("strong", `Cycle ${cy.n}`),
            cy.ticketId ? h("a.link.small", { href: `#/ticket/${cy.ticketId}`, onclick: () => {} }, cy.ticketId) : null,
            h("span.muted.small", cy.intent || "")))) : null),
      actions: [
        { label: "Annuler", onClick: (c) => c() },
        { label: `Lancer le cycle ${nextCycle}`, kind: "primary", onClick: launch },
      ],
    });
  }

  function renderDebriefCard() {
    const db = a.debrief;
    if (!db) return null;
    const anims = db.animations ?? [];
    const pts = db.points ?? [];
    return h("section.at-debrief-card",
      h("div.at-conc-head",
        icon("send", 15),
        h("strong", `Débrief d'intégration transmis au Pilote principal (Cycle ${db.cycle ?? 1})`),
        db.ticketId ? h("a.btn.small.ghost", { href: `#/ticket/${db.ticketId}` }, `${db.ticketId} →`) : null,
        h("span.spacer"),
        h("span.badge." + (db.sentToMainPilotAt ? "ok" : "warn"),
          db.sentToMainPilotAt ? `Transmis · ${fmtAgo(db.sentToMainPilotAt)}` : "En attente de production")),
      h("div.at-debrief-chips",
        anims.length
          ? anims.map((an) => h("span.badge.accent", { title: an.declencheur || "" }, `${an.nom} · ${an.mode} · ${an.duree}s`))
          : h("span.badge", "Aucune animation"),
        pts.map((pt) => h("span.badge", `Point : ${pt.id}`))),
      db.pilotSummary
        ? h("details.at-fold", { open: true },
            h("summary", "Résumé du Pilote d'atelier pour le Pilote principal"),
            h("div.at-fold-body", md(db.pilotSummary)))
        : null);
  }

  function openTaskModal(taskId) {
    openTicketId = taskId;
    if (atTab !== "tickets") switchTab("tickets");
    else { syncUrl(); renderTicketDrawer(); }
  }

  function renderTicketDrawer() {
    if (atTab !== "tickets" || !openTicketId) {
      drawer.hidden = true;
      drawerBackdrop.hidden = true;
      return;
    }
    const task = (a.usine?.tasks ?? []).find((t) => t.id === openTicketId);
    if (!task) { closeDrawer(); return; }
    drawer.hidden = false;
    drawerBackdrop.hidden = false;

    const busyIn = (el) => el && el.contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
    if (busyIn(drawer)) return;

    const st = normTaskStatus(task.status);
    const sigNow = JSON.stringify([task, drawerTab, open(), a?.usine?.tasks?.map((x) => [x.id, x.status]), editingTaskId === task.id]);
    if (sigNow === drawerSig && drawer.firstChild) return;
    drawerSig = sigNow;

    const lk = AT_IN_FACTORY.includes(st) || !open();
    const runs = [...(task.runs ?? [])].reverse();
    const allTasks = a.usine?.tasks ?? [];
    const blockedBy = (task.depends ?? []).filter((d) => {
      const dt = allTasks.find((x) => x.id === d);
      return dt && normTaskStatus(dt.status) !== "termine";
    });
    const patchTask = async (patch) => {
      try {
        a = await api.atelierTaskPatch(id, task.id, patch);
        drawerSig = ""; stageSig = ""; kbSig = ""; render();
        toast("Enregistré", "ok");
      } catch (e) { toast(e.message, "error"); drawerSig = ""; renderTicketDrawer(); }
    };
    const runAction = async (action, label, needNote = false, placeholder = "") => {
      let note = null;
      if (needNote) {
        note = await new Promise((resolve) => {
          const ta = h("textarea", { rows: "5", placeholder });
          modal({
            title: `${label} · ${task.id}`,
            body: h("div.ticket-form", ta),
            actions: [
              { label: "Annuler", onClick: (c) => { c(); resolve(null); } },
              { label, kind: action === "refuser" ? "danger" : "primary", onClick: (c) => { const v = ta.value.trim(); if (!v && action === "refuser") { ta.focus(); return; } c(); resolve(v); } },
            ],
          });
        });
        if (note === null) return;
      }
      try {
        a = await api.atelierTaskAction(id, task.id, action, note);
        drawerSig = ""; stageSig = ""; kbSig = ""; render();
        toast(`${task.id} : ${label}`, "ok");
      } catch (e) { toast(e.message, "error"); }
    };

    const sel = (key, value, options, conv = (v) => v) => h("select", {
      value: value ?? "", disabled: lk && key !== "priorite",
      onchange: (e) => patchTask({ [key]: conv(e.target.value) }),
    }, options.map(([v, l]) => h("option", { value: v }, l)));
    const inp = (key, value, conv, ph) => h("input", {
      type: "text", value: value ?? "", disabled: lk, placeholder: ph,
      onchange: (e) => patchTask({ [key]: conv(e.target.value) }),
    });
    const f = (label, el) => h("label.field", h("span.field-label", label), el);

    const tpHead = h("div.tp-head",
      h("div.tp-title-row",
        h("span.tid.big", task.id),
        atStatusPill(st),
        h("span.pill.type", { dataset: { type: task.type ?? "piece" } }, AT_TYPE_LABEL[task.type ?? "piece"] || task.type),
        AT_IN_FACTORY.includes(st) ? h("span.badge.running", `dans la factory · essai ${task.attempts}/${task.maxAttempts}`) : null,
        task.producedVersion ? h("span.badge.ok", `→ v${task.producedVersion}`) : null,
        task.snapshotId ? h("span.badge.accent", task.snapshotId) : null,
        h("span.spacer"),
        h("span.muted.small", `créé par ${task.createdBy}${task.sourceDemandId ? ` (${task.sourceDemandId})` : ""} · modifié ${fmtAgo(task.updatedAt)}`),
        h("button.icon-btn", { type: "button", title: "Fermer (Échap)", onclick: closeDrawer }, icon("x", 18))),
      h("input.title-input", {
        value: task.title, disabled: lk, title: "Titre",
        onchange: (e) => { const v = e.target.value.trim(); if (v) patchTask({ titre: v }); },
        onkeydown: (e) => { if (e.key === "Enter") e.target.blur(); },
      }));

    const tpFields = h("div.tp-fields",
      AT_IN_FACTORY.includes(st) ? h("div.note", "Ce ticket est en cours dans la factory d'assets : seule la priorité est modifiable. Utilisez « Arrêter » pour reprendre la main.") : null,
      h("div.grid4",
        f("Statut", sel("status", st, AT_STATUSES.map((s) => [s.id, s.label]))),
        f("Type", sel("type", task.type ?? "piece", AT_TYPES)),
        f("Pièce", inp("piece", task.piece, (v) => v.trim(), "coque, aile…")),
        f("Priorité", sel("priorite", String(task.priority ?? 2), [["1", "1 · urgente"], ["2", "2 · normale"], ["3", "3 · basse"]], Number))),
      h("div.grid4",
        f("Jalon", sel("milestone", task.milestone ?? "", [["", "Aucun"], ...milestoneOptions(task.milestone ? [task.milestone] : []).map((m) => [m.id, `${m.id} · ${m.title}`])])),
        f("Dépendances", inp("dependances", (task.depends ?? []).join(", "), splitList, "AT-1, AT-2")),
        f("Dimensions", inp("dimensions", task.dimensions ?? "", (v) => v.trim(), "4 × 1.2 × 0.3 m")),
        f("Couleur unie", colorPicker({
          value: task.couleur ?? "", allowEmpty: true, disabled: lk, title: "Couleur unie",
          onChange: (hex) => patchTask({ couleur: hex || "" }),
        }))),
      f("Réflexion", sel("thinking", task.thinking ?? "", [["", "Par défaut"], ["low", "Faible"], ["medium", "Moyenne"], ["high", "Élevée"]], (v) => v || null)),
      blockedBy.length ? h("div.card-blocked", "Bloqué par ", blockedBy.map((d, i) => [i ? ", " : "", h("a.link", {
        href: `#/atelier/${id}?tab=tickets&ticket=${d}`,
        onclick: (e) => { e.preventDefault(); openTicketId = d; drawerSig = ""; syncUrl(); renderTicketDrawer(); },
      }, d)])) : null,
      task.apercu ? h("div.at-task-det-sec", h("span.field-label", "Aperçu rendu"),
        h("img.at-task-det-img", { src: fileUrl(task.apercu), alt: task.id, onclick: () => lightbox(fileUrl(task.apercu)) })) : null,
      task.error ? h("div.error-box", h("strong", "Erreur : "), task.error) : null,
      task.feedback ? h("div.note.small", h("strong", "Dernier retour : "), task.feedback) : null,
      h("div.muted.small", `Créé le ${fmtDateTime(task.createdAt)} · mis à jour le ${fmtDateTime(task.updatedAt)} · ${task.attempts}/${task.maxAttempts} tentative(s)`));

    const sheetSection = h("section.tp-section.test-sheet", { hidden: st !== "test_humain" });
    if (st === "test_humain") {
      mountAtelierTestSheet(sheetSection, {
        atelierId: id,
        getTask: () => (a?.usine?.tasks ?? []).find((x) => x.id === task.id) || task,
        onAction: async (action, reportText, media = []) => {
          a = await api.atelierTaskAction(id, task.id, action, reportText, media);
          drawerSig = ""; stageSig = ""; kbSig = ""; render();
          toast(action === "refuser" ? "Retours envoyés au pilote d'assets" : `${task.id} validé`, "ok");
        },
        onPreview: () => {
          closeDrawer();
          switchTab(task.type === "animation" ? "animations" : task.type === "texture" ? "textures" : "modele");
        },
      });
    }

    const btns = [];
    if (open()) {
      if (AT_IN_FACTORY.includes(st)) btns.push(h("button.btn.warn", { type: "button", onclick: () => runAction("arreter", "Arrêter") }, "Arrêter"));
      if (st === "test_humain") {
        btns.push(h("button.btn.primary", { type: "button", onclick: () => sheetSection.scrollIntoView({ behavior: "smooth", block: "start" }) }, "Feuille de test ↓"));
      }
      if (["bloque", "abandonne", "termine", "test_humain"].includes(st)) {
        btns.push(h("button.btn", { type: "button", onclick: () => runAction("relancer", "Relancer") }, icon("refresh", 14), "Relancer"));
      }
      if (st === "bloque" || st === "brouillon") {
        btns.push(h("button.btn", {
          type: "button",
          onclick: () => runAction("chef", "Remonter au pilote d'assets", true, "Consigne pour le pilote d'assets (ex. ajuster le périmètre, redécouper, corriger un critère)…"),
        }, icon("chat", 14), "Remonter au pilote"));
      }
      if (st === "termine" && task.snapshotId) {
        btns.push(h("button.btn.ghost", { type: "button", onclick: () => rollbackToSnapshot(task.snapshotId) }, icon("history", 14), `Rollback (${task.snapshotId})`));
      }
      if (!["termine", "abandonne", ...AT_IN_FACTORY].includes(st)) {
        btns.push(h("button.btn.ghost", { type: "button", onclick: () => runAction("abandonner", "Abandonner") }, "Abandonner"));
      }
      if (!AT_IN_FACTORY.includes(st)) {
        btns.push(h("button.btn.danger.ghost", {
          type: "button",
          onclick: async () => {
            a = await api.atelierTaskDelete(id, task.id);
            closeDrawer(); stageSig = ""; kbSig = ""; render();
          },
        }, icon("trash", 14), "Supprimer"));
      }
    }

    let bodySection;
    if (editingTaskId === task.id && !lk) {
      const descTa = h("textarea.mono.body-edit", { rows: "8", value: task.description ?? "" });
      const critTa = h("textarea.mono", { rows: "5", placeholder: "Un critère par ligne…", value: (task.criteres ?? []).join("\n") });
      const saveBody = async () => {
        editingTaskId = null;
        await patchTask({ description: descTa.value, criteres: splitLines(critTa.value) });
      };
      const onKey = (e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) saveBody();
        if (e.key === "Escape") { e.stopPropagation(); editingTaskId = null; drawerSig = ""; renderTicketDrawer(); }
      };
      descTa.addEventListener("keydown", onKey);
      critTa.addEventListener("keydown", onKey);
      bodySection = h("section.tp-section",
        h("div.section-head", h("h3", "Description"), h("span.muted.small", "Ctrl+Entrée pour enregistrer, Échap pour annuler"), h("span.spacer"),
          h("button.btn.small", { type: "button", onclick: () => { editingTaskId = null; drawerSig = ""; renderTicketDrawer(); } }, "Annuler"),
          h("button.btn.small.primary", { type: "button", onclick: saveBody }, "Enregistrer")),
        f("Objectif", descTa),
        f("Critères d'acceptation (un par ligne)", critTa));
    } else {
      const mdBody = [
        task.description?.trim() ? `## Objectif\n${task.description.trim()}` : "",
        task.criteres?.length ? `## Critères d'acceptation\n${task.criteres.map((c) => `- ${c}`).join("\n")}` : "",
      ].filter(Boolean).join("\n\n");
      bodySection = h("section.tp-section",
        h("div.section-head", h("h3", "Description"), h("span.spacer"),
          h("button.btn.small", { type: "button", disabled: lk, onclick: () => { editingTaskId = task.id; drawerSig = ""; renderTicketDrawer(); } }, "Éditer")),
        mdBody ? md(mdBody) : h("div.empty", "Corps vide."));
    }

    drawerAtt?.destroy();
    drawerAtt = imageAttacher("at-ticket", { allowVideoCapture: true, recordLabel: "" });
    const commentTa = h("textarea", { rows: "2", disabled: !open(), placeholder: "Commentaire pour le pilote d'assets — images/vidéos : 📎, 🎥, glisser-déposer ou Ctrl+V (Ctrl+Entrée pour envoyer)…" });
    const sendComment = async () => {
      const txt = commentTa.value.trim();
      const media = drawerAtt.paths();
      if (!txt && !media.length) { commentTa.focus(); return; }
      const full = media.length ? `${txt || "(voir les médias joints)"}\n\nMédias joints : ${media.join(", ")}` : txt;
      try {
        a = await api.atelierTaskComment(id, task.id, full, media);
        commentTa.value = "";
        drawerAtt.clear();
        drawerSig = ""; stageSig = ""; render();
        toast("Commentaire transmis au pilote d'assets", "ok");
      } catch (e) { toast(e.message, "error"); }
    };
    commentTa.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) sendComment(); });
    const commentForm = h("div.comment-wrap",
      drawerAtt.thumbs,
      h("div.comment-form",
        drawerAtt.button,
        drawerAtt.recordButton,
        commentTa,
        h("button.btn.primary", { type: "button", disabled: !open(), onclick: sendComment }, "Commenter")));
    if (open()) drawerAtt.bind(commentForm);

    const tabContent = drawerTab === "runs"
      ? (runs.length ? h("div.runs", runs.map((r) => {
          const running = r.status === "running";
          return h("section.run-card.run-" + r.status,
            h("div.run-head",
              h("strong", `Tentative ${r.attempt}`),
              h("span.badge.run-" + r.status, RUN_STATUS[r.status] || r.status),
              h("span.muted", AT_PHASE_LABELS[r.phase] || r.phase),
              r.producedVersion ? h("span.badge.ok", `v${r.producedVersion}`) : null,
              r.snapshotId ? h("span.badge.accent", r.snapshotId) : null,
              h("span.spacer"),
              h("span.muted", fmtDateTime(r.startedAt), " · "),
              h("span.mono", running ? { dataset: { since: String(r.startedAt) } } : {}, fmtDur((r.endedAt ?? Date.now()) - r.startedAt))),
            phaseBar(r, true),
            h("div.run-meta",
              r.workerConversationId ? h("a.link", { href: `#/conversation/${r.workerConversationId}` }, "Conversation de l'ouvrier") : h("span.muted", "Ouvrier (pas encore)"),
              r.review?.conversationId ? h("a.link", { href: `#/conversation/${r.review.conversationId}` }, "Conversation du valideur") : null),
            r.error ? h("div.error-box", h("strong", "Échec : "), r.error) : null,
            r.apercu ? h("div.thumbs", h("img.thumb", { src: fileUrl(r.apercu), alt: task.id, onclick: () => lightbox(fileUrl(r.apercu)) })) : null,
            r.validationCaptures?.length ? h("div.block",
              h("h4", `Captures multi-angles & vidéos (${r.validationCaptures.length})`),
              h("div.at-val-grid", r.validationCaptures.map((vc) => {
                const url = fileUrl(vc.path);
                const isVid = /\.(mp4|webm)(\?|$|#)/i.test(vc.path);
                return h("div.at-val-item",
                  isVid
                    ? h("video.at-val-video", { src: url, controls: true, muted: true, loop: true, playsInline: true, title: vc.label })
                    : h("img", { src: url, alt: vc.label, title: vc.label, onclick: () => lightbox(url) }),
                  h("span.mono.muted", vc.label));
              }))) : null,
            r.gates?.length ? h("div.block", h("h4", "Contrôles"), gatesChips(r.gates)) : null,
            r.review ? h("div.block",
              h("h4", "Relecture ", h("span.badge." + (r.review.verdict === "accepte" ? "run-ok" : r.review.verdict === "correction" ? "warn" : "run-ko"), r.review.verdict || r.review.status)),
              r.review.summary ? h("div.review-summary", r.review.summary) : null,
              r.review.points?.length ? h("ul.points", r.review.points.map((p) => h("li",
                h("span.mark." + (p.ok ? "ok" : p.bloquant ? "block" : "ko"), p.ok ? "OK" : p.bloquant ? "BLOQUANT" : "KO"),
                h("div.ptext", h("span", p.texte), p.fichier ? h("div.mono.muted.pfile", p.fichier) : null)))) : null) : null);
        })) : h("div.empty", "Ce ticket n'est pas encore passé dans la factory d'assets."))
      : drawerTab === "agents"
        ? (runs.length ? h("div.agents", runs.map((r) => h("section.block",
            h("h4", `Tentative ${r.attempt} `, h("span.badge.run-" + r.status, RUN_STATUS[r.status] || r.status)),
            h("ul.agent-list",
              h("li", h("span.role", `Ouvrier (${AT_TYPE_LABEL[task.type ?? "piece"] || task.type})`),
                r.workerConversationId ? h("a.link", { href: `#/conversation/${r.workerConversationId}` }, `conversation #${r.workerConversationId}`) : h("span.muted", "en attente")),
              r.review ? h("li", h("span.role", "Valideur visuel"),
                r.review.conversationId ? h("a.link", { href: `#/conversation/${r.review.conversationId}` }, `conversation #${r.review.conversationId}`) : h("span.muted", "—"),
                h("span.muted", r.review.verdict || r.review.status)) : null)))) : h("div.empty", "Aucun agent n'a encore travaillé sur ce ticket."))
        : (task.journal?.length ? h("ul.history", [...task.journal].reverse().map((j) =>
            h("li", h("span.mono.muted", fmtDateTime(j.at)), h("span.badge", j.by), h("span", j.text))))
            : h("div.empty", "Aucune entrée dans l'historique."));

    const tabBar = h("nav.subtabs",
      [["runs", "Runs", runs.length], ["agents", "Agents", runs.length], ["journal", "Historique", task.journal?.length ?? 0]].map(([k, lbl, cnt]) =>
        h("button.subtab" + (drawerTab === k ? ".active" : ""), {
          type: "button",
          onclick: () => { drawerTab = k; drawerSig = ""; renderTicketDrawer(); },
        }, lbl, cnt ? h("span.count", String(cnt)) : null)));

    fill(drawer, h("div.ticket-panel",
      tpHead,
      h("div.tp-scroll",
        tpFields,
        btns.length ? h("div.tp-actions", btns) : null,
        sheetSection,
        bodySection,
        h("section.tp-section", commentForm),
        h("section.tp-section", tabBar, tabContent))));
  }

  function renderSnapshotsBody(target, { onRestored = null } = {}) {
    let busy = false;
    function draw() {
      const snaps = [...(a.snapshots ?? [])].reverse();
      const labelInp = h("input", { type: "text", placeholder: "Nom du snapshot (ex. Avant retouche ailes)…", disabled: busy || !open() });
      const createBtn = h("button.btn.primary", {
        type: "button",
        disabled: busy || !open() || !a.versions.length,
        onclick: async () => {
          busy = true;
          draw();
          try {
            if (dirty || saving) { clearTimeout(saveTimer); await save(); }
            a = await api.atelierSnapshotCreate(id, labelInp.value.trim());
            toast("Snapshot complet enregistré", "ok");
            stageSig = "";
            render();
            draw();
          } catch (e) {
            toast(isMissingRoute(e) ? `Les snapshots seront ${RESTART_HINT}.` : e.message, "error");
          } finally {
            busy = false;
            draw();
          }
        },
      }, icon("save", 14), "Sauvegarder l'état actuel");

      fill(target,
        open() ? h("div.at-snap-create", labelInp, createBtn) : null,
        h("p.muted.small", "Chaque snapshot fige l'état complet (versions des pièces, placements, matériaux/textures, animations et points d'attache). Un snapshot automatique est pris après chaque intégration et fin de tour."),
        snaps.length
          ? h("div.at-snap-list", snaps.map((sn) => {
            const isCur = !!a.currentFingerprint && sn.fingerprint === a.currentFingerprint;
            const r = sn.resume || {};
            const chips = [
              r.pieces ? `${r.pieces} ${r.pieces > 1 ? "pièces" : "pièce"}` : null,
              r.textures ? `${r.textures} ${r.textures > 1 ? "textures" : "texture"}` : null,
              r.animations ? `${r.animations} anim.` : null,
              r.points ? `${r.points} pts` : null,
            ].filter(Boolean);
            return h("div.at-snap-card" + (isCur ? ".current" : ""),
              sn.apercu
                ? h("img.at-snap-thumb", { src: fileUrl(sn.apercu), alt: sn.label, title: "Agrandir l'aperçu", onclick: () => lightbox(fileUrl(sn.apercu)) })
                : h("div.at-snap-thumb.empty", icon("box", 22)),
              h("div.at-snap-body",
                h("div.at-snap-head",
                  h("span.mono.muted.small", sn.id),
                  h("strong", sn.label),
                  h("span.badge" + (sn.source === "manuel" ? ".accent" : ""), sn.source === "manuel" ? "Manuel" : "Auto"),
                  isCur ? h("span.badge.ok", "Actuel") : null),
                h("div.at-snap-meta.muted.small", `${fmtAgo(sn.at)} · ${fmtDateTime(sn.at)}`),
                chips.length ? h("div.at-snap-chips", chips.map((c) => h("span.badge", c))) : null),
              h("div.at-snap-actions",
                open() ? h("button.btn.small" + (isCur ? ".ghost" : ".primary"), {
                  type: "button",
                  disabled: busy || isCur,
                  title: isCur ? "Cet état est déjà actif" : "Restaurer l'état complet (versions, textures, animations)",
                  onclick: async () => {
                    busy = true;
                    try {
                      await rollbackToSnapshot(sn.id);
                      onRestored?.();
                      if (target.isConnected) draw();
                    } catch (e) {
                      busy = false;
                      draw();
                      toast(isMissingRoute(e) ? `Les snapshots seront ${RESTART_HINT}.` : e.message, "error");
                    }
                  },
                }, icon("history", 13), "Restaurer") : null,
                h("button.icon-btn", {
                  type: "button", disabled: busy, title: `Supprimer ${sn.id}`,
                  onclick: async () => {
                    busy = true;
                    try {
                      a = await api.atelierSnapshotDelete(id, sn.id);
                      stageSig = "";
                      render();
                      draw();
                    } catch (e) {
                      toast(e.message, "error");
                    } finally {
                      busy = false;
                      draw();
                    }
                  },
                }, icon("trash", 13))));
          }))
          : h("div.empty", "Aucun snapshot pour l'instant : il sera créé automatiquement dès qu'une pièce sera intégrée ou proposée."));
    }
    draw();
  }

  function renderConceptionPage() {
    const cycles = atelierCyclesOf(a);
    selectedCycle = getSelectedAtelierCycle(id, cycles);
    if (!conceptionInstance || !mainHost.querySelector(".conception-wrap")) {
      conceptionInstance?.destroy();
      const host = h("div.at-conc-host");
      host.style.cssText = "flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden";
      fill(mainHost, host);
      conceptionInstance = mountAtelierConception(host, {
        getAtelier: () => a,
        chatBox,
        composerBox,
        getSelectedCycle: () => selectedCycle ?? getSelectedAtelierCycle(id, atelierCyclesOf(a)),
        onSelectCycle: (v) => {
          const list = atelierCyclesOf(a);
          setSelectedAtelierCycle(id, v, list);
          selectedCycle = getSelectedAtelierCycle(id, list);
          cyclePicker.render();
          conceptionInstance?.render();
          kbSig = "";
        },
        onAtelierUpdated: (nextA) => {
          a = nextA;
          stageSig = ""; kbSig = ""; drawerSig = "";
          render();
        },
        onOpenTask: (tid) => openTaskModal(tid),
        onOpenElementModal: (el, idx) => openElementModal(el, idx),
        onOpenNewCycle: () => openNewCycleModal(),
        onGoTree: (cyNum) => {
          if (cyNum != null) {
            const list = atelierCyclesOf(a);
            setSelectedAtelierCycle(id, cyNum, list);
            selectedCycle = getSelectedAtelierCycle(id, list);
          }
          switchTab("arbre");
        },
        onGoTickets: (cyNum, milestoneId) => {
          if (cyNum != null) {
            const list = atelierCyclesOf(a);
            setSelectedAtelierCycle(id, cyNum, list);
            selectedCycle = getSelectedAtelierCycle(id, list);
          }
          if (milestoneId !== undefined) kbFilter.milestone = milestoneId;
          kbSig = "";
          switchTab("tickets");
        },
        onResetContext: () => resetChefContext(),
        renderDebriefCard,
      });
    } else {
      conceptionInstance.render();
    }
  }

  function renderTreePage() {
    const cycles = atelierCyclesOf(a);
    selectedCycle = getSelectedAtelierCycle(id, cycles);
    if (!treeInstance || !mainHost.querySelector(".arbre")) {
      const host = h("div.at-tree-host");
      host.style.cssText = "flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden";
      fill(mainHost, host);
      treeInstance = mountAtelierTree(host, {
        getAtelier: () => a,
        statuses: AT_STATUSES,
        typeLabel: AT_TYPE_LABEL,
        getSelectedCycle: () => selectedCycle ?? getSelectedAtelierCycle(id, atelierCyclesOf(a)),
        onSelectCycle: (v) => {
          const cycles = atelierCyclesOf(a);
          setSelectedAtelierCycle(id, v, cycles);
          selectedCycle = getSelectedAtelierCycle(id, cycles);
          cyclePicker.render();
          treeInstance?.render();
          kbSig = "";
        },
        onOpenTask: (tid) => openTaskModal(tid),
        onOpenKanbanMilestone: (mid) => {
          kbFilter.milestone = mid || "";
          kbSig = "";
          switchTab("tickets");
        },
        onAtelierUpdated: (nextA) => {
          a = nextA;
          stageSig = ""; kbSig = ""; drawerSig = "";
          render();
        },
        onNewCycle: () => openNewCycleModal(),
        onGoConception: () => switchTab("conception"),
      });
    } else {
      treeInstance.render();
    }
  }

  function renderTicketsPage() {
    const cycles = atelierCyclesOf(a);
    const selCycle = getSelectedAtelierCycle(id, cycles);
    selectedCycle = selCycle;
    const cycleTasks = (a.usine?.tasks ?? [])
      .map((t) => ({ ...t, status: normTaskStatus(t.status), type: t.type ?? "piece" }))
      .filter((t) => selCycle === "tous" || (t.cycle ?? 1) === selCycle);
    const allPieces = [...new Set(cycleTasks.map((t) => t.piece).filter(Boolean))].sort();
    const cycleMilestones = (a.usine?.milestones ?? []).filter((m) => selCycle === "tous" || (m.cycle ?? 1) === selCycle);
    const extraMs = [...new Set(cycleTasks.map((t) => t.milestone).filter(Boolean))]
      .filter((mid) => !cycleMilestones.some((m) => m.id === mid));
    const matches = (t) => {
      if (kbFilter.type && t.type !== kbFilter.type) return false;
      if (kbFilter.piece && t.piece !== kbFilter.piece) return false;
      if (kbFilter.milestone && (t.milestone || "") !== kbFilter.milestone) return false;
      if (kbFilter.q) {
        const q = kbFilter.q.toLowerCase();
        if (!`${t.id} ${t.title} ${t.piece} ${t.milestone || ""} ${t.description}`.toLowerCase().includes(q)) return false;
      }
      return true;
    };
    const filtered = cycleTasks.filter(matches);
    const sigNow = JSON.stringify([a.statut, a.usine?.phase, selCycle, cycles.length, cycleMilestones.map((m) => [m.id, m.status]), kbFilter, filtered, openTicketId]);
    if (kbDragging || (sigNow === kbSig && mainHost.querySelector(".kanban-view"))) return;
    kbSig = sigNow;

    const toolbar = h("div.toolbar",
      h("h2", { style: { marginRight: "6px" } }, "Tickets d'asset"),
      h("div.filters",
        h("select", { title: "Type", value: kbFilter.type, onchange: (e) => { kbFilter.type = e.target.value; kbSig = ""; renderTicketsPage(); } },
          h("option", { value: "" }, "Tous les types"),
          AT_TYPES.map(([k, l]) => h("option", { value: k }, l))),
        h("select", { title: "Jalon", value: kbFilter.milestone, onchange: (e) => { kbFilter.milestone = e.target.value; kbSig = ""; renderTicketsPage(); } },
          h("option", { value: "" }, "Tous les jalons"),
          cycleMilestones.map((m) => h("option", { value: m.id }, `${m.id} · ${m.title}`)),
          extraMs.map((mid) => h("option", { value: mid }, mid))),
        h("select", { title: "Pièce", value: kbFilter.piece, onchange: (e) => { kbFilter.piece = e.target.value; kbSig = ""; renderTicketsPage(); } },
          h("option", { value: "" }, "Toutes les pièces"),
          allPieces.map((p) => h("option", { value: p }, p))),
        h("input.search", {
          type: "search", placeholder: "Filtrer : id, titre, pièce…", value: kbFilter.q,
          oninput: (e) => { kbFilter.q = e.target.value; kbSig = ""; renderTicketsPage(); },
        })),
      h("span.muted.count", `${filtered.length} ticket${filtered.length > 1 ? "s" : ""}`),
      h("span.spacer"),
      h("button.btn.ghost.small", { type: "button", onclick: () => switchTab("arbre") }, icon("tree", 13), "Arbre"),
      open() ? h("button.btn.primary", { type: "button", onclick: openNewTaskModal }, icon("plus", 14), "Nouveau ticket") : null);

    const boardEl = h("div.board");
    const finishedAt = (t) => t.endedAt || t.updatedAt || t.createdAt || 0;

    AT_STATUSES.forEach((s) => {
      const items = filtered.filter((t) => t.status === s.id).sort((p, q) =>
        s.id === "termine"
          ? finishedAt(q) - finishedAt(p) || q.id.localeCompare(p.id, "fr", { numeric: true })
          : p.priority - q.priority || p.id.localeCompare(q.id, "fr", { numeric: true }));
      const colBody = h("div.col-body", items.map((t) => {
        const active = AT_IN_FACTORY.includes(t.status);
        const failed = t.status === "bloque";
        const gatesOk = (t.gates ?? []).filter((g) => g.ok).length;
        const cardEl = h("article.card" + (active ? ".infactory" : "") + (t.id === openTicketId ? ".picked" : ""), {
          draggable: open() && !active ? "true" : "false",
          tabindex: "0",
          onclick: () => openTaskModal(t.id),
          onkeydown: (e) => { if (e.key === "Enter") openTaskModal(t.id); },
          ondragstart: (e) => {
            kbDragging = t.id;
            e.dataTransfer.setData("text/plain", t.id);
            e.dataTransfer.effectAllowed = "move";
            requestAnimationFrame(() => cardEl.classList.add("dragging"));
          },
          ondragend: () => {
            cardEl.classList.remove("dragging");
            kbDragging = null;
            for (const c of boardEl.querySelectorAll(".col.over")) c.classList.remove("over");
          },
        },
          h("div.card-head",
            h("span.tid", t.id),
            t.milestone ? h("span.badge", t.milestone) : null,
            h("span.pill.type", { dataset: { type: t.type } }, AT_TYPE_LABEL[t.type] || t.type),
            h("span.tag", t.piece),
            t.producedVersion ? h("span.badge.ok", `v${t.producedVersion}`) : null,
            h("span.spacer"),
            h("span.prio.p" + (t.priority ?? 2), `P${t.priority ?? 2}`)),
          h("div.at-task-row",
            t.apercu ? h("img.at-task-thumb", {
              src: fileUrl(t.apercu), alt: t.piece,
              onclick: (e) => { e.stopPropagation(); lightbox(fileUrl(t.apercu)); },
            }) : null,
            h("div.card-title", t.title)),
          t.depends?.length ? h("div.card-tags", h("span.muted.small", `dépend de ${t.depends.join(", ")}`)) : null,
          active && t.startedAt ? h("div.card-run",
            h("div.run-line",
              h("span.phase", AT_PHASE_LABELS[t.phase] || t.phase || "prép."),
              h("span.spacer"),
              h("span.mono.small", { dataset: { since: String(t.startedAt) } }, fmtDur(Date.now() - t.startedAt))),
            taskPhaseBar(t)) : null,
          !active && t.gates?.length ? h("div.at-task-gates-line.small",
            h("span.badge." + (gatesOk === t.gates.length ? "ok" : "ko"), `${gatesOk}/${t.gates.length} contrôles`),
            t.review?.verdict ? h("span.badge." + (t.review.verdict === "accepte" ? "ok" : "warn"), t.review.verdict) : null) : null,
          failed && t.error ? h("div.card-error", t.error) : null,
          open() && t.status === "termine" && t.snapshotId ? h("div.at-task-actions", { onclick: (e) => e.stopPropagation() },
            h("button.btn.small.ghost", { type: "button", onclick: () => rollbackToSnapshot(t.snapshotId) }, icon("history", 12), "Rollback")) : null);
        return cardEl;
      }));
      const col = h("section.col", { dataset: { status: s.id }, style: { "--c": s.color } },
        h("header.col-head", h("span.col-dot"), h("span.col-title", s.label), h("span.col-count", String(items.length))),
        colBody);
      col.addEventListener("dragover", (e) => {
        if (!kbDragging || AT_IN_FACTORY.includes(s.id) || s.id === "test_humain") return;
        e.preventDefault(); col.classList.add("over");
      });
      col.addEventListener("dragleave", (e) => { if (!col.contains(e.relatedTarget)) col.classList.remove("over"); });
      col.addEventListener("drop", async (e) => {
        e.preventDefault(); col.classList.remove("over");
        const tid = kbDragging || e.dataTransfer.getData("text/plain");
        kbDragging = null;
        if (!tid || AT_IN_FACTORY.includes(s.id) || s.id === "test_humain") return;
        try {
          a = await api.atelierTaskPatch(id, tid, { status: s.id });
          kbSig = ""; render();
        } catch (err) { toast(err.message, "error"); }
      });
      boardEl.append(col);
    });

    const cyObj = selCycle !== "tous" ? cycles.find((c) => c.n === selCycle) : null;
    const cycleNote = cycles.length > 1 || cyObj?.intent
      ? h("div.note.phase-note",
          selCycle === "tous"
            ? `Vue multi-cycles (${cycles.length} cycles) — choisis un cycle dans le sélecteur en haut pour isoler ses jalons et tickets.`
            : [
                h("strong", `Cycle ${selCycle}`),
                cyObj?.intent ? ` · ${cyObj.intent}` : "",
                cyObj?.courant ? " · Cycle actif" : " · Cycle archivé (jalons verrouillés)",
              ])
      : null;

    const notice = (a.usine?.phase && a.usine.phase !== "production")
      ? h("div.note.phase-note", a.usine.phase === "validation_conception"
          ? "Conception soumise : approuve-la dans Conception pour générer les tickets et lancer les ouvriers."
          : "Conception en cours : approuve le découpage dans l'onglet Conception ou crée un ticket prêt directement.")
      : null;

    fill(mainHost, h("div.kanban-view", toolbar, cycleNote, notice, boardEl));
  }

  function renderSnapshotsPage() {
    const s = JSON.stringify([a.statut, a.snapshots, a.currentFingerprint, a.versions.length]);
    if (s === stageSig && mainHost.querySelector(".snapshots-view")) return;
    stageSig = s;
    const body = h("div.at-snaps");
    renderSnapshotsBody(body);
    fill(mainHost, h("div.snapshots-view",
      h("div.view-head", { style: { padding: "0" } },
        h("h2", "Snapshots de l'asset"),
        h("span.sub", `${(a.snapshots ?? []).length} point(s) de sauvegarde complets (pièces, placements, textures, animations)`)),
      body));
  }

  function renderPilotPage() {
    const usine = a.usine ?? {};
    const demandes = usine.demandes ?? [];
    const s = JSON.stringify(["pilot-page", a.statut, a.pilotConversationId, a.conversationId, demandes, a.debrief?.at, a.debrief?.sentToMainPilotAt, a.debrief?.pilotSummary]);
    if (s === stageSig && mainHost.querySelector(".pilot-view")) return;
    stageSig = s;
    const demPanel = demandes.length
      ? h("section.at-demands",
          h("div.at-conc-head",
            h("strong", `Demandes formalisées par les 3 Chefs (${demandes.length})`),
            h("span.spacer"),
            h("button.btn.small.ghost", { type: "button", onclick: () => switchTab("tickets") }, icon("kanban", 13), "Voir les tickets")),
          h("div.at-demands-list", [...demandes].reverse().map((d) =>
            h("div.at-demand-card",
              h("span.pill.type", { dataset: { type: d.from === "texture" ? "texture" : d.from === "animation" ? "animation" : "piece" } }, `Chef ${d.from}`),
              h("span.mono.muted.small", d.id),
              h("strong", d.titre),
              d.pieces?.length ? h("span.badge", d.pieces.join(", ")) : null,
              h("span.spacer"),
              h("span.badge" + (d.status === "prise_en_charge" ? ".ok" : ".warn"), d.status === "prise_en_charge" ? "Prise en charge" : "En attente"),
              h("div.at-demand-res.muted.small", d.resume)))))
      : null;
    fill(mainHost, h("div.pilot-view",
      h("div.view-head",
        h("h2", "Pilote d'assets"),
        h("span.sub", "Reçoit les demandes formalisées des 3 Chefs (Modèle 3D, Textures, Animations), découpe en tickets et coordonne les ouvriers 3D."),
        h("span.spacer"),
        a.statut === "valide" ? h("button.btn.primary.small", { type: "button", onclick: openNewCycleModal }, icon("plus", 13), "Nouveau cycle") : null,
        open() ? h("button.btn.ghost.small", { type: "button", onclick: resetChefContext }, icon("refresh", 13), "Vider contexte") : null),
      renderDebriefCard(),
      demPanel,
      about,
      convHost));
  }

  function renderLibraryPage() {
    if (mainHost.querySelector(".at-lib-page") && stageSig === "library-page") return;
    stageSig = "library-page";
    const box = h("div.at-page-scroll");
    fill(mainHost, box);
    mountAtelierLibrary(box, {
      onCiteExample: (ex) => {
        switchTab("animations");
        setTimeout(() => {
          if (chatTextarea) {
            const cur = chatTextarea.value.trimEnd();
            const ref = `[Référence exemple Three.js : ${ex.id} — ${ex.title}]`;
            chatTextarea.value = cur ? `${cur}\n${ref}` : `${ref}\nAdapte cet exemple sur notre modèle : `;
            chatTextarea.focus();
          }
        }, 50);
      },
    });
  }

  function renderPersonnelPage() {
    const s = `personnel-page:${id}`;
    if (mainHost.querySelector(".at-staff-page") && stageSig === s) return;
    stageSig = s;
    const box = h("div.at-page-scroll.at-staff-scroll");
    fill(mainHost, box);
    mountAtelierPersonnel(box, id, { onSaved: soon });
  }

  function renderUsineDashboardPage() {
    const usine = a.usine ?? { paused: false, autoSnapshot: true, autoReview: true, phase: "conception", timeline: [], tasks: [] };
    const tasks = (usine.tasks ?? []).map((t) => ({ ...t, status: normTaskStatus(t.status), type: t.type ?? "piece" }));
    const w = a.workers ?? { active: 0, busyTotal: 0, free: 0, parallel: 1 };
    const m = a.metrics ?? { done: 0, failed: 0, firstTryRate: null, medianMinutes: null, versions: a.versions.length, snapshots: (a.snapshots ?? []).length };
    const s = JSON.stringify([a.statut, usine, w, m, [...tlLevels]]);
    if (s === stageSig && mainHost.querySelector(".dashboard")) return;
    const prevScroll = mainHost.querySelector(".tl-scroll")?.scrollTop || 0;
    stageSig = s;

    const patchUsine = async (patch) => {
      try {
        a = await api.atelierUsinePatch(id, patch);
        stageSig = ""; headSig = ""; render();
      } catch (e) { toast(e.message, "error"); }
    };

    const activeTasks = tasks.filter((t) => AT_IN_FACTORY.includes(t.status));
    const allRuns = [];
    for (const t of tasks) {
      for (const r of (t.runs ?? [])) allRuns.push({ task: t, run: r });
    }
    allRuns.sort((p, q) => (q.run.startedAt ?? 0) - (p.run.startedAt ?? 0));

    const ctrlPanel = h("section.panel",
      h("h3", "Usine d'assets"),
      h("div.big-state." + (usine.paused ? "warn" : "ok"), usine.paused ? "En pause" : "En marche"),
      h("div.muted.small", usine.paused
        ? "Aucun nouveau ticket d'asset ne démarre."
        : `${w.active} ouvrier(s) au travail sur cet asset`),
      open() ? h("div.control-row",
        h("button.btn." + (usine.paused ? "primary" : "warn"), { type: "button", onclick: () => patchUsine({ paused: !usine.paused }) },
          usine.paused ? "Reprendre" : "Pause")) : null,
      h("label.small.simp-check",
        h("input", { type: "checkbox", checked: usine.autoReview !== false, disabled: !open(), onchange: (e) => patchUsine({ autoReview: e.target.checked }) }),
        " Relecture visuelle auto"),
      h("label.small.simp-check",
        h("input", { type: "checkbox", checked: usine.autoSnapshot !== false, disabled: !open(), onchange: (e) => patchUsine({ autoSnapshot: e.target.checked }) }),
        " Snapshot auto après intégration"));

    const poolPanel = h("section.panel",
      h("h3", "Ouvriers 3D"),
      h("div.big-state." + (w.free > 0 ? "ok" : "warn"), `${w.free} / ${w.parallel} libre(s)`),
      h("div.muted.small", `${w.active} actif(s) dans cet atelier · ${w.busyTotal} occupé(s) sur toute la factory`),
      h("div.at-usine-progress", { style: { marginTop: "8px" } },
        segBar([
          { n: m.done, color: "var(--ok)" },
          { n: activeTasks.length, color: "var(--accent)" },
          { n: tasks.filter((t) => t.status === "pret" || t.status === "brouillon").length, color: "var(--info)" },
          { n: m.failed, color: "var(--err)" },
        ], Math.max(tasks.length, 1), { max: 20 })));

    const tile = (label, value, cls = "") => h("div.tile" + cls, h("div.tile-value", value), h("div.tile-label", label));
    const metricsPanel = h("section.panel.metrics-panel",
      h("h3", "Métriques"),
      h("div.tiles",
        tile("Terminés", String(m.done), ".ok"),
        tile("Bloqués", String(m.failed), m.failed ? ".err" : ""),
        tile("1er essai", m.firstTryRate == null ? "—" : `${Math.round(m.firstTryRate * 100)} %`),
        tile("Durée médiane", m.medianMinutes == null ? "—" : `${m.medianMinutes.toFixed(1).replace(".", ",")} min`),
        tile("Versions", String(m.versions)),
        tile("Snapshots", String(m.snapshots))));

    const runningPanel = h("section.panel",
      h("h3", "En cours ", h("span.muted", String(activeTasks.length))),
      activeTasks.length ? h("div.running-list", activeTasks.map((t) => {
        const lastRun = (t.runs ?? []).at(-1);
        return h("div.card-run",
          h("div.run-line",
            h("button.link-btn.tid", { type: "button", onclick: () => openTaskModal(t.id) }, t.id),
            h("span.pill.type", { dataset: { type: t.type } }, AT_TYPE_LABEL[t.type] || t.type),
            h("strong", t.title),
            h("span.phase", AT_PHASE_LABELS[t.phase] || t.phase),
            h("span.spacer"),
            t.workerConversationId ? h("a.link.small", { href: `#/conversation/${t.workerConversationId}` }, "ouvrier") : null,
            t.review?.conversationId ? h("a.link.small", { href: `#/conversation/${t.review.conversationId}` }, "relecteur") : null,
            open() ? h("button.btn.small.warn", { type: "button", onclick: async () => { a = await api.atelierTaskAction(id, t.id, "arreter"); stageSig = ""; render(); } }, "Arrêter") : null,
            t.startedAt ? h("span.mono.small", { dataset: { since: String(t.startedAt) } }, fmtDur(Date.now() - t.startedAt)) : null),
          lastRun ? phaseBar(lastRun, true) : taskPhaseBar(t));
      })) : h("div.empty", "Aucun ticket en cours d'exécution."));

    const runsPanel = h("section.panel",
      h("h3", "Derniers runs ", h("span.muted", String(allRuns.length))),
      allRuns.length ? h("div.at-runs-list", allRuns.slice(0, 12).map(({ task: t, run: r }) =>
        h("article.at-run-card." + r.status,
          h("div.at-run-head",
            h("button.link-btn.mono", { type: "button", onclick: () => openTaskModal(t.id) }, `${t.id} #${r.attempt}`),
            h("span.badge", t.piece),
            h("strong.at-run-title", t.title),
            h("span.badge." + (r.status === "ok" ? "ok" : r.status === "ko" ? "err" : r.status === "running" ? "accent" : ""), RUN_STATUS[r.status] || r.status),
            r.producedVersion ? h("span.badge.ok", `v${r.producedVersion}`) : null,
            h("span.spacer"),
            h("span.mono.muted.small", r.status === "running" ? { dataset: { since: String(r.startedAt) } } : {}, fmtDur((r.endedAt ?? Date.now()) - r.startedAt))),
          phaseBar(r, true),
          r.apercu || r.gates?.length || r.error ? h("div.at-run-body",
            r.apercu ? h("img.at-run-thumb", { src: fileUrl(r.apercu), alt: t.piece, onclick: () => lightbox(fileUrl(r.apercu)) }) : null,
            h("div.at-run-details",
              gatesChips(r.gates),
              r.review?.summary ? h("div.muted.small", r.review.summary) : null,
              r.error ? h("div.at-task-err.small", r.error) : null)) : null)))
        : h("div.empty", "Aucun run enregistré."));

    const events = [...(usine.timeline ?? [])].filter((e) => tlLevels.has(e.level || "info")).reverse();
    const tlPanel = h("section.panel.timeline-panel",
      h("div.tl-head",
        h("h3", "Journal"),
        h("div.tl-filters", [["info", "Info"], ["ok", "Succès"], ["warn", "Alertes"], ["error", "Erreurs"]].map(([lvl, lbl]) =>
          h("button.btn.small" + (tlLevels.has(lvl) ? ".on" : ".ghost"), {
            type: "button",
            onclick: () => { tlLevels.has(lvl) ? tlLevels.delete(lvl) : tlLevels.add(lvl); stageSig = ""; renderUsineDashboardPage(); },
          }, lbl)))),
      h("div.tl-scroll",
        events.length ? h("ul.timeline", events.slice(0, 80).map((ev) =>
          h("li.lvl-" + (ev.level || "info"),
            h("span.tl-time.mono", fmtTime(ev.at)),
            h("span.tl-dot"),
            ev.taskId ? h("button.link-btn.tl-ticket", { type: "button", onclick: () => openTaskModal(ev.taskId) }, ev.taskId) : h("span.tl-ticket", "—"),
            h("span.tl-kind", ev.kind),
            h("span.tl-msg", ev.message))))
          : h("div.empty", "Aucun événement.")));

    fill(mainHost, h("div.dashboard",
      h("div.view-head", { style: { padding: "0 0 2px" } },
        h("h2", `Usine d'assets · ${a.id}`),
        h("span.sub", "Ouvriers 3D, contrôles automatiques, relecture visuelle, runs et journal en direct.")),
      h("div.dash-grid",
        h("div.dash-top", ctrlPanel, poolPanel, metricsPanel),
        runningPanel,
        h("div.dash-bottom", runsPanel, tlPanel))));
    const nextScroll = mainHost.querySelector(".tl-scroll");
    if (nextScroll && prevScroll) nextScroll.scrollTop = prevScroll;
  }

  /* ---------- Assemblage : brouillon local, historique Ctrl+Z, enregistrement serveur ---------- */

  const clone = (x) => JSON.parse(JSON.stringify(x));
  const snapDraft = () => (draft ? {
    placements: clone(draft.placements),
    versions: clone(draft.versions),
    materiaux: clone(draft.materiaux),
    animations: clone(draft.animations ?? []),
    points: clone(draft.points ?? []),
    effets: clone(draft.effets ?? []),
  } : null);

  /** Figer explicitement les numéros de versions utilisés (utile avant une opération CSG ou un undo/redo). */
  function pinVersions(snap) {
    if (!snap) return null;
    const out = clone(snap);
    for (const p of out.placements) {
      const vs = a.versions.filter((v) => pieceOfV(v) === p.piece);
      const v = vs.find((x) => x.n === out.versions[p.piece]) ?? vs.at(-1);
      if (v) out.versions[p.piece] = v.n;
    }
    return out;
  }

  function recordHistory(beforeOverride = null) {
    const cur = snapDraft();
    if (!cur) return;
    const prev = beforeOverride ?? lastSnap;
    if (!prev) { lastSnap = cur; return; }
    if (JSON.stringify(prev) === JSON.stringify(cur)) return;
    undoStack.push(clone(prev));
    if (undoStack.length > MAX_UNDO) undoStack.shift();
    redoStack = [];
    lastSnap = cur;
    tabsSig = "";
    renderTabs();
  }

  function applySnapshot(snap) {
    draft = clone(snap);
    lastSnap = clone(snap);
    selPls = selPls.filter((pid) => draft.placements.some((p) => p.id === pid));
    asmViewer?.select(selPls, gizmoMode);
    inspSig = "";
    tabsSig = "";
    changed(true, true);
  }

  function undo() {
    if (!open() || view !== "assemblage" || !draft || !undoStack.length) return;
    stopAnim(true);
    clearShape(); clearMarker();
    const cur = pinVersions(snapDraft());
    const prev = undoStack.pop();
    if (cur) redoStack.push(cur);
    applySnapshot(prev);
  }

  function redo() {
    if (!open() || view !== "assemblage" || !draft || !redoStack.length) return;
    stopAnim(true);
    clearShape(); clearMarker();
    const cur = pinVersions(snapDraft());
    const next = redoStack.pop();
    if (cur) undoStack.push(cur);
    applySnapshot(next);
  }

  function syncDraft() {
    if (!a.assemblage) {
      // Pas encore d'assemblage : brouillon implicite (chaque pièce à l'origine), créé au premier changement.
      if (dirty || saving) return;
      const ps = [...new Set(a.versions.filter((v) => extOf(v.fichier) === ".glb").map(pieceOfV))];
      if (draftRev !== -2 || draft?._pieces !== ps.join()) {
        draft = ps.length ? { _pieces: ps.join(), placements: ps.map((p) => ({ id: `${p}-1`, piece: p, position: [0, 0, 0], rotation: [0, 0, 0], echelle: [1, 1, 1] })), versions: {}, materiaux: {}, animations: [], points: [], effets: [] } : null;
        draftRev = -2;
        inspSig = "";
        if (!lastSnap && draft) lastSnap = snapDraft();
      }
      return;
    }
    if (dirty || saving || a.assemblage.rev === draftRev) return;
    draft = {
      placements: clone(a.assemblage.placements),
      versions: clone(a.assemblage.versions),
      materiaux: clone(a.assemblage.materiaux),
      animations: clone(a.assemblage.animations ?? []),
      points: clone(a.assemblage.points ?? []),
      effets: clone(a.assemblage.effets ?? []),
    };
    draftRev = a.assemblage.rev;
    inspSig = "";
    if (!lastSnap || a.assemblage.parHumain === false) lastSnap = snapDraft();
  }

  /** Le brouillon a changé : vue mise à jour tout de suite, enregistrement un peu plus tard. */
  function changed(structure = false, skipHistory = false) {
    dirty = true;
    draftEpoch++;
    if (structure) { inspSig = ""; renumber(); }
    if (!skipHistory) recordHistory();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 600);
    renderAssemblyStage(true);
    renderTabs();
    renderVersions();
  }

  /** Mêmes identifiants que le serveur (« piece-1 », « piece-2 »… dans l'ordre) : pas de rechargement après l'enregistrement. */
  function renumber() {
    const count = new Map();
    const renamed = new Map();
    for (const p of draft.placements) {
      const k = (count.get(p.piece) ?? 0) + 1;
      count.set(p.piece, k);
      const nid = `${p.piece}-${k}`;
      renamed.set(p.id, nid);
      p.id = nid;
    }
    selPls = selPls.map((id) => renamed.get(id) ?? id).filter((id, i, arr) => arr.indexOf(id) === i);
    const valid = new Set(draft.placements.map((p) => p.id));
    if (draft.points?.length) {
      draft.points = draft.points.map((pt) => {
        const np = pt.parent ? (renamed.get(pt.parent) ?? pt.parent) : undefined;
        return { ...pt, parent: np && valid.has(np) ? np : undefined };
      });
    }
    const validPts = new Set((draft.points ?? []).map((pt) => pt.id));
    if (draft.effets?.length) {
      draft.effets = draft.effets.map((ef) => {
        const np = ef.parent ? (renamed.get(ef.parent) ?? ef.parent) : undefined;
        return { ...ef, parent: np && (valid.has(np) || validPts.has(np)) ? np : undefined };
      });
    }
    const validTargets = new Set([...valid, ...(draft.effets ?? []).map((ef) => ef.id)]);
    if (draft.animations?.length) {
      draft.animations = draft.animations
        .map((clip) => ({
          ...clip,
          pistes: clip.pistes.map((tr) => ({ ...tr, cible: renamed.get(tr.cible) ?? tr.cible })).filter((tr) => validTargets.has(tr.cible)),
        }))
        .filter((clip) => clip.pistes.length > 0);
    }
  }

  async function save() {
    if (saving) { again = true; return; }
    saving = true;
    const ep = draftEpoch;
    try {
      const res = await api.atelierAssemblage(id, draft);
      if (dead) return;
      a = res;
      if (ep !== draftEpoch) {
        // Une modification (ou Ctrl+Z) est survenue pendant l'enregistrement : on ré-enregistre l'état local sans l'écraser.
        again = true;
      } else if (!again) {
        dirty = false; draftRev = -1;
        syncDraft();
        renderAssemblyStage(true);
      }
    } catch (e) {
      toast(isMissingRoute(e) ? `L'assemblage sera ${RESTART_HINT}.` : e.message, "error");
      dirty = false; draftRev = -1; again = false;
      syncDraft();
      renderAssemblyStage(true);
    } finally {
      saving = false;
      if (again) { again = false; save(); }
    }
  }

  /** Placements affichés : tout l'assemblage (sans doublon fantôme `assemblage`), ou seulement ceux d'une pièce. */
  const shownPlacements = () => {
    if (!scope) {
      const pls = draft?.placements ?? [];
      return pls.some((p) => p.piece !== "assemblage") ? pls.filter((p) => p.piece !== "assemblage") : pls;
    }
    const own = (draft?.placements ?? []).filter((p) => p.piece === scope);
    return own.length ? own : [{ id: `${scope}-1`, piece: scope, position: [0, 0, 0], rotation: [0, 0, 0], echelle: [1, 1, 1] }];
  };
  /** Planche des vues de référence (matériaux « projection ») et boîte de l'assemblage, pour la visionneuse. */
  const projectionOf = () => (a.projection ? { texture: a.projection.texture, vues: a.projection.vues, colonnes: a.projection.colonnes ?? null, modele: a.assemblage?.colonnes ?? null, box: a.assemblage?.boite ?? null } : null);
  const showTexturesInView = () => atTab === "textures";
  const displayedMaterials = () => (showTexturesInView() ? (draft?.materiaux ?? {}) : {});
  const displayedProjection = () => (showTexturesInView() ? projectionOf() : null);
  const parts = () => shownPlacements().flatMap((p) => {
    const v = usedVersion(p.piece);
    return v && extOf(v.fichier) === ".glb" ? [{ ...p, url: fileUrl(v.fichier) }] : [];
  });

  function renderAssemblyStage(force = false) {
    if (!isStudioTab(atTab) || view !== "assemblage" || !draft) return;
    const s = JSON.stringify([atTab, a.statut, draft, a.versions.length, scope, a.projection?.texture, a.assemblage?.boite]);
    if (s === stageSig && !force) return;
    stageSig = s;
    viewer?.destroy(); viewer = null; viewerExt = null; cmpView?.destroy(); cmpView = null;
    if (!asmViewer) {
      asmViewer = viewer3d({
        label: "assemblage",
        onPick: (hit, mod) => {
          if (shapeDraft || markerTarget || animPlaying) return;
          if (!hit) {
            selPls = [];
            pieceSel = scope || null;
          } else if (mod?.shift || mod?.ctrl) {
            if (selPls.includes(hit.placement)) selPls = selPls.filter((x) => x !== hit.placement);
            else selPls = [...selPls, hit.placement];
            pieceSel = hit.piece;
          } else {
            selPls = [hit.placement];
            pieceSel = hit.piece;
          }
          if (hit?.materiau) {
            const c = asmViewer.allMaterials().find((m) => m.key === `${hit.piece}/${hit.materiau}`)?.zone;
            if (c && c !== zoneSel) { zoneSel = c; if (texTarget?.kind === "zone") texTarget = null; }
            if (atTab === "textures") texMode = "piece";
          }
          asmViewer.select(atTab === "animations" ? [] : selPls, atTab === "modele" ? gizmoMode : "none");
          inspSig = "";
          renderInspector(hit?.materiau);
          renderVersions();
        },
        onTransform: open() ? (pid, t) => {
          if (atTab !== "modele") return;
          if (animPlaying) stopAnim(true);
          const p = draft.placements.find((x) => x.id === pid);
          if (!p) return;
          Object.assign(p, t);
          writeTransformInputs(p);
          dirty = true;
          draftEpoch++;
          clearTimeout(saveTimer);
          if (!asmViewer?.isDragging?.()) saveTimer = setTimeout(save, 600);
        } : null,
        onTransformMany: open() ? (updates) => {
          if (atTab !== "modele") return;
          if (animPlaying) stopAnim(true);
          let touched = false;
          for (const [pid, t] of Object.entries(updates)) {
            const p = draft.placements.find((x) => x.id === pid);
            if (!p) continue;
            Object.assign(p, t);
            touched = true;
          }
          if (!touched) return;
          dirty = true;
          draftEpoch++;
          clearTimeout(saveTimer);
          if (!asmViewer?.isDragging?.()) saveTimer = setTimeout(save, 600);
        } : null,
        onTransformEnd: open() ? () => {
          if (atTab === "modele") {
            recordHistory();
            if (dirty) { clearTimeout(saveTimer); saveTimer = setTimeout(save, 350); }
          }
        } : null,
      });
    }
    if (!stage.contains(asmViewer.el) || !stage.contains(insp)) {
      const v = h("div.at-asm-view", {
        ondragover: (e) => {
          const t = e.dataTransfer?.types ?? [];
          if (atTab === "textures" && open() && (t.includes("Files") || t.includes("text/x-usine-texture") || t.includes("text/x-usine-texture-part"))) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; v.classList.add("drop"); }
        },
        ondragleave: () => v.classList.remove("drop"),
        ondrop: (e) => { v.classList.remove("drop"); if (atTab === "textures") dropTexture(e); },
      }, asmViewer.el, h("div.at-drop-hint", "Dépose la texture sur un élément (ou Maj + déposer sur une sous-partie seule)"));
      fill(stage, h("div.at-asm", v, insp));
    }
    const asmEl = stage.querySelector(".at-asm");
    if (asmEl) asmEl.classList.toggle("wide-insp", atTab === "textures" || atTab === "animations");
    const list = parts();
    if (!list.length) {
      renderInspector();
      return;
    }
    asmViewer.loadAssembly(list, displayedMaterials(), fileUrl, displayedProjection()).then(() => {
      if (dead) return;
      if (!asmViewer.isDragging?.()) {
        if (atTab === "modele" && shapeDraft) asmViewer.setShapeGhost(shapeDraft, shapeDraft.gizmo, onGhostTransform);
        else if (atTab === "animations" && markerTarget) syncMarkerGizmo();
        else if (atTab === "modele" && selPls.length) asmViewer.select(selPls, gizmoMode);
        else if (atTab === "textures" && selPls.length) asmViewer.select(selPls, "none");
        else asmViewer.select([], "none");
      }
      syncAnimVisuals();
      renderInspector();
    });
    renderInspector();
  }

  /* ---------- Formes simples (ghost 3D + ajout/soustraction CSG) ---------- */

  function clearShape() {
    if (!shapeDraft) return;
    shapeDraft = null;
    ghostInputs = null;
    asmViewer?.clearShapeGhost();
    tabsSig = "";
    renderTabs();
  }

  function clearMarker() {
    if (!markerTarget) return;
    markerTarget = null;
    markerInputs = null;
    asmViewer?.setMarkerGizmo(null);
  }

  function formatAnimTime(sec, total = 1) {
    const pct = total > 0 ? Math.min(100, Math.max(0, Math.round((sec / total) * 100))) : 0;
    return `${sec.toFixed(2)} s · ${pct}%`;
  }

  function stopAnim(clearPose = true) {
    if (animRaf) { cancelAnimationFrame(animRaf); animRaf = 0; }
    animPlaying = false;
    animLastTs = 0;
    if (clearPose && draft) {
      animTime = 0;
      asmViewer?.clearAnimationPose(draft.placements);
    }
    if (animPlayBtn) animPlayBtn.textContent = "▶ Jouer";
    if (animScrubber && clearPose) animScrubber.value = "0";
    if (animTimeEl && clearPose) animTimeEl.textContent = formatAnimTime(0, activeClip() ? clipTotalDur(activeClip()) : 1);
  }

  function activeClip() {
    const list = draft?.animations ?? [];
    if (!list.length) { selAnimId = null; return null; }
    const hit = list.find((c) => c.id === selAnimId) ?? list[0];
    selAnimId = hit.id;
    return hit;
  }

  function clipTotalDur(clip) {
    const d = Math.max(0.05, Number(clip?.duree) || 1);
    return clip?.mode === "ping_pong" ? d * 2 : d;
  }

  function syncAnimVisuals() {
    if (!asmViewer || !draft) return;
    asmViewer.setEffects(!scope ? (draft.effets ?? []) : [], draft.points ?? []);
    if (atTab === "animations" && !scope) {
      asmViewer.setAttachmentMarkers(draft.points ?? [], selPtId);
      const c = activeClip();
      if (c && (animPlaying || animTime > 0)) asmViewer.setAnimationPose(c, animTime, draft.placements);
    } else {
      asmViewer.setAttachmentMarkers([], null);
    }
  }

  function syncMarkerGizmo() {
    if (!markerTarget || !asmViewer || !draft) { asmViewer?.setMarkerGizmo(null); return; }
    if (markerTarget.kind === "pivot") {
      const clip = (draft.animations ?? []).find((c) => c.id === markerTarget.animId);
      const tr = clip?.pistes?.[markerTarget.trackIdx];
      if (!tr) { clearMarker(); return; }
      const pos = tr.pivot ?? asmViewer.placementBounds(tr.cible)?.center ?? [0, 0, 0];
      tr.pivot = [...pos];
      asmViewer.setMarkerGizmo({ position: pos, color: 0xffd166 }, (np) => {
        tr.pivot = np;
        markerInputs?.forEach((inp, i) => { if (document.activeElement !== inp) inp.value = String(np[i]); });
        dirty = true; draftEpoch++; clearTimeout(saveTimer); saveTimer = setTimeout(save, 600);
      });
    } else if (markerTarget.kind === "point") {
      const pt = (draft.points ?? []).find((x) => x.id === markerTarget.ptId);
      if (!pt) { clearMarker(); return; }
      asmViewer.setMarkerGizmo({ position: pt.position, color: 0xff8997 }, (np) => {
        pt.position = np;
        markerInputs?.forEach((inp, i) => { if (document.activeElement !== inp) inp.value = String(np[i]); });
        asmViewer.setAttachmentMarkers(draft.points ?? [], selPtId);
        dirty = true; draftEpoch++; clearTimeout(saveTimer); saveTimer = setTimeout(save, 600);
      });
    }
  }

  function togglePlayAnim() {
    const clip = activeClip();
    if (!clip) return;
    if (animPlaying) { stopAnim(false); return; }
    clearMarker(); clearShape();
    animPlaying = true;
    if (animPlayBtn) animPlayBtn.textContent = "⏸ Pause";
    const total = clipTotalDur(clip);
    if (animTime >= total) animTime = 0;
    animLastTs = performance.now();
    const tick = (now) => {
      if (!animPlaying || dead) return;
      const dt = Math.min(0.1, (now - animLastTs) / 1000) * animSpeed;
      animLastTs = now;
      animTime += dt;
      if (clip.mode === "boucle" || clip.mode === "ping_pong") {
        animTime = animTime % total;
      } else if (animTime >= total) {
        animTime = total;
        asmViewer?.setAnimationPose(clip, animTime, draft.placements);
        if (animScrubber) animScrubber.value = String(animTime);
        if (animTimeEl) animTimeEl.textContent = formatAnimTime(animTime, total);
        stopAnim(false);
        return;
      }
      asmViewer?.setAnimationPose(clip, animTime, draft.placements);
      if (animScrubber) animScrubber.value = String(animTime);
      if (animTimeEl) animTimeEl.textContent = formatAnimTime(animTime, total);
      animRaf = requestAnimationFrame(tick);
    };
    animRaf = requestAnimationFrame(tick);
  }

  function onGhostTransform(tf) {
    if (!shapeDraft) return;
    Object.assign(shapeDraft, tf);
    if (ghostInputs) {
      for (const k of ["position", "rotation", "echelle"]) {
        ghostInputs[k]?.forEach((inp, i) => { if (document.activeElement !== inp) inp.value = String(shapeDraft[k][i]); });
      }
    }
  }

  function openShapeCreator(defaultMode) {
    if (!open()) return;
    stopAnim(true);
    clearMarker();
    const center = asmViewer?.selectionCenter(scope ? [shownPlacements()[0]?.id].filter(Boolean) : selPls) ?? [0, 0, 0];
    const mode = defaultMode ?? (scope || selPls.length ? "ajouter" : "nouvelle");
    shapeDraft = {
      mode,
      forme: "box",
      nom: "",
      materiau: "",
      couleur: "#9ea7b4",
      params: { lx: 0.8, ly: 0.8, lz: 0.8, r: 0.5, h: 1, r0: 0.6, r1: 0.1, R: 0.8, ro: 0.6, ri: 0.35, segs: 24 },
      position: center,
      rotation: [0, 0, 0],
      echelle: [1, 1, 1],
      gizmo: "translate",
    };
    asmViewer?.setShapeGhost(shapeDraft, shapeDraft.gizmo, onGhostTransform);
    tabsSig = "";
    renderTabs();
    inspSig = "";
    renderInspector();
  }

  function shapeEditor(edit) {
    if (!shapeDraft) return null;
    const def = SHAPE_DEFS.find((d) => d[0] === shapeDraft.forme) ?? SHAPE_DEFS[0];
    const targetNames = scope ? [scope] : selPls;
    const canCsg = !!(scope || selPls.length);
    ghostInputs = { position: [], rotation: [], echelle: [] };

    const vecRow = (k, label, step) => {
      const inputs = [0, 1, 2].map((i) => h("input", {
        type: "number", step: String(step), value: String(shapeDraft[k][i]), disabled: !edit,
        onchange: (e) => {
          const v = Number(e.target.value);
          if (!Number.isFinite(v) || (k === "echelle" && Math.abs(v) < 1e-4)) { e.target.value = String(shapeDraft[k][i]); return; }
          shapeDraft[k][i] = v;
          asmViewer?.updateShapeGhost(shapeDraft, shapeDraft.gizmo);
        },
      }));
      ghostInputs[k] = inputs;
      return h("div.at-vec", h("span.field-label", label), inputs);
    };

    const modes = (scope ? [["ajouter", "Ajouter (+)"], ["supprimer", "Couper (−)"]] : [["nouvelle", "Nouvelle pièce"], ["ajouter", "Ajouter (+)"], ["supprimer", "Couper (−)"]]);
    const syncGhost = () => asmViewer?.updateShapeGhost(shapeDraft, shapeDraft.gizmo);

    return h("section.at-insp-sec.at-shape-box",
      h("div.at-insp-title", h("strong", "Forme simple"), h("span.spacer"),
        h("button.icon-btn", { type: "button", title: "Fermer", onclick: () => { clearShape(); inspSig = ""; renderInspector(); } }, icon("x", 14))),
      h("div.seg.at-shape-modes", modes.map(([m, l]) => h("button" + (shapeDraft.mode === m ? ".on" : ""), {
        type: "button",
        disabled: (m !== "nouvelle" && !canCsg),
        title: m !== "nouvelle" && !canCsg ? "Sélectionne d'abord une ou plusieurs sous-parties" : "",
        onclick: () => { shapeDraft.mode = m; syncGhost(); inspSig = ""; renderInspector(); },
      }, l))),
      shapeDraft.mode !== "nouvelle"
        ? h("div.muted.small", `Cible : ${targetNames.join(", ")}`)
        : h("label.at-mat-row", h("span.field-label", "Nom"),
            h("input", { type: "text", value: shapeDraft.nom, placeholder: def[0], oninput: (e) => { shapeDraft.nom = e.target.value; } })),
      h("label.at-mat-row", h("span.field-label", "Forme"),
        h("select", { value: shapeDraft.forme, onchange: (e) => { shapeDraft.forme = e.target.value; syncGhost(); inspSig = ""; renderInspector(); } },
          SHAPE_DEFS.map(([k, l]) => h("option", { value: k }, l)))),
      h("div.at-shape-grid", def[2].map(([pk, plabel, pdef]) => h("label.at-mat-row",
        h("span.field-label", plabel),
        h("input", {
          type: "number", min: pk === "segs" ? "6" : pk.startsWith("r") && def[0] === "cone" ? "0" : "0.02",
          max: pk === "segs" ? "96" : "1000", step: pk === "segs" ? "2" : "0.05",
          value: String(shapeDraft.params[pk] ?? pdef),
          oninput: (e) => {
            const v = Number(e.target.value);
            if (Number.isFinite(v) && (v > 0 || (pk.startsWith("r") && def[0] === "cone" && v >= 0))) {
              shapeDraft.params[pk] = v;
              syncGhost();
            }
          },
        })))),
      shapeDraft.mode !== "supprimer" ? h("div.at-mat-row", h("span.field-label", "Couleur"),
        colorPicker({ value: shapeDraft.couleur, fallback: "#9ea7b4", title: "Couleur de la forme",
          onInput: (hex) => { shapeDraft.couleur = hex; syncGhost(); },
          onChange: (hex) => { shapeDraft.couleur = hex; syncGhost(); } }),
        h("input", { type: "text", value: shapeDraft.materiau, placeholder: "matériau (optionnel)", oninput: (e) => { shapeDraft.materiau = e.target.value; } })) : null,
      vecRow("position", "Position (m)", 0.05),
      vecRow("rotation", "Rotation (°)", 5),
      vecRow("echelle", "Échelle", 0.05),
      h("div.at-group-actions",
        h("button.btn.small.ghost", { type: "button", onclick: () => { clearShape(); inspSig = ""; renderInspector(); } }, "Annuler"),
        h("button.btn.small.primary", {
          type: "button",
          onclick: async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            const old = btn.textContent;
            btn.textContent = "Application…";
            try {
              if (dirty || saving) { clearTimeout(saveTimer); await save(); }
              const before = pinVersions(snapDraft());
              const res = await api.atelierForme(id, {
                mode: shapeDraft.mode,
                nom: shapeDraft.nom.trim() || undefined,
                forme: shapeDraft.forme,
                params: shapeDraft.params,
                position: shapeDraft.position,
                rotation: shapeDraft.rotation,
                echelle: shapeDraft.echelle,
                couleur: shapeDraft.couleur,
                materiau: shapeDraft.materiau.trim() || undefined,
                cibles: !scope && shapeDraft.mode !== "nouvelle" ? selPls : undefined,
                piece: scope || undefined,
              });
              a = res;
              clearShape();
              dirty = false; draftRev = -1;
              syncDraft();
              recordHistory(before);
              toast("Forme appliquée", "ok");
              render();
            } catch (err) {
              toast(isMissingRoute(err) ? `Formes simples ${RESTART_HINT}.` : err.message, "error");
              btn.disabled = false;
              btn.textContent = old;
            }
          },
        }, icon("check", 13), shapeDraft.mode === "nouvelle" ? "Créer la pièce" : shapeDraft.mode === "ajouter" ? "Ajouter la matière" : "Soustraire")));
  }

  /* ---------- Inspecteur : placements, multi-sélection, transformation, matières ---------- */

  let tfInputs = null; // { position: [inputs], rotation, echelle } du placement sélectionné
  function writeTransformInputs(p) {
    if (!tfInputs || selPls.length !== 1 || selPls[0] !== p.id) return;
    for (const k of ["position", "rotation", "echelle"]) tfInputs[k].forEach((inp, i) => { if (document.activeElement !== inp) inp.value = String(p[k][i]); });
  }

  function renderInspector(focusMat) {
    if (!draft) return;
    const edit = open();
    selPls = selPls.filter((pid) => draft.placements.some((p) => p.id === pid));
    const sels = selPls.map((pid) => draft.placements.find((p) => p.id === pid)).filter(Boolean);
    const sel = sels.length === 1 ? sels[0] : null;
    inspTab = atTab === "textures" ? "textures" : atTab === "animations" ? "animations" : "pieces";
    const s = JSON.stringify([atTab, selPls, draft.placements.map((p) => p.id), draft.versions, a.statut, a.assemblage?.apercu, a.assemblage?.apercuBase, saving || dirty,
      asmViewer ? asmViewer.allMaterials().length : 0, draft.materiaux, zoneSel, texLibItems?.length ?? -1, scope, a.projection?.texture,
      !!shapeDraft, shapeDraft?.mode, shapeDraft?.forme, shapeDraft?.gizmo, texTarget, boolRemoveTool, inspTab, texMode, texSubTab, texLibCat, texApplyPbr,
      selAnimId, selPtId, animPlaying, animPresetOpen, animSubTab, animSpeed, [...animTrackKeySel.entries()], markerTarget, draft.animations, draft.points, draft.effets]);
    if (s === inspSig && !focusMat) return;
    inspSig = s;
    const ps = pieces();
    const pick = (pid, e) => {
      if (e?.shiftKey || e?.ctrlKey || e?.metaKey) {
        if (selPls.includes(pid)) selPls = selPls.filter((x) => x !== pid);
        else selPls = [...selPls, pid];
      } else {
        selPls = [pid];
      }
      pieceSel = draft.placements.find((p) => p.id === pid)?.piece ?? null;
      if (atTab === "textures") texMode = "piece";
      asmViewer?.select(atTab === "animations" ? [] : selPls, atTab === "modele" ? gizmoMode : "none");
      inspSig = "";
      renderInspector();
      renderVersions();
    };
    const toggleSel = (pid) => {
      if (selPls.includes(pid)) selPls = selPls.filter((x) => x !== pid);
      else selPls = [...selPls, pid];
      pieceSel = selPls.length ? draft.placements.find((p) => p.id === selPls[0])?.piece ?? null : null;
      asmViewer?.select(atTab === "animations" ? [] : selPls, atTab === "modele" ? gizmoMode : "none");
      inspSig = "";
      renderInspector();
      renderVersions();
    };

    const add = h("select", ps.map((p) => h("option", { value: p }, p)));
    const listEl = h("div.at-pl-list",
      draft.placements.length ? draft.placements.map((p) => {
        const idx = selPls.indexOf(p.id);
        const on = idx >= 0;
        const badge = sels.length === 2 && on ? h("span.at-ab-badge." + (idx === 0 ? "a" : "b"), idx === 0 ? "A" : "B")
          : sels.length > 2 && on ? h("span.at-ab-badge", String(idx + 1)) : null;
        return h("div.at-pl" + (on ? ".on" : ""), { onclick: (e) => pick(p.id, e) },
          h("input.at-pl-chk", { type: "checkbox", checked: on, title: "Multi-sélectionner (Maj/Ctrl+clic)", onclick: (e) => { e.stopPropagation(); toggleSel(p.id); } }),
          badge,
          h("span.at-pl-name", p.id),
          p.echelle[0] < 0 ? h("span.badge", { title: "symétrique (échelle x négative)" }, "miroir") : null,
          h("span.spacer"),
          open() ? h("button.icon-btn", { type: "button", title: `Parler de la pièce « ${p.piece} » à l'agent`, onclick: (e) => {
            e.stopPropagation();
            chatScope = { cible: "piece", piece: p.piece };
            updateChatScopeBar();
            chatTextarea?.focus();
          } }, icon("chat", 13)) : null,
          edit ? h("button.icon-btn", { type: "button", title: "Dupliquer en miroir gauche/droite", onclick: (e) => {
            e.stopPropagation();
            draft.placements.push({ ...clone(p), id: `${p.piece}-tmp${Date.now()}`, position: [-p.position[0], p.position[1], p.position[2]], rotation: [p.rotation[0], -p.rotation[1], -p.rotation[2]], echelle: [-p.echelle[0], p.echelle[1], p.echelle[2]] });
            changed(true);
          } }, icon("compare", 14)) : null,
          edit ? h("button.icon-btn", { type: "button", title: "Retirer de l'assemblage", onclick: (e) => {
            e.stopPropagation();
            draft.placements = draft.placements.filter((x) => x !== p);
            selPls = selPls.filter((x) => x !== p.id);
            asmViewer?.select(selPls);
            changed(true);
          } }, icon("x", 14)) : null);
      })
        : h("div.muted.small", "Aucune pièce placée."),
      edit ? h("div.at-pl-add", add, h("button.btn.small", { type: "button", onclick: () => {
        draft.placements.push({ id: `${add.value}-tmp${Date.now()}`, piece: add.value, position: [0, 0, 0], rotation: [0, 0, 0], echelle: [1, 1, 1] });
        changed(true);
      } }, icon("plus", 13), "Placer")) : null);

    let tf = null;
    tfInputs = null;
    if (sel) {
      const vecRow = (k, label, step) => {
        const inputs = [0, 1, 2].map((i) => h("input", {
          type: "number", step: String(step), value: String(sel[k][i]), disabled: !edit, title: `${label} ${"xyz"[i]}`,
          onchange: (e) => {
            const v = Number(e.target.value);
            if (!Number.isFinite(v) || (k === "echelle" && Math.abs(v) < 1e-4)) { e.target.value = String(sel[k][i]); return; }
            if (k === "rotation" || k === "echelle") {
              const next = [...sel[k]];
              next[i] = v;
              const tfOut = asmViewer?.setPlacementInPlace(sel.id, { [k]: next });
              if (tfOut) { Object.assign(sel, tfOut); writeTransformInputs(sel); }
              else sel[k][i] = v;
            } else {
              sel[k][i] = v;
            }
            changed();
          },
        }));
        tfInputs ??= {};
        tfInputs[k] = inputs;
        return h("div.at-vec", h("span.field-label", label), inputs);
      };
      const vs = a.versions.filter((v) => pieceOfV(v) === sel.piece);
      const used = usedVersion(sel.piece);
      tf = h("section.at-insp-sec",
        h("div.at-insp-title", h("strong", sel.id), h("span.muted.small", `pièce ${sel.piece}`)),
        vecRow("position", "Position (m)", 0.05), vecRow("rotation", "Rotation (°)", 5), vecRow("echelle", "Échelle", 0.05),
        vs.length > 1 ? h("label.at-vec", h("span.field-label", "Version"),
          h("select", { disabled: !edit, value: String(used?.n ?? ""), onchange: (e) => {
            const n = Number(e.target.value);
            if (n === vs.at(-1).n) delete draft.versions[sel.piece]; else draft.versions[sel.piece] = n;
            changed(true);
          } }, [...vs].reverse().map((v) => h("option", { value: String(v.n) }, `v${v.n}${v === vs.at(-1) ? " (dernière)" : ""}`)))) : null);
    }

    const shapeBtn = atTab === "modele" && edit ? h("button.btn.small" + (shapeDraft ? ".primary" : ".ghost"), {
      type: "button", title: "Créer une forme simple (nouvelle sous-partie, ajout ou soustraction de matière)",
      onclick: () => (shapeDraft ? (clearShape(), inspSig = "", renderInspector()) : openShapeCreator()),
    }, icon("plus", 13), "Forme") : null;

    if (scope) {
      fill(insp,
        h("section.at-insp-sec", h("div.at-insp-title", h("strong", `Pièce « ${scope} »`), h("span.spacer"),
          saving || dirty ? h("span.muted.small", "enregistrement…") : null,
          edit && atTab === "modele" ? h("button.btn.danger.ghost.small", {
            type: "button",
            title: `Supprimer définitivement la pièce « ${scope} » (un snapshot de sécurité est pris avant)`,
            onclick: () => deletePiecePermanently(scope),
          }, icon("trash", 12), "Supprimer") : null,
          h("button.btn.ghost.small", { type: "button", title: "Revenir à l'assemblage complet", onclick: () => {
            scope = null; selPls = []; clearShape(); clearMarker(); inspSig = "";
            chatScope = { cible: "assemblage", piece: scope }; render();
          } }, icon("layers", 12), "Assemblage")),
          h("div.muted.small", draft.placements.some((p) => p.piece === scope)
            ? "Réglages communs à tous ses placements dans l'assemblage."
            : "Pas encore placée dans l'assemblage : montrée à l'origine.")),
        atTab === "textures"
          ? texturesInspector(null, [], edit, focusMat)
          : [
              h("section.at-insp-sec",
                h("div.at-insp-title", h("strong", "Sculpture & formes"), h("span.spacer"), shapeBtn),
                !shapeDraft ? h("div.muted.small", "Ajoute ou soustrais une forme simple sur cette pièce, ou demande des retouches géométriques au Chef ci-contre.") : null),
              shapeEditor(edit),
            ]);
      syncTexDrag();
      return;
    }

    const showTex = showTexturesInView();
    const render = showTex ? a.assemblage?.apercu : (a.assemblage?.apercuBase || a.assemblage?.apercu);
    const renderRev = showTex || !a.assemblage?.apercuBase ? a.assemblage?.apercuRev : a.assemblage?.apercuBaseRev;
    let tabBody = null;
    if (atTab === "modele") {
      const multi = sels.length >= 2 ? multiSelectionInspector(sels, edit) : null;
      const unplacedPieces = ps.filter((x) => !draft.placements.some((p) => p.piece === x));
      tabBody = [
        h("section.at-insp-sec",
          h("div.at-insp-title", h("strong", "Pièces placées"), h("span.spacer"),
            saving || dirty ? h("span.muted.small", "enregistrement…") : null,
            sels.length >= 2 ? h("button.btn.small.ghost", { type: "button", onclick: () => { selPls = []; asmViewer?.select([]); inspSig = ""; renderInspector(); } }, "Tout désélectionner") : null,
            shapeBtn),
          listEl,
          h("div.muted.small", "Clique pour sélectionner (Maj+clic : plusieurs). Tourner pivote la pièce sur place.")),
        unplacedPieces.length && edit ? h("section.at-insp-sec",
          h("div.at-insp-title", h("strong", `Pièces non placées (${unplacedPieces.length})`)),
          h("div.at-unplaced-list", unplacedPieces.map((up) =>
            h("div.at-unplaced-row",
              h("span.mono.small", up),
              h("span.spacer"),
              h("button.btn.ghost.small", { type: "button", title: `Placer « ${up} » dans l'assemblage`, onclick: () => {
                draft.placements.push({ id: `${up}-tmp${Date.now()}`, piece: up, position: [0, 0, 0], rotation: [0, 0, 0], echelle: [1, 1, 1] });
                changed(true);
              } }, icon("plus", 12), "Placer"),
              h("button.btn.danger.ghost.small", { type: "button", title: `Supprimer définitivement « ${up} »`, onclick: () => deletePiecePermanently(up) }, icon("trash", 12), "Supprimer"))))) : null,
        shapeEditor(edit),
        multi,
        tf,
        h("details.at-fold",
          h("summary", icon("camera", 13), " Rendu three.js ", render ? h("span.badge", renderRev === a.assemblage.rev ? "à jour" : "précédent") : null),
          h("div.at-fold-body",
            h("button.btn.small.ghost", { type: "button", title: "Rendre l'assemblage en headless (three.js, ~15 s)", onclick: (e) => threeRendu(e.currentTarget) }, icon("camera", 13), "Rendre (three.js)"),
            render ? h("img.at-render", { src: fileUrl(render), alt: "Rendu three.js de l'assemblage", onclick: () => lightbox(fileUrl(render)) })
              : h("div.muted.small", "Pas encore de rendu : clique « Rendre (three.js) » ou demande au Chef."))),
      ];
    } else if (atTab === "textures") {
      tabBody = texturesInspector(sel, sels, edit, focusMat);
    } else {
      tabBody = animationsInspector(edit);
    }

    fill(insp, tabBody);
    syncTexDrag();
    syncAnimVisuals();
  }

  /** Panneau de modification groupée + booléens A±B pour 2+ sous-parties sélectionnées. */
  function multiSelectionInspector(sels, edit) {
    const deltaRow = (label, step, defVal, applyFn) => {
      const inputs = [0, 1, 2].map(() => h("input", { type: "number", step: String(step), value: String(defVal), disabled: !edit }));
      const btn = h("button.btn.small.ghost", {
        type: "button", disabled: !edit, title: `Appliquer ${label} aux ${sels.length} sous-parties`,
        onclick: () => {
          const vals = inputs.map((inp) => Number(inp.value));
          if (vals.some((v) => !Number.isFinite(v))) return;
          applyFn(vals);
          inputs.forEach((inp) => { inp.value = String(defVal); });
          changed();
        },
      }, "OK");
      return h("div.at-vec.at-vec-go", h("span.field-label", label), ...inputs, btn);
    };

    const alignAxis = (axis) => {
      const avg = Math.round((sels.reduce((s, p) => s + p.position[axis], 0) / sels.length) * 1000) / 1000;
      for (const p of sels) p.position[axis] = avg;
      changed();
    };

    const boolSection = sels.length === 2 ? (() => {
      const [pA, pB] = sels;
      const runBool = async (op) => {
        try {
          if (dirty || saving) { clearTimeout(saveTimer); await save(); }
          const before = pinVersions(snapDraft());
          a = await api.atelierBooleen(id, { op, cibleId: pA.id, outilId: pB.id, retirerOutil: boolRemoveTool });
          selPls = [pA.id];
          dirty = false; draftRev = -1;
          syncDraft();
          recordHistory(before);
          toast(op === "add" ? `Fusionné : ${pA.id} + ${pB.id}` : `Découpé : ${pA.id} − ${pB.id}`, "ok");
          render();
        } catch (err) {
          toast(isMissingRoute(err) ? `Opérations booléennes ${RESTART_HINT}.` : err.message, "error");
        }
      };
      return h("div.at-bool-box",
        h("div.at-insp-title", h("strong", "Opération booléenne"), h("span.muted.small", `${pA.id} (A) & ${pB.id} (B)`)),
        h("div.at-group-actions",
          h("button.btn.small", { type: "button", disabled: !edit, onclick: () => runBool("add") }, icon("plus", 13), "Fusionner (A + B)"),
          h("button.btn.small.warn", { type: "button", disabled: !edit, onclick: () => runBool("cut") }, icon("x", 13), "Découper (A − B)"),
          h("button.btn.small.ghost", { type: "button", disabled: !edit, title: "Échanger cible A et outil B", onclick: () => { selPls = [pB.id, pA.id]; asmViewer?.select(selPls, gizmoMode); inspSig = ""; renderInspector(); } }, "Inverser A ↔ B")),
        h("label.small.simp-check", h("input", { type: "checkbox", checked: boolRemoveTool, disabled: !edit, onchange: (e) => { boolRemoveTool = e.target.checked; } }), " Retirer B de l'assemblage après l'opération"));
    })() : null;

    return h("section.at-insp-sec",
      h("div.at-insp-title", h("strong", `Sélection (${sels.length} sous-parties)`), h("span.muted.small", sels.map((p) => p.id).join(" · "))),
      deltaRow("Δ Pos. (m)", 0.05, 0, ([dx, dy, dz]) => { for (const p of sels) { p.position[0] += dx; p.position[1] += dy; p.position[2] += dz; } }),
      deltaRow("Δ Rot. (°)", 5, 0, ([rx, ry, rz]) => {
        for (const p of sels) {
          const next = [p.rotation[0] + rx, p.rotation[1] + ry, p.rotation[2] + rz];
          const tfOut = asmViewer?.setPlacementInPlace(p.id, { rotation: next });
          if (tfOut) Object.assign(p, tfOut);
          else p.rotation = next;
        }
      }),
      deltaRow("× Échelle", 0.05, 1, ([sx, sy, sz]) => {
        if (Math.abs(sx) < 1e-4 || Math.abs(sy) < 1e-4 || Math.abs(sz) < 1e-4) return;
        for (const p of sels) {
          const next = [p.echelle[0] * sx, p.echelle[1] * sy, p.echelle[2] * sz];
          const tfOut = asmViewer?.setPlacementInPlace(p.id, { echelle: next });
          if (tfOut) Object.assign(p, tfOut);
          else p.echelle = next;
        }
      }),
      h("div.at-group-actions",
        edit ? h("button.btn.small.ghost", { type: "button", onclick: () => {
          for (const p of sels) draft.placements.push({ ...clone(p), id: `${p.piece}-tmp${Date.now()}-${Math.random()}` });
          changed(true);
        } }, icon("plus", 12), "Dupliquer") : null,
        edit ? h("button.btn.small.ghost", { type: "button", title: "Dupliquer en miroir X", onclick: () => {
          for (const p of sels) draft.placements.push({ ...clone(p), id: `${p.piece}-tmp${Date.now()}-${Math.random()}`, position: [-p.position[0], p.position[1], p.position[2]], rotation: [p.rotation[0], -p.rotation[1], -p.rotation[2]], echelle: [-p.echelle[0], p.echelle[1], p.echelle[2]] });
          changed(true);
        } }, icon("compare", 12), "Miroir X") : null,
        edit ? h("button.btn.small.ghost", { type: "button", onclick: () => alignAxis(0) }, "Aligner X") : null,
        edit ? h("button.btn.small.ghost", { type: "button", onclick: () => alignAxis(1) }, "Aligner Y") : null,
        edit ? h("button.btn.small.ghost", { type: "button", onclick: () => alignAxis(2) }, "Aligner Z") : null,
        edit ? h("button.btn.small.danger.ghost", { type: "button", onclick: () => {
          const drop = new Set(selPls);
          draft.placements = draft.placements.filter((x) => !drop.has(x.id));
          selPls = [];
          asmViewer?.select([]);
          changed(true);
        } }, icon("trash", 12), "Retirer") : null),
      boolSection);
  }

  function multiMaterialsInspector(sels, edit) {
    const uniquePieces = [...new Set(sels.map((p) => p.piece))];
    const groupMats = uniquePieces.flatMap((piece) => (asmViewer?.materialsOf(piece) ?? []).map((m) => ({ piece, name: m.name, key: `${piece}/${m.name}` })));
    const groupPseudoZone = { key: `sel:${uniquePieces.join(",")}`, nom: `${uniquePieces.length} pièces`, couleur: "#ffffff", membres: groupMats };
    const groupMatBlock = groupMats.length ? h("section.at-insp-sec",
      h("div.at-insp-title", h("strong", `Matières des ${sels.length} sous-parties`), h("span.muted.small", uniquePieces.join(", "))),
      h("div.at-pbr-presets", PBR_PRESETS.map((p) => h("button.btn.small.ghost", {
        type: "button", disabled: !edit,
        onclick: () => { setZone(groupPseudoZone, { metal: p.metal, rugosite: p.rugosite, ...(p.emission ? { emission: p.emission } : {}) }); changed(); },
      }, p.label))),
      h("div.at-mat-row", h("span.field-label", "Couleur"),
        colorPicker({
          value: common(groupPseudoZone, "couleur") ?? "#cccccc", fallback: "#cccccc", disabled: !edit,
          onInput: (hex) => { setZone(groupPseudoZone, { couleur: hex }); live(); },
          onChange: (hex) => { setZone(groupPseudoZone, { couleur: hex }); changed(); },
        }),
        edit && groupMats.some((m) => draft.materiaux[m.key]?.texture) ? h("button.btn.ghost.small", { type: "button", onclick: () => { setZone(groupPseudoZone, { texture: null }); changed(); } }, "Retirer textures") : null),
      h("div.at-mat-row", h("span.field-label", "Émission"),
        colorPicker({
          value: common(groupPseudoZone, "emission") ?? "", allowEmpty: true, fallback: "#000000", disabled: !edit,
          onInput: (hex) => { setZone(groupPseudoZone, { emission: hex || null }); live(); },
          onChange: (hex) => { setZone(groupPseudoZone, { emission: hex || null }); changed(); },
        }))) : null;
    return [groupMatBlock, ...uniquePieces.map((piece) => materialEditors(piece, edit, null))];
  }

  function animationsInspector(edit) {
    draft.animations ??= [];
    draft.points ??= [];
    draft.effets ??= [];
    const list = draft.animations;
    const effs = draft.effets;
    const pts = draft.points;
    const clip = activeClip();
    const total = clip ? clipTotalDur(clip) : 1;
    const effIds = new Set(effs.map((e) => e.id));
    const MODE_BADGE = { bascule: "bascule", boucle: "boucle", ping_pong: "ping-pong", une_fois: "1×", parametre: "0..1" };

    const scrubTo = (tSec) => {
      if (!clip) return;
      if (animPlaying) stopAnim(false);
      animTime = Math.max(0, Math.min(total, tSec));
      if (animScrubber) animScrubber.value = String(animTime);
      if (animTimeEl) animTimeEl.textContent = formatAnimTime(animTime, total);
      asmViewer?.setAnimationPose(clip, animTime, draft.placements);
    };

    const liveAnimVisual = () => {
      dirty = true;
      draftEpoch++;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(save, 600);
      syncAnimVisuals();
    };

    const addClipPreset = (presetKey) => {
      const def = ANIM_PRESETS.find((x) => x[0] === presetKey) ?? ANIM_PRESETS[0];
      const baseId = def[0] === "libre" ? "animation" : def[0];
      const used = new Set(list.map((c) => c.id));
      let cid = baseId;
      for (let i = 2; used.has(cid); i++) cid = `${baseId}_${i}`;
      const targetId = primaryPl() ?? draft.placements[0]?.id ?? effs[0]?.id;
      if (!targetId) { toast("Place d'abord une pièce ou ajoute un effet.", "error"); return; }
      const b = asmViewer?.placementBounds(targetId);
      const endPose = clone(def[5]);
      const newClip = {
        id: cid,
        nom: cid,
        mode: def[2],
        duree: def[3],
        lissage: def[4],
        description: "",
        pistes: [{
          cible: targetId,
          ...(b ? { pivot: b.center } : {}),
          cles: [{ t: 0, position: [0, 0, 0], rotation: [0, 0, 0], echelle: [1, 1, 1] }, { t: 1, ...endPose }],
        }],
      };
      list.push(newClip);
      selAnimId = cid;
      animSubTab = "clip";
      animPresetOpen = false;
      stopAnim(true);
      changed();
    };

    const uniqueTicks = clip
      ? [...new Set(clip.pistes.flatMap((tr) => (tr.cles ?? []).map((k) => Math.max(0, Math.min(1, Number(k.t) || 0)))))].sort((a, b) => a - b)
      : [];

    const headerSec = h("section.at-insp-sec.at-anim-top",
      h("div.at-insp-title", h("strong", "Animations"), h("span.spacer"),
        saving || dirty ? h("span.muted.small", "enregistrement…") : null,
        edit ? h("button.btn.small" + (animPresetOpen ? ".primary" : ""), { type: "button", onclick: () => { animPresetOpen = !animPresetOpen; inspSig = ""; renderInspector(); } }, icon("plus", 13), "Nouvelle") : null),
      animPresetOpen || (!list.length && animSubTab === "clip") ? h("div.at-anim-presets",
        h("div.muted.small", "Choisis un comportement générique (modifiable ensuite) :"),
        h("div.at-group-actions", ANIM_PRESETS.map(([k, lbl, , , , , hint]) =>
          h("button.btn.small.ghost", { type: "button", disabled: !edit || (!draft.placements.length && !effs.length), title: hint, onclick: () => addClipPreset(k) }, lbl)))) : null,
      list.length ? [
        h("div.at-anim-clips", list.map((c) => h("span.at-anim-pill" + (c.id === clip?.id ? ".on" : ""),
          h("button.btn.small.ghost", {
            type: "button",
            onclick: () => { stopAnim(true); clearMarker(); selAnimId = c.id; animSubTab = "clip"; inspSig = ""; renderInspector(); },
          }, c.nom, h("span.at-anim-mode-tag", MODE_BADGE[c.mode] || c.mode)),
          edit ? h("button.at-anim-pill-del", {
            type: "button",
            title: `Supprimer l'animation « ${c.nom} »`,
            onclick: (e) => { e.stopPropagation(); deleteAnimationPermanently(c); },
          }, icon("x", 11)) : null))),
        clip ? (() => {
          animTime = Math.min(animTime, total);
          animPlayBtn = h("button.btn.small.primary", { type: "button", onclick: togglePlayAnim }, animPlaying ? "⏸ Pause" : "▶ Jouer");
          animScrubber = h("input", {
            type: "range", min: "0", max: String(total), step: "0.01", value: String(animTime),
            oninput: (e) => scrubTo(Number(e.target.value)),
          });
          animTimeEl = h("span.at-val", formatAnimTime(animTime, total));
          return h("div.at-anim-player-box",
            h("div.at-anim-player",
              animPlayBtn,
              h("button.btn.small.ghost", { type: "button", title: "Revenir au repos (t=0)", onclick: () => stopAnim(true) }, "⏹"),
              h("select.at-anim-speed", {
                title: "Vitesse de lecture",
                value: String(animSpeed),
                onchange: (e) => { animSpeed = Number(e.target.value) || 1; },
              }, [0.25, 0.5, 1, 2].map((sp) => h("option", { value: String(sp) }, `${sp}×`))),
              h("span.spacer"),
              animTimeEl),
            h("div.at-timeline-wrap",
              uniqueTicks.length ? h("div.at-timeline-ticks", uniqueTicks.map((tk) =>
                h("button.at-timeline-tick", {
                  type: "button",
                  style: { left: `${tk * 100}%` },
                  title: `Clé à ${Math.round(tk * 100)}%`,
                  onclick: () => scrubTo(tk * total),
                }))) : null,
              animScrubber),
            h("div.at-anim-jumps",
              [0, 0.25, 0.5, 0.75, 1].map((fr) => h("button.btn.small.ghost" + (Math.abs((total > 0 ? animTime / total : 0) - fr) < 0.02 ? ".on" : ""), {
                type: "button",
                onclick: () => scrubTo(fr * total),
              }, `${Math.round(fr * 100)}%`))));
        })() : null,
      ] : h("div.muted.small", "Aucun clip : crée une animation ou bascule vers Effets / Points."),
      h("div.seg.at-insp-tabs",
        h("button" + (animSubTab === "clip" ? ".on" : ""), { type: "button", onclick: () => { animSubTab = "clip"; inspSig = ""; renderInspector(); } }, icon("film", 13), " Clip & Pistes"),
        h("button" + (animSubTab === "effets" ? ".on" : ""), { type: "button", onclick: () => { animSubTab = "effets"; inspSig = ""; renderInspector(); } }, icon("sparkles", 13), ` Effets (${effs.length})`),
        h("button" + (animSubTab === "points" ? ".on" : ""), { type: "button", onclick: () => { animSubTab = "points"; inspSig = ""; renderInspector(); } }, icon("crosshair", 13), ` Points (${pts.length})`)));

    const vecInputRow = (label, curArr, step, onChange, { isScale = false } = {}) =>
      h("div.at-vec", h("span.field-label", label), [0, 1, 2].map((i) => h("input", {
        type: "number", step: String(step), value: String(curArr?.[i] ?? (isScale ? 1 : 0)), disabled: !edit,
        onchange: (e) => {
          const v = Number(e.target.value);
          if (!Number.isFinite(v) || (isScale && Math.abs(v) < 1e-4)) { e.target.value = String(curArr?.[i] ?? (isScale ? 1 : 0)); return; }
          onChange(i, v);
        },
      })));

    let subBody = null;

    if (animSubTab === "clip") {
      if (!clip) {
        subBody = h("section.at-insp-sec", h("div.muted.small", "Sélectionne ou crée un clip d'animation ci-dessus pour éditer ses pistes et ses clés."));
      } else {
        const pieceOpts = draft.placements.map((p) => h("option", { value: p.id, selected: p.id === primaryPl() }, p.id));
        const effOpts = effs.map((ef) => h("option", { value: ef.id }, ef.id));
        const addTargetSel = h("select",
          pieceOpts.length ? h("optgroup", { label: "Pièces" }, pieceOpts) : null,
          effOpts.length ? h("optgroup", { label: "Effets" }, effOpts) : null);

        const pivotBounds = (pid, side) => {
          const b = asmViewer?.placementBounds(pid);
          if (!b) return [0, 0, 0];
          const [x0, y0, z0] = b.min, [x1, y1, z1] = b.max, c = b.center;
          if (side === "haut") return [c[0], y1, c[2]];
          if (side === "bas") return [c[0], y0, c[2]];
          if (side === "avant") return [c[0], c[1], z0];
          if (side === "arriere") return [c[0], c[1], z1];
          if (side === "gauche") return [x0, c[1], c[2]];
          if (side === "droite") return [x1, c[1], c[2]];
          return c;
        };
        const ensureTwoKeys = (tr) => {
          if (!tr.cles.length) tr.cles.push({ t: 0, position: [0, 0, 0], rotation: [0, 0, 0], echelle: [1, 1, 1] });
          if (tr.cles.length === 1) tr.cles.push({ t: 1, position: [0, 0, 0], rotation: [0, 0, 0], echelle: [1, 1, 1] });
          tr.cles.sort((a, b) => a.t - b.t);
          tr.cles[0].t = 0;
          tr.cles[tr.cles.length - 1].t = 1;
        };
        const lerpVec = (a3, b3, alpha, def) => [0, 1, 2].map((i) => {
          const av = a3?.[i] ?? def[i], bv = b3?.[i] ?? def[i];
          return Math.round((av + (bv - av) * alpha) * 1000) / 1000;
        });
        const insertMidKey = (tr, rawT) => {
          const t = Math.max(0.05, Math.min(0.95, Math.round(rawT * 100) / 100));
          const usedT = new Set(tr.cles.map((k) => Math.round(k.t * 100) / 100));
          let chosen = t;
          if (usedT.has(chosen)) chosen = !usedT.has(0.5) ? 0.5 : Math.min(0.95, chosen + 0.1);
          const before = [...tr.cles].reverse().find((k) => k.t <= chosen) ?? tr.cles[0];
          const after = tr.cles.find((k) => k.t >= chosen) ?? tr.cles[tr.cles.length - 1];
          const span = Math.max(1e-4, after.t - before.t);
          const alpha = (chosen - before.t) / span;
          const nk = {
            t: chosen,
            position: lerpVec(before.position, after.position, alpha, [0, 0, 0]),
            rotation: lerpVec(before.rotation, after.rotation, alpha, [0, 0, 0]),
            echelle: lerpVec(before.echelle, after.echelle, alpha, [1, 1, 1]),
          };
          tr.cles.push(nk);
          tr.cles.sort((a, b) => a.t - b.t);
          return tr.cles.indexOf(nk);
        };

        subBody = h("section.at-insp-sec",
          h("div.at-insp-title", h("strong", clip.nom), h("span.muted.small", `${clip.mode} · ${clip.duree} s`), h("span.spacer"),
            edit ? h("button.btn.danger.ghost.small", {
              type: "button",
              title: `Supprimer définitivement l'animation « ${clip.nom} » (un snapshot de sécurité est pris avant)`,
              onclick: () => deleteAnimationPermanently(clip),
            }, icon("trash", 12), "Supprimer") : null),
          h("div.at-anim-meta-grid",
            h("label.at-field-col", h("span.field-label", "Nom"),
              h("input", { type: "text", value: clip.nom, disabled: !edit, onchange: (e) => { const v = e.target.value.trim(); if (v) { clip.nom = v; changed(); } } })),
            h("label.at-field-col", h("span.field-label", "Durée (s)"),
              h("input", { type: "number", min: "0.05", max: "120", step: "0.1", value: String(clip.duree), disabled: !edit, onchange: (e) => { const v = Number(e.target.value); if (v >= 0.05 && v <= 120) { stopAnim(true); clip.duree = v; changed(); } } })),
            h("label.at-field-col", h("span.field-label", "Mode"),
              h("select", { disabled: !edit, value: clip.mode, onchange: (e) => { stopAnim(true); clip.mode = e.target.value; changed(); } },
                [["bascule", "Bascule"], ["boucle", "Boucle"], ["ping_pong", "Ping-pong"], ["une_fois", "Une fois"], ["parametre", "Jeu (0..1)"]].map(([k, l]) => h("option", { value: k }, l)))),
            h("label.at-field-col", h("span.field-label", "Lissage"),
              h("select", { disabled: !edit, value: clip.lissage, onchange: (e) => { clip.lissage = e.target.value; changed(); } },
                [["smooth", "Doux"], ["linear", "Linéaire"], ["ease_in", "Accéléré"], ["ease_out", "Décéléré"]].map(([k, l]) => h("option", { value: k }, l)))),
            h("label.at-field-col.span2", h("span.field-label", "Déclencheur"),
              h("input", { type: "text", value: clip.description ?? "", placeholder: "ex. touche G, en vol, boost 0..1…", disabled: !edit, onchange: (e) => { clip.description = e.target.value.trim() || undefined; changed(); } }))),
          h("div.at-insp-title", h("strong.small", `Pistes (${clip.pistes.length})`), h("span.spacer"),
            edit && (draft.placements.length || effs.length) ? [addTargetSel, h("button.btn.small.ghost", { type: "button", onclick: () => {
              const cId = addTargetSel.value;
              const isEff = effIds.has(cId);
              const b = !isEff ? asmViewer?.placementBounds(cId) : null;
              clip.pistes.push({
                cible: cId,
                ...(b ? { pivot: b.center } : {}),
                cles: [{ t: 0, position: [0, 0, 0], rotation: [0, 0, 0], echelle: [1, 1, 1] }, { t: 1, position: [0, 0, 0], rotation: isEff ? [0, 0, 0] : [90, 0, 0], echelle: [1, 1, 1] }],
              });
              changed();
            } }, icon("plus", 12), "Piste")] : null),
          clip.pistes.map((tr, ti) => {
            ensureTwoKeys(tr);
            const trackKey = `${clip.id}:${ti}`;
            let ki = animTrackKeySel.get(trackKey);
            if (ki === undefined || ki < 0 || ki >= tr.cles.length) ki = tr.cles.length - 1;
            animTrackKeySel.set(trackKey, ki);
            const activeKey = tr.cles[ki];
            const isStart = ki === 0;
            const isEnd = ki === tr.cles.length - 1;
            const isMid = !isStart && !isEnd;
            const isEffTarget = effIds.has(tr.cible);

            const isPivotPick = markerTarget?.kind === "pivot" && markerTarget.animId === clip.id && markerTarget.trackIdx === ti;
            const pv = tr.pivot ?? asmViewer?.placementBounds(tr.cible)?.center ?? [0, 0, 0];
            const pvInputs = [0, 1, 2].map((i) => h("input", {
              type: "number", step: "0.05", value: String(pv[i] ?? 0), disabled: !edit,
              onchange: (e) => {
                const v = Number(e.target.value);
                if (!Number.isFinite(v)) return;
                tr.pivot = [...pv]; tr.pivot[i] = v;
                if (isPivotPick) syncMarkerGizmo();
                changed();
              },
            }));
            if (isPivotPick) markerInputs = pvInputs;

            const keyVec = (keyObj, prop, label, step, def) =>
              vecInputRow(label, keyObj[prop] ?? def, step, (i, v) => {
                const arr = [...(keyObj[prop] ?? def)];
                arr[i] = v;
                keyObj[prop] = arr;
                scrubTo(keyObj.t * total);
                changed();
              }, { isScale: prop === "echelle" });

            return h("div.at-anim-track",
              h("div.at-mat-head",
                h("strong.mono.small", tr.cible),
                h("span.badge", isEffTarget ? "effet" : "pièce"),
                h("span.spacer"),
                edit && clip.pistes.length > 1 ? h("button.icon-btn", { type: "button", title: "Retirer cette piste", onclick: () => { clearMarker(); clip.pistes.splice(ti, 1); changed(); } }, icon("x", 13)) : null),
              !isEffTarget ? h("details.at-fold", { open: isPivotPick },
                h("summary", `Pivot (${pv.map((n) => Number(n).toFixed(2)).join(", ")})`),
                h("div.at-fold-body",
                  h("div.at-pivot-row",
                    h("div.at-pivot-presets", [["centre", "Centre"], ["haut", "Haut"], ["bas", "Bas"], ["avant", "Avant"], ["arriere", "Arrière"], ["gauche", "G"], ["droite", "D"]].map(([side, lbl]) =>
                      h("button.btn.ghost.small", { type: "button", disabled: !edit, onclick: () => {
                        tr.pivot = pivotBounds(tr.cible, side);
                        if (isPivotPick) syncMarkerGizmo();
                        changed();
                      } }, lbl)),
                    edit ? h("button.btn.small" + (isPivotPick ? ".primary" : ".ghost"), { type: "button", title: "Placer le pivot au gizmo dans la vue 3D", onclick: () => {
                      if (isPivotPick) clearMarker();
                      else { stopAnim(true); clearShape(); markerTarget = { kind: "pivot", animId: clip.id, trackIdx: ti }; syncMarkerGizmo(); }
                      inspSig = ""; renderInspector();
                    } }, icon("crosshair", 12), isPivotPick ? "OK" : "Gizmo") : null)),
                  h("div.at-vec", h("span.field-label", "XYZ (m)"), pvInputs))) : null,
              h("div.at-key-strip",
                tr.cles.map((kObj, idx) => h("button.btn.small.at-key-pill" + (idx === ki ? ".primary" : ".ghost"), {
                  type: "button",
                  title: idx === 0 ? "Pose de départ (t=0)" : idx === tr.cles.length - 1 ? "Pose finale (t=1)" : `Clé intermédiaire t=${kObj.t}`,
                  onclick: () => { animTrackKeySel.set(trackKey, idx); scrubTo(kObj.t * total); inspSig = ""; renderInspector(); },
                }, `${Math.round(kObj.t * 100)}%`)),
                edit ? h("button.btn.small.ghost", {
                  type: "button",
                  title: "Insérer une clé à l'instant courant de la timeline",
                  onclick: () => {
                    const curFrac = total > 0 ? animTime / total : 0.5;
                    const newIdx = insertMidKey(tr, curFrac > 0.05 && curFrac < 0.95 ? curFrac : 0.5);
                    animTrackKeySel.set(trackKey, newIdx);
                    changed();
                  },
                }, icon("plus", 11), "Clé") : null),
              h("div.at-key-ed",
                h("div.at-mat-head",
                  isMid
                    ? [h("span.field-label", "Instant"), h("input", {
                        type: "number", min: "0.01", max: "0.99", step: "0.05", value: String(activeKey.t), disabled: !edit, style: { width: "74px" },
                        onchange: (e) => {
                          const v = Number(e.target.value);
                          if (v > 0 && v < 1) {
                            activeKey.t = Math.round(v * 1000) / 1000;
                            tr.cles.sort((a, b) => a.t - b.t);
                            animTrackKeySel.set(trackKey, tr.cles.indexOf(activeKey));
                            changed();
                          }
                        },
                      })]
                    : h("strong.small", isStart ? "Pose de départ (t = 0)" : "Pose finale (t = 1)"),
                  h("span.spacer"),
                  edit && isMid ? h("button.btn.danger.ghost.small", {
                    type: "button",
                    onclick: () => { tr.cles.splice(ki, 1); animTrackKeySel.set(trackKey, Math.max(0, ki - 1)); changed(); },
                  }, icon("trash", 11), "Suppr. clé") : null),
                keyVec(activeKey, "position", "Position (m)", 0.05, [0, 0, 0]),
                keyVec(activeKey, "rotation", "Rotation (°)", 5, [0, 0, 0]),
                keyVec(activeKey, "echelle", "Échelle", 0.05, [1, 1, 1]),
                h("label.small.simp-check",
                  h("input", {
                    type: "checkbox", checked: activeKey.visible === false, disabled: !edit,
                    onchange: (e) => {
                      if (e.target.checked) activeKey.visible = false;
                      else delete activeKey.visible;
                      scrubTo(activeKey.t * total);
                      changed();
                    },
                  }),
                  ` Cacher à cet instant (${Math.round(activeKey.t * 100)}%)`)));
          }));
      }
    } else if (animSubTab === "effets") {
      const addEffect = () => {
        const used = new Set(effs.map((e) => e.id));
        let eid = "effet_1";
        for (let i = 2; used.has(eid); i++) eid = `effet_${i}`;
        const parent = primaryPl() ?? draft.placements[0]?.id ?? undefined;
        effs.push({
          id: eid,
          forme: "cone",
          ...(parent ? { parent } : {}),
          position: [0, 0, 0],
          rotation: [0, 0, 0],
          dimensions: [0.35, 0.35, 1.2],
          ancre: "base_avant",
          couleur: "#44ccff",
          couleurFin: "#0055ff",
          opacite: 0.85,
          visibleAuRepos: false,
        });
        changed();
      };
      const parentSelect = (ef) => h("select", {
        disabled: !edit, value: ef.parent ?? "",
        onchange: (e) => { ef.parent = e.target.value || undefined; liveAnimVisual(); changed(); },
      },
      h("option", { value: "" }, "(racine)"),
      pts.length ? h("optgroup", { label: "Points d'attache" }, pts.map((pt) => h("option", { value: pt.id }, pt.id))) : null,
      draft.placements.length ? h("optgroup", { label: "Pièces" }, draft.placements.map((p) => h("option", { value: p.id }, p.id))) : null);

      subBody = h("section.at-insp-sec",
        h("div.at-insp-title",
          h("strong", `Effets d'animation (${effs.length})`),
          h("span.spacer"),
          edit ? h("button.btn.small.primary", { type: "button", onclick: addEffect }, icon("plus", 12), "Effet") : null),
        effs.length ? null : h("div.muted.small", "Géométries légères (cônes, anneaux, cylindres…) animées en taille, couleur ou visibilité sans alourdir le modèle 3D."),
        effs.map((ef) => {
          const opOut = h("span.at-val", (ef.opacite ?? 0.85).toFixed(2));
          const grad = ef.couleurFin ? `linear-gradient(90deg, ${ef.couleur}, ${ef.couleurFin})` : ef.couleur;
          const alreadyInClip = clip ? clip.pistes.some((t) => t.cible === ef.id) : true;
          return h("div.at-anim-track",
            h("div.at-mat-head",
              h("span.at-eff-swatch", { style: { background: grad } }),
              h("input", {
                type: "text", value: ef.id, disabled: !edit, style: { width: "110px" },
                onchange: (e) => {
                  const v = e.target.value.trim();
                  if (!v || (v !== ef.id && effs.some((x) => x.id === v))) { e.target.value = ef.id; return; }
                  for (const c of list) for (const tr of c.pistes) if (tr.cible === ef.id) tr.cible = v;
                  ef.id = v;
                  changed();
                },
              }),
              h("select", { disabled: !edit, value: ef.forme, onchange: (e) => { ef.forme = e.target.value; changed(); } },
                [["cone", "Cône"], ["cylindre", "Cylindre"], ["sphere", "Sphère"], ["anneau", "Anneau"], ["plan", "Plan"]].map(([k, l]) => h("option", { value: k }, l))),
              h("span.spacer"),
              edit ? h("button.icon-btn", { type: "button", title: `Supprimer l'effet « ${ef.id} »`, onclick: () => deleteEffectPermanently(ef) }, icon("trash", 13)) : null),
            h("div.at-anim-meta-grid",
              h("label.at-field-col", h("span.field-label", "Parent"), parentSelect(ef)),
              h("label.at-field-col", h("span.field-label", "Ancre"),
                h("select", { disabled: !edit, value: ef.ancre ?? "base_avant", onchange: (e) => { ef.ancre = e.target.value; changed(); } },
                  [["base_avant", "Base → -Z"], ["base_arriere", "Base → +Z"], ["centre", "Centre"], ["base_bas", "Base → +Y"]].map(([k, l]) => h("option", { value: k }, l))))),
            vecInputRow("Dim. X/Y/Z", ef.dimensions ?? [0.3, 0.3, 1], 0.05, (i, v) => {
              const arr = [...(ef.dimensions ?? [0.3, 0.3, 1])]; arr[i] = Math.max(0.01, v); ef.dimensions = arr; liveAnimVisual(); changed();
            }, { isScale: true }),
            vecInputRow("Position", ef.position ?? [0, 0, 0], 0.05, (i, v) => {
              const arr = [...(ef.position ?? [0, 0, 0])]; arr[i] = v; ef.position = arr; liveAnimVisual(); changed();
            }),
            vecInputRow("Rotation (°)", ef.rotation ?? [0, 0, 0], 5, (i, v) => {
              const arr = [...(ef.rotation ?? [0, 0, 0])]; arr[i] = v; ef.rotation = arr; liveAnimVisual(); changed();
            }),
            h("div.at-eff-colors",
              h("label.small", "Base ", colorPicker({
                value: ef.couleur || "#44ccff", fallback: "#44ccff", disabled: !edit, title: "Couleur de base",
                onInput: (hex) => { ef.couleur = hex; liveAnimVisual(); },
                onChange: (hex) => { ef.couleur = hex; changed(); },
              })),
              h("label.small", "Pointe ", colorPicker({
                value: ef.couleurFin ?? "", allowEmpty: true, fallback: ef.couleur || "#0055ff", disabled: !edit, title: "Couleur de pointe (dégradé)",
                onInput: (hex) => { if (hex) ef.couleurFin = hex; else delete ef.couleurFin; liveAnimVisual(); },
                onChange: (hex) => { if (hex) ef.couleurFin = hex; else delete ef.couleurFin; changed(); },
              })),
              h("label.small", "Émission ", colorPicker({
                value: ef.emission ?? "", allowEmpty: true, fallback: ef.couleur || "#38d9ff", disabled: !edit, title: "Couleur d'émission",
                onInput: (hex) => { if (hex) ef.emission = hex; else delete ef.emission; liveAnimVisual(); },
                onChange: (hex) => { if (hex) ef.emission = hex; else delete ef.emission; changed(); },
              }))),
            h("label.at-mat-row", h("span.field-label", "Opacité"),
              h("input", {
                type: "range", min: "0.05", max: "1", step: "0.01", value: String(ef.opacite ?? 0.85), disabled: !edit,
                oninput: (e) => { const v = Number(e.target.value); ef.opacite = v; opOut.textContent = v.toFixed(2); liveAnimVisual(); },
                onchange: () => changed(),
              }), opOut),
            h("div.at-group-actions",
              h("label.small.simp-check",
                h("input", { type: "checkbox", checked: !!ef.visibleAuRepos, disabled: !edit, onchange: (e) => { ef.visibleAuRepos = e.target.checked; liveAnimVisual(); changed(); } }),
                " Visible au repos"),
              h("span.spacer"),
              edit && clip && !alreadyInClip ? h("button.btn.small.ghost", {
                type: "button",
                onclick: () => {
                  clip.pistes.push({
                    cible: ef.id,
                    cles: [
                      { t: 0, position: [0, 0, 0], rotation: [0, 0, 0], echelle: [1, 1, 1], visible: !!ef.visibleAuRepos },
                      { t: 1, position: [0, 0, 0], rotation: [0, 0, 0], echelle: [1, 1, 1.5], visible: true },
                    ],
                  });
                  animSubTab = "clip";
                  changed();
                },
              }, icon("plus", 11), `Animer dans ${clip.nom}`) : null));
        }));
    } else {
      subBody = h("section.at-insp-sec",
        h("div.at-insp-title",
          h("strong", `Points d'attache (${pts.length})`),
          h("span.spacer"),
          edit ? h("button.btn.small.primary", { type: "button", onclick: () => {
            const used = new Set(pts.map((p) => p.id));
            let pid = "point_1";
            for (let i = 2; used.has(pid); i++) pid = `point_${i}`;
            const center = asmViewer?.selectionCenter(selPls) ?? [0, 0, 0];
            pts.push({ id: pid, ...(primaryPl() ? { parent: primaryPl() } : {}), position: center, rotation: [0, 0, 0], role: "" });
            selPtId = pid;
            changed();
          } }, icon("plus", 12), "Point") : null),
        pts.length ? null : h("div.muted.small", "Points nommés exportés dans le .glb (propulseurs, lumières, projectiles, caméra…)."),
        pts.map((pt, pi) => {
          const isPick = markerTarget?.kind === "point" && markerTarget.ptId === pt.id;
          const pInputs = [0, 1, 2].map((i) => h("input", {
            type: "number", step: "0.05", value: String(pt.position[i]), disabled: !edit,
            onchange: (e) => { const v = Number(e.target.value); if (Number.isFinite(v)) { pt.position[i] = v; if (isPick) syncMarkerGizmo(); changed(); } },
          }));
          if (isPick) markerInputs = pInputs;
          return h("div.at-anim-track" + (pt.id === selPtId ? ".on" : ""), { onclick: () => { if (selPtId !== pt.id) { selPtId = pt.id; syncAnimVisuals(); } } },
            h("div.at-mat-head",
              h("input", { type: "text", value: pt.id, disabled: !edit, style: { width: "130px" }, onchange: (e) => { const v = e.target.value.trim(); if (v) { pt.id = v; selPtId = v; changed(); } } }),
              edit ? h("button.btn.small" + (isPick ? ".primary" : ".ghost"), { type: "button", title: "Déplacer ce point au gizmo 3D", onclick: (e) => {
                e.stopPropagation();
                if (isPick) clearMarker();
                else { stopAnim(true); clearShape(); selPtId = pt.id; markerTarget = { kind: "point", ptId: pt.id }; syncMarkerGizmo(); }
                inspSig = ""; renderInspector();
              } }, icon("crosshair", 12), isPick ? "OK" : "Gizmo") : null,
              h("span.spacer"),
              edit ? h("button.icon-btn", { type: "button", onclick: (e) => { e.stopPropagation(); if (isPick) clearMarker(); pts.splice(pi, 1); changed(); } }, icon("trash", 12)) : null),
            h("div.at-anim-meta-grid",
              h("label.at-field-col", h("span.field-label", "Parent"),
                h("select", { disabled: !edit, value: pt.parent ?? "", onchange: (e) => { pt.parent = e.target.value || undefined; changed(); } },
                  h("option", { value: "" }, "(racine)"),
                  draft.placements.map((p) => h("option", { value: p.id }, p.id)))),
              h("label.at-field-col", h("span.field-label", "Rôle"),
                h("input", { type: "text", value: pt.role ?? "", placeholder: "effet, lumière, caméra…", disabled: !edit, onchange: (e) => { pt.role = e.target.value.trim() || undefined; changed(); } }))),
            h("div.at-vec", h("span.field-label", "Position (m)"), pInputs));
        }));
    }

    return [headerSec, subBody];
  }

  /** Charge la bibliothèque persistante de textures (intégrées + utilisateur + atelier/jeu). */
  function loadTexLib(force = false) {
    if ((texLibItems && !force) || texLibLoading) return;
    texLibLoading = true;
    api.textureLibrary({ atelierId: id }).then((r) => {
      texLibItems = r.textures ?? [];
      texLibCats = r.categories ?? [];
    }).catch(() => {
      if (!texLibItems) texLibItems = [];
    }).finally(() => {
      texLibLoading = false;
      if (!dead) { inspSig = ""; renderInspector(); }
    });
  }

  /** Enregistre une texture déjà présente (atelier/jeu/upload) dans la bibliothèque utilisateur réutilisable. */
  async function saveTextureIntoLibrary(path, suggestedName = "") {
    if (!path) return;
    try {
      const cat = ["metal", "panneaux", "surface", "nature", "tissu", "autre"].includes(texLibCat) ? texLibCat : "autre";
      const nom = (suggestedName || path.split("/").pop()?.replace(/^[0-9a-f]{8}-/, "").replace(/\.[^.]+$/, "") || "Texture").trim();
      await api.saveTextureToLibrary({ sourcePath: path, nom, categorie: cat });
      toast(`« ${nom} » ajoutée à ta bibliothèque`, "ok");
      loadTexLib(true);
    } catch (err) {
      toast(err.message, "error");
    }
  }

  /** Supprime une texture utilisateur de la bibliothèque persistante. */
  async function deleteTextureFromLib(entry) {
    if (!(await confirmBox({ title: `Supprimer « ${entry.nom} » ?`, message: "Elle sera retirée de ta bibliothèque de textures.", confirm: "Supprimer", danger: true }))) return;
    try {
      await api.deleteTextureLibrary(entry.id);
      toast(`Texture « ${entry.nom} » supprimée`, "ok");
      loadTexLib(true);
    } catch (err) {
      toast(err.message, "error");
    }
  }

  /** Résout la cible active du panneau Textures (pièce isolée, sélection de pièce(s), ou zone de couleur). */
  function resolveTextureTarget(sel, sels, zs) {
    if (scope) {
      const mats = asmViewer?.materialsOf(scope) ?? [];
      const membres = mats.map((m) => ({ piece: scope, name: m.name, key: `${scope}/${m.name}` }));
      return {
        kind: "piece",
        label: `Pièce : ${scope}`,
        sub: `${membres.length} matière${membres.length > 1 ? "s" : ""}`,
        membres,
        dragMime: "text/x-usine-texture-part",
        curTex: common({ membres }, "texture"),
        couleur: mats[0]?.couleur ?? "#cccccc",
        apply: (entry) => applyTextureToTarget({ kind: "piece", membres }, entry),
        reset: () => { for (const m of membres) delete draft.materiaux[m.key]; if (texTarget?.kind === "mat") texTarget = null; changed(); },
      };
    }
    const canPiece = !!(sel || sels.length);
    if (texMode === "piece" && canPiece) {
      const uniquePieces = [...new Set(sels.map((p) => p.piece))];
      const membres = uniquePieces.flatMap((piece) => (asmViewer?.materialsOf(piece) ?? []).map((m) => ({ piece, name: m.name, key: `${piece}/${m.name}`, couleur: m.couleur })));
      return {
        kind: "piece",
        label: sel ? `Pièce : ${sel.piece}` : `${uniquePieces.length} pièces`,
        sub: `${membres.length} matière${membres.length > 1 ? "s" : ""}`,
        membres,
        dragMime: "text/x-usine-texture-part",
        curTex: common({ membres }, "texture"),
        couleur: membres[0]?.couleur ?? "#cccccc",
        apply: (entry) => applyTextureToTarget({ kind: "piece", membres }, entry),
        reset: () => { for (const m of membres) delete draft.materiaux[m.key]; if (texTarget?.kind === "mat") texTarget = null; changed(); },
      };
    }
    if (zs.length) {
      if (!zs.some((z) => z.key === zoneSel)) zoneSel = zs[0].key;
      const z = zs.find((x) => x.key === zoneSel) ?? zs[0];
      return {
        kind: "zone",
        zone: z,
        label: z.nom ? `Zone : ${z.nom}` : `Zone ${z.couleur}`,
        sub: `${z.membres.length} élément${z.membres.length > 1 ? "s" : ""}`,
        membres: z.membres,
        dragMime: "text/x-usine-texture",
        curTex: common(z, "texture"),
        couleur: z.couleur,
        apply: (entry) => applyTextureToTarget({ kind: "zone", zone: z }, entry),
        reset: () => { for (const m of z.membres) delete draft.materiaux[m.key]; if (texTarget?.kind === "zone" && texTarget.key === z.key) texTarget = null; changed(); },
      };
    }
    return null;
  }

  /** Applique une entrée de bibliothèque (ou un chemin brut) à la cible courante, avec métal/rugosité suggérés si activé. */
  function applyTextureToTarget(target, entryOrPath) {
    const path = typeof entryOrPath === "string" ? entryOrPath : entryOrPath.fichier;
    const pbr = typeof entryOrPath === "object" && entryOrPath && texApplyPbr
      ? {
          ...(entryOrPath.metal !== undefined ? { metal: entryOrPath.metal } : {}),
          ...(entryOrPath.rugosite !== undefined ? { rugosite: entryOrPath.rugosite } : {}),
        }
      : {};
    if (target.kind === "zone" && target.zone) {
      const z = target.zone;
      const tinted = !z.nom && common(z, "couleur") === z.couleur;
      setZone(z, { texture: path, couleur: tinted ? z.couleur : null, projection: null, ...pbr });
      changed();
      asmViewer?.highlight(z.membres.map((m) => m.key));
      setTimeout(() => asmViewer?.highlight(null), 600);
    } else if (target.membres?.length) {
      setZone({ membres: target.membres }, { texture: path, projection: null, ...pbr });
      changed();
      asmViewer?.highlight(target.membres.map((m) => m.key));
      setTimeout(() => asmViewer?.highlight(null), 600);
    }
  }

  /** Contrôles UV (taille m, décalage, angle, glisser dans la vue, recentrer) partagés entre zones et sous-parties. */
  function uvPlacementControls(getReg, patchReg, targetSpec, edit) {
    const toPos = (t) => Math.round((Math.log(t / 0.05) / Math.log(400)) * 1000);
    const toT = (p) => Math.round(0.05 * Math.pow(400, p / 1000) * 1000) / 1000;
    const mk = (min, max, step, onIn) => h("input", { type: "range", min: String(min), max: String(max), step: String(step), disabled: !edit,
      oninput: (e) => onIn(Number(e.target.value)), onchange: () => changed() });
    const sT = mk(0, 1000, 1, (v) => { patchReg({ taille: toT(v) }); live(); });
    const nT = h("input", { type: "number", min: "0.02", step: "0.05", disabled: !edit, onchange: (e) => { const v = Number(e.target.value); if (v > 0) { patchReg({ taille: v }); changed(); } } });
    const sX = mk(0, 1, 0.005, (v) => { patchReg({ decalage: [v, getReg().decalage?.[1] ?? 0] }); live(); });
    const sY = mk(0, 1, 0.005, (v) => { patchReg({ decalage: [getReg().decalage?.[0] ?? 0, v] }); live(); });
    const sA = mk(-180, 180, 1, (v) => { patchReg({ angle: v }); live(); });
    const oX = h("span.at-val"), oY = h("span.at-val"), oA = h("span.at-val");
    const refresh = () => {
      const r = getReg(), t = r.taille ?? 1;
      if (document.activeElement !== sT) sT.value = String(toPos(t));
      if (document.activeElement !== nT) nT.value = String(t);
      sX.value = String(r.decalage?.[0] ?? 0); oX.textContent = (r.decalage?.[0] ?? 0).toFixed(2);
      sY.value = String(r.decalage?.[1] ?? 0); oY.textContent = (r.decalage?.[1] ?? 0).toFixed(2);
      sA.value = String(r.angle ?? 0); oA.textContent = `${Math.round(r.angle ?? 0)}°`;
    };
    refresh();
    const isActive = texTarget && JSON.stringify(texTarget) === JSON.stringify(targetSpec);
    if (isActive || !activeUvRefresh) activeUvRefresh = refresh;
    const drag = h("button.btn.small" + (isActive ? ".primary" : ".ghost"), {
      type: "button", disabled: !edit,
      title: "Dans la vue : glisser déplace la texture, molette change sa taille, Maj + molette la tourne",
      onclick: () => { texTarget = isActive ? null : targetSpec; inspSig = ""; renderInspector(); },
    }, icon("palette", 13), isActive ? "Glisser : actif" : "Glisser sur le modèle");
    const r0 = getReg();
    return h("div.at-texplace",
      h("div.at-texplace-head",
        drag,
        h("div.at-uv-chips", [0.5, 1, 2, 4].map((sz) => h("button.btn.small.ghost" + ((Math.abs((r0.taille ?? 1) - sz) < 0.01) ? ".on" : ""), {
          type: "button", disabled: !edit, title: `Échelle ${sz} m`,
          onclick: () => { patchReg({ taille: sz }); changed(); },
        }, `${sz}m`)))),
      isActive ? h("div.muted.small", "Vue 3D : glisser = déplacer · molette = taille · Maj+molette = rotation") : null,
      h("details.at-fold", { open: true },
        h("summary", `Placement UV (${(r0.taille ?? 1).toFixed(2)} m · ${Math.round(r0.angle ?? 0)}°)`),
        h("div.at-fold-body",
          h("label.at-mat-row", h("span.field-label", "Taille"), sT, nT, h("span.muted.small", "m")),
          h("label.at-mat-row", h("span.field-label", "Angle"), sA, oA),
          h("div.at-uv-chips",
            [0, 45, 90, -90].map((ang) => h("button.btn.small.ghost" + (Math.round(r0.angle ?? 0) === ang ? ".on" : ""), {
              type: "button", disabled: !edit,
              onclick: () => { patchReg({ angle: ang }); changed(); },
            }, `${ang}°`)),
            h("span.spacer"),
            edit && (r0.decalage || r0.angle || (r0.taille ?? 1) !== 1) ? h("button.btn.ghost.small", { type: "button", onclick: () => { patchReg({ decalage: null, angle: null, taille: null }); changed(); } }, icon("refresh", 12), "Recentrer") : null),
          h("label.at-mat-row", h("span.field-label", "Glisser ↔"), sX, oX),
          h("label.at-mat-row", h("span.field-label", "Glisser ↕"), sY, oY))));
  }

  /** Bibliothèque visuelle de textures : recherche, catégories, import PNG/JPG, clic pour appliquer, glisser-déposer 3D. */
  function textureLibraryPanel(target, edit) {
    loadTexLib();
    const userFiles = new Set((texLibItems ?? []).filter((t) => t.source === "utilisateur").map((t) => t.fichier));
    const allItems = [...(texLibItems ?? [])];
    for (const p of sent) {
      if (!allItems.some((x) => x.fichier === p)) {
        const base = p.split("/").pop()?.replace(/^[0-9a-f]{8}-/, "").replace(/\.[^.]+$/, "") || "Importée";
        allItems.unshift({ id: `sent:${p}`, nom: base, categorie: "autre", tags: ["atelier"], fichier: p, source: "atelier", createdAt: Date.now() });
      }
    }
    const cats = [
      ["", "Tout"],
      ["source:utilisateur", "Mes textures"],
      ["source:atelier", "Cet asset"],
      ...(texLibCats.length ? texLibCats : [
        { id: "metal", label: "Métal" },
        { id: "panneaux", label: "Panneaux" },
        { id: "surface", label: "Surface" },
        { id: "nature", label: "Nature" },
        { id: "tissu", label: "Tissu" },
      ]).map((c) => [c.id, c.label]),
    ];

    const gridEl = h("div.at-texgrid");
    const matchesFilter = (t) => {
      if (texLibCat === "source:utilisateur" && t.source !== "utilisateur") return false;
      else if (texLibCat === "source:atelier" && t.source !== "atelier") return false;
      else if (texLibCat && !texLibCat.startsWith("source:") && t.categorie !== texLibCat) return false;
      if (texLibQuery.trim()) {
        const q = texLibQuery.trim().toLowerCase();
        const hay = `${t.nom} ${t.categorie} ${(t.tags ?? []).join(" ")} ${t.fichier}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    };

    const nameOf = (p) => (p || "").split("/").pop()?.replace(/^[0-9a-f]{8}-/, "") ?? "";
    const curName = target?.curTex ? nameOf(target.curTex) : "";
    const sourceBadge = { utilisateur: "Perso", builtin: "Intégrée", atelier: "Asset", jeu: "Jeu" };

    const renderGrid = () => {
      if (texLibLoading && !allItems.length) {
        fill(gridEl, h("div.muted.small", "Chargement de la bibliothèque…"));
        return;
      }
      const visible = allItems.filter(matchesFilter);
      if (!visible.length) {
        fill(gridEl, h("div.muted.small", "Aucune texture trouvée. Essaie un autre filtre ou clique « + Importer »."));
        return;
      }
      const mime = target?.dragMime || "text/x-usine-texture";
      fill(gridEl, visible.map((t) => {
        const isCurrent = curName && nameOf(t.fichier) === curName;
        const canPromote = edit && (t.source === "atelier" || t.source === "jeu") && !userFiles.has(t.fichier);
        const canDelete = edit && t.source === "utilisateur";
        const hint = `${t.nom}${t.largeur ? ` (${t.largeur}×${t.hauteur})` : ""}${t.metal !== undefined ? ` · Métal ${t.metal} / Rug. ${t.rugosite}` : ""}\nClic : appliquer sur ${target?.label || "la cible"}\nGlisser vers la vue 3D (Maj = sous-partie seule)`;
        return h("div.at-texcard" + (isCurrent ? ".on" : ""), {
          title: hint,
          draggable: edit ? "true" : "false",
          ondragstart: (e) => { e.dataTransfer.setData(mime, t.fichier); e.dataTransfer.effectAllowed = "copy"; },
          onclick: () => {
            if (!edit) return;
            if (!target) { toast("Clique d'abord une pièce ou une zone du modèle.", "error"); return; }
            target.apply(t);
          },
        },
          h("div.at-texcard-thumb",
            h("img", { src: fileUrl(t.fichier), alt: t.nom, loading: "lazy" }),
            h("span.at-texcard-src", sourceBadge[t.source] || t.source),
            h("div.at-texcard-acts",
              h("button.icon-btn", { type: "button", title: "Agrandir", onclick: (e) => { e.stopPropagation(); lightbox(fileUrl(t.fichier)); } }, icon("search", 11)),
              canPromote ? h("button.icon-btn", { type: "button", title: "Enregistrer dans Mes textures", onclick: (e) => { e.stopPropagation(); void saveTextureIntoLibrary(t.fichier, t.nom); } }, icon("plus", 11)) : null,
              canDelete ? h("button.icon-btn", { type: "button", title: "Supprimer de Mes textures", onclick: (e) => { e.stopPropagation(); void deleteTextureFromLib(t); } }, icon("trash", 11)) : null)),
          h("div.at-texcard-meta",
            h("span.at-texcard-name", t.nom),
            t.metal !== undefined ? h("span.muted", `M:${Math.round(t.metal * 100)} R:${Math.round(t.rugosite * 100)}`) : null));
      }));
    };

    const libFileIn = h("input", {
      type: "file", accept: "image/png,image/jpeg", multiple: true, hidden: true,
      onchange: async (e) => {
        const files = [...(e.target.files ?? [])];
        e.target.value = "";
        if (!files.length) return;
        const cat = ["metal", "panneaux", "surface", "nature", "tissu", "autre"].includes(texLibCat) ? texLibCat : "autre";
        let lastEntry = null;
        for (const f of files) {
          try {
            const res = await api.uploadTextureLibrary(f, { nom: f.name.replace(/\.[^.]+$/, ""), categorie: cat });
            lastEntry = res.texture;
          } catch (err) { toast(`Import échoué : ${err.message}`, "error"); }
        }
        if (lastEntry) {
          toast(`${files.length > 1 ? `${files.length} textures importées` : `Texture « ${lastEntry.nom} » importée`}`, "ok");
          if (target && edit) target.apply(lastEntry);
          loadTexLib(true);
        }
      },
    });

    const searchInp = h("input", {
      type: "search", value: texLibQuery, placeholder: "Rechercher (métal, panneaux, béton, bois…)",
      oninput: (e) => { texLibQuery = e.target.value; renderGrid(); },
    });

    renderGrid();

    return h("section.at-insp-sec",
      h("div.at-tex-toolbar",
        searchInp,
        edit ? [libFileIn, h("button.btn.small.primary", { type: "button", title: "Importer un PNG/JPG dans ta bibliothèque persistante", onclick: () => libFileIn.click() }, icon("plus", 12), "Importer")] : null),
      h("div.at-tex-cats", cats.map(([cid, lbl]) =>
        h("button.btn.small" + (texLibCat === cid ? ".on" : ".ghost"), {
          type: "button",
          onclick: () => { texLibCat = cid; inspSig = ""; renderInspector(); },
        }, lbl))),
      edit ? h("label.small.simp-check",
        h("input", { type: "checkbox", checked: texApplyPbr, onchange: (e) => { texApplyPbr = e.target.checked; inspSig = ""; } }),
        " Appliquer métal & rugosité suggérés au clic") : null,
      gridEl,
      h("div.muted.small", "Astuce : clique pour appliquer sur la cible active, ou glisse une texture directement sur le modèle 3D (Maj + glisser = sous-partie seule)."));
  }

  /** Inspecteur complet de l'onglet Textures : cible active + Bibliothèque / Matière & UV / Zones. */
  function texturesInspector(sel, sels, edit, focusMat) {
    activeUvRefresh = null;
    loadTexLib();
    const zs = zones();
    const target = resolveTextureTarget(sel, sels, zs);
    const canPiece = !!(scope || sel || sels.length);

    const targetCard = h("section.at-insp-sec.at-tex-target",
      h("div.at-mat-head",
        target
          ? h("span.at-zone-sw.big", {
              style: {
                background: target.couleur,
                ...(target.curTex ? { backgroundImage: `url("${fileUrl(target.curTex)}")`, backgroundSize: "cover" } : {}),
              },
            })
          : null,
        h("div", { style: { minWidth: 0, flex: 1 } },
          h("div.at-insp-title",
            h("strong", target ? target.label : "Aucune cible"),
            h("span.spacer"),
            saving || dirty ? h("span.muted.small", "enregistrement…") : null),
          h("div.muted.small", target ? target.sub : "Clique une pièce dans la vue 3D ou choisis une zone.")),
        edit && target && target.membres.some((m) => draft.materiaux[m.key])
          ? h("button.btn.ghost.small", { type: "button", title: "Réinitialiser la matière/texture de cette cible", onclick: target.reset }, icon("refresh", 12), "Origine")
          : null),
      !scope ? h("div.seg.at-tex-scope-seg",
        h("button" + (texMode === "zones" || !canPiece ? ".on" : ""), {
          type: "button",
          onclick: () => { texMode = "zones"; inspSig = ""; renderInspector(); },
        }, `Zones (${zs.length})`),
        h("button" + (texMode === "piece" && canPiece ? ".on" : ""), {
          type: "button", disabled: !canPiece,
          title: canPiece ? "Cibler uniquement la pièce sélectionnée" : "Clique d'abord une pièce dans la vue 3D",
          onclick: () => { texMode = "piece"; inspSig = ""; renderInspector(); },
        }, sel ? `Pièce : ${sel.piece}` : sels.length ? `${sels.length} pièces` : "Pièce (clic 3D)")) : null,
      h("div.seg.at-insp-tabs",
        h("button" + (texSubTab === "biblio" ? ".on" : ""), { type: "button", onclick: () => { texSubTab = "biblio"; inspSig = ""; renderInspector(); } }, icon("palette", 13), " Bibliothèque"),
        h("button" + (texSubTab === "reglages" ? ".on" : ""), { type: "button", onclick: () => { texSubTab = "reglages"; inspSig = ""; renderInspector(); } }, icon("gauge", 13), " Matière & UV"),
        !scope ? h("button" + (texSubTab === "zones" ? ".on" : ""), { type: "button", onclick: () => { texSubTab = "zones"; inspSig = ""; renderInspector(); } }, `Zones (${zs.length})`) : null));

    let body = null;
    if (texSubTab === "biblio") {
      body = textureLibraryPanel(target, edit);
    } else if (texSubTab === "zones" && !scope) {
      body = zonesOverviewSection(zs, edit);
    } else {
      if (scope) body = materialEditors(scope, edit, focusMat);
      else if (texMode === "piece" && canPiece) body = sel ? materialEditors(sel.piece, edit, focusMat) : multiMaterialsInspector(sels, edit);
      else if (target?.zone) body = h("section.at-insp-sec", zoneEditor(target.zone, edit));
      else body = h("section.at-insp-sec", h("div.muted.small", "Chargement des matériaux du modèle…"));
    }

    return [targetCard, body];
  }

  /** Vue synthétique des zones de couleur du modèle avec surbrillance et accès rapide. */
  function zonesOverviewSection(zs, edit) {
    if (!zs.length) return h("section.at-insp-sec", h("div.muted.small", "Chargement des zones…"));
    return h("section.at-insp-sec",
      h("div.at-insp-title", h("strong", "Zones de couleur"), h("span.muted.small", "regroupées par teinte d'origine")),
      h("div.at-zone-list", zs.map((z) => {
        const tex = common(z, "texture");
        const active = z.key === zoneSel && texMode === "zones";
        const modified = z.membres.some((m) => draft.materiaux[m.key]);
        return h("div.at-zone-row" + (active ? ".on" : ""), {
          onmouseenter: () => asmViewer?.highlight(z.membres.map((m) => m.key)),
          onmouseleave: () => asmViewer?.highlight(null),
          onclick: () => {
            zoneSel = z.key;
            texMode = "zones";
            if (texTarget?.kind === "zone") texTarget = null;
            inspSig = ""; renderInspector();
            asmViewer?.highlight(z.membres.map((m) => m.key));
            setTimeout(() => asmViewer?.highlight(null), 800);
          },
        },
          h("span.at-zone-sw.big", { style: { background: z.couleur, ...(tex || z.apercu ? { backgroundImage: `url("${tex ? fileUrl(tex) : z.apercu}")`, backgroundSize: "cover" } : {}) } }),
          h("div.at-zone-info",
            h("div", h("strong.small", z.nom || z.couleur), " ", h("span.muted.small", `· ${z.membres.length} élém.`), modified ? h("span.badge.accent", "modifiée") : null),
            h("div.muted.small.at-zone-members", z.membres.map((m) => m.key).join(" · "))),
          h("div.at-zone-btns",
            h("button.btn.small.ghost", { type: "button", title: "Choisir une texture de bibliothèque", onclick: (e) => { e.stopPropagation(); zoneSel = z.key; texMode = "zones"; texSubTab = "biblio"; inspSig = ""; renderInspector(); } }, "Textures"),
            h("button.btn.small.ghost", { type: "button", title: "Régler métal, rugosité & UV", onclick: (e) => { e.stopPropagation(); zoneSel = z.key; texMode = "zones"; texSubTab = "reglages"; inspSig = ""; renderInspector(); } }, "PBR"),
            edit && modified ? h("button.icon-btn", { type: "button", title: "Réinitialiser cette zone", onclick: (e) => { e.stopPropagation(); for (const m of z.membres) delete draft.materiaux[m.key]; changed(); } }, icon("refresh", 12)) : null));
      })));
  }

  /** Une carte par matériau de la pièce : couleur, métal, rugosité, émission, texture et placement UV (mise à jour 3D en direct). */
  function materialEditors(piece, edit, focusMat) {
    const ms = asmViewer?.materialsOf(piece) ?? [];
    if (!ms.length) return h("section.at-insp-sec", h("div.at-insp-title", h("strong", `Matières de « ${piece} »`)), h("div.muted.small", "Chargement…"));
    const userFiles = new Set((texLibItems ?? []).filter((t) => t.source === "utilisateur").map((t) => t.fichier));
    const cards = ms.map((m) => {
      const key = `${piece}/${m.name}`;
      const r = draft.materiaux[key] ?? {};
      const patch = (partial) => {
        const cur = { ...(draft.materiaux[key] ?? {}) };
        for (const [k, v] of Object.entries(partial)) {
          if (v === undefined || v === null || v === "") delete cur[k]; else cur[k] = v;
        }
        if (Object.keys(cur).length) draft.materiaux[key] = cur; else delete draft.materiaux[key];
      };
      const set = (k, v) => { patch({ [k]: v }); changed(); };
      const setLive = (partial) => { patch(partial); live(); };
      const slider = (k, label, orig) => {
        const out = h("span.at-val", (r[k] ?? orig).toFixed(2));
        return h("label.at-mat-row", h("span.field-label", label),
          h("input", {
            type: "range", min: "0", max: "1", step: "0.01", value: String(r[k] ?? orig), disabled: !edit,
            oninput: (e) => { const v = Number(e.target.value); out.textContent = v.toFixed(2); setLive({ [k]: v }); },
            onchange: (e) => set(k, Number(e.target.value)),
          }), out);
      };
      const fileIn = h("input", { type: "file", accept: "image/png,image/jpeg", hidden: true, onchange: async (e) => {
        const f = e.target.files[0];
        e.target.value = "";
        if (!f) return;
        try {
          const ext = /\.jpe?g$/i.test(f.name) || f.type === "image/jpeg" ? "jpg" : "png";
          const { path } = await api.upload(new File([f], `texture-${piece}-${m.name}-${Date.now().toString(36)}.${ext}`, { type: f.type }), "piece");
          sent.add(path);
          patch({ texture: path, projection: null });
          changed();
        } catch (err) { toast(`Texture non envoyée : ${err.message}`, "error"); }
      } });
      const custom = Object.keys(r).length > 0;
      return h("div.at-mat" + (focusMat === m.name ? ".focus" : "") + (custom ? ".custom" : ""), { dataset: { mat: m.name } },
        h("div.at-mat-head",
          colorPicker({
            value: r.couleur ?? m.couleur, fallback: m.couleur, disabled: !edit, showHex: false, title: "Couleur (multipliée par la texture)",
            onInput: (hex) => setLive({ couleur: hex }),
            onChange: (hex) => set("couleur", hex),
          }),
          h("strong", m.name), custom ? h("span.badge.accent", "modifié") : null, h("span.spacer"),
          edit && custom ? h("button.icon-btn", { type: "button", title: "Revenir au matériau d'origine", onclick: () => { delete draft.materiaux[key]; if (texTarget?.kind === "mat" && texTarget.key === key) texTarget = null; changed(); inspSig = ""; renderInspector(m.name); } }, icon("refresh", 13)) : null),
        edit ? h("div.at-pbr-presets", PBR_PRESETS.map((p) => h("button.btn.small.ghost", {
          type: "button",
          onclick: () => { patch({ metal: p.metal, rugosite: p.rugosite, ...(p.emission ? { emission: p.emission } : {}) }); changed(); },
        }, p.label))) : null,
        h("div.at-mat-row", h("span.field-label", "Couleur"),
          colorPicker({
            value: r.couleur ?? m.couleur, fallback: m.couleur, disabled: !edit, title: "Couleur (multipliée par la texture)",
            onInput: (hex) => setLive({ couleur: hex }),
            onChange: (hex) => set("couleur", hex),
          })),
        slider("metal", "Métal", m.metal),
        slider("rugosite", "Rugosité", m.rugosite),
        h("div.at-mat-row", h("span.field-label", "Émission"),
          colorPicker({
            value: r.emission ?? "", allowEmpty: true, fallback: m.emission || "#000000", disabled: !edit, title: "Émission lumineuse",
            onInput: (hex) => setLive({ emission: hex || "#000000" }),
            onChange: (hex) => set("emission", hex || null),
          }),
          r.emission && edit ? h("button.btn.ghost.small", { type: "button", onclick: () => set("emission", "#000000") }, "Éteindre") : null),
        a.projection ? h("label.at-mat-row", h("span.field-label", "Images"),
          h("span.small", h("input", { type: "checkbox", checked: !!r.projection, disabled: !edit, onchange: (e) => {
            if (e.target.checked) { patch({ projection: true, texture: null }); changed(); } else set("projection", null);
          } }), " peindre avec les images de référence")) : null,
        h("div.at-mat-row", h("span.field-label", "Texture"),
          r.texture ? h("img.at-tex", { src: fileUrl(r.texture), alt: "texture", title: r.texture, onclick: () => lightbox(fileUrl(r.texture)) }) : h("span.muted.small", m.texture ? "celle du modèle" : "aucune"),
          h("div.at-group-actions",
            edit ? h("button.btn.ghost.small", { type: "button", onclick: () => { texSubTab = "biblio"; inspSig = ""; renderInspector(); } }, "Bibliothèque") : null,
            edit ? [fileIn, h("button.btn.ghost.small", { type: "button", onclick: () => fileIn.click() }, icon("image", 12), "PNG")] : null,
            edit && r.texture && !userFiles.has(r.texture) ? h("button.btn.ghost.small", { type: "button", title: "Sauvegarder cette texture dans la bibliothèque réutilisable", onclick: () => void saveTextureIntoLibrary(r.texture, `${piece}-${m.name}`) }, "+ Biblio") : null,
            edit && r.texture ? h("button.btn.ghost.small", { type: "button", onclick: () => { if (texTarget?.kind === "mat" && texTarget.key === key) texTarget = null; set("texture", null); } }, "Retirer") : null)),
        r.texture ? uvPlacementControls(() => draft.materiaux[key] ?? {}, (p) => patch(p), { kind: "mat", key }, edit) : null);
    });
    if (focusMat) setTimeout(() => insp.querySelector(`.at-mat[data-mat="${CSS.escape(focusMat)}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }), 0);
    return h("section.at-insp-sec",
      h("div.at-insp-title", h("strong", `Matières de « ${piece} »`), h("span.muted.small", "sous-partie seule")),
      cards);
  }

  async function threeRendu(btn) {
    btn.disabled = true;
    const old = btn.textContent;
    btn.textContent = "Rendu…";
    try {
      if (dirty || saving) { clearTimeout(saveTimer); await save(); }
      a = await api.atelierApercu(id);
      inspSig = "";
      renderInspector();
      if (a.assemblage?.apercu) lightbox(fileUrl(a.assemblage.apercu));
    } catch (e) {
      toast(isMissingRoute(e) ? `Le rendu three.js sera ${RESTART_HINT}.` : e.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = old;
    }
  }

  /* ---------- Zones de couleur : une texture posée d'un coup sur tous les éléments d'une même couleur ---------- */

  /** Zones : matériaux de toutes les pièces regroupés par couleur d'origine (stable quand on les modifie). */
  function zones() {
    const by = new Map();
    for (const m of asmViewer?.allMaterials() ?? []) {
      if (!by.has(m.zone)) by.set(m.zone, []);
      by.get(m.zone).push(m);
    }
    return [...by].map(([key, membres]) => ({ key, couleur: membres[0].couleur, nom: key.startsWith("texture:") ? key.slice(8) : null, apercu: membres[0].apercu, membres }))
      .sort((x, y) => y.membres.length - x.membres.length);
  }

  /** Valeur commune d'un réglage à tous les membres d'une zone (undefined si absente ou différente). */
  function common(z, k) {
    const vals = z.membres.map((m) => draft.materiaux[m.key]?.[k]);
    return vals.every((v) => v === vals[0]) ? vals[0] : undefined;
  }

  /** Change des réglages sur tous les éléments d'une zone (null : retire le réglage). */
  function setZone(z, partial) {
    for (const m of z.membres) {
      const cur = { ...(draft.materiaux[m.key] ?? {}) };
      for (const [k, v] of Object.entries(partial)) { if (v === undefined || v === null || v === "") delete cur[k]; else cur[k] = v; }
      if (Object.keys(cur).length) draft.materiaux[m.key] = cur; else delete draft.materiaux[m.key];
    }
  }
  /** Pose une texture sur toute la zone (teinte gardée si la zone était teintée). */
  function applyTexture(z, path) {
    const tinted = !z.nom && common(z, "couleur") === z.couleur;
    setZone(z, { texture: path, couleur: tinted ? z.couleur : null, projection: null });
    changed();
  }
  /** Changement continu (glisser, curseur) : vue et enregistrement, sans reconstruire l'inspecteur. */
  function live() {
    dirty = true;
    draftEpoch++;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 600);
    asmViewer?.loadAssembly(parts(), displayedMaterials(), fileUrl, displayedProjection());
    activeUvRefresh?.();
  }
  /** Mode « glisser la texture » de la vue, branché sur la zone choisie OU sur le matériau d'une sous-partie. */
  function syncTexDrag() {
    if (view !== "assemblage" || !texTarget || !open() || shapeDraft || markerTarget || atTab !== "textures") {
      asmViewer?.setTextureDrag(null);
      return;
    }
    if (texTarget.kind === "mat") {
      const key = texTarget.key;
      if (!draft.materiaux[key]?.texture) { texTarget = null; asmViewer?.setTextureDrag(null); return; }
      asmViewer?.setTextureDrag({
        keys: new Set([key]),
        get: () => draft.materiaux[key] ?? {},
        onEdit: (partial, done) => {
          if (Object.keys(partial).length) {
            const cur = { ...(draft.materiaux[key] ?? {}) };
            for (const [k, v] of Object.entries(partial)) { if (v === undefined || v === null || v === "") delete cur[k]; else cur[k] = v; }
            draft.materiaux[key] = cur;
            live();
          }
          if (done) changed();
        },
      });
      return;
    }
    const z = zones().find((x) => x.key === texTarget.key);
    const textured = z ? z.membres.filter((m) => draft.materiaux[m.key]?.texture) : [];
    if (!textured.length) { texTarget = null; asmViewer?.setTextureDrag(null); return; }
    const tz = { ...z, membres: textured };
    asmViewer?.setTextureDrag({
      keys: new Set(textured.map((m) => m.key)),
      get: () => draft.materiaux[textured[0].key] ?? {},
      onEdit: (partial, done) => {
        if (Object.keys(partial).length) { setZone(tz, partial); live(); }
        if (done) changed();
      },
    });
  }

  async function dropTexture(e) {
    const dt = e.dataTransfer;
    const partLib = dt.getData("text/x-usine-texture-part");
    const zoneLib = dt.getData("text/x-usine-texture");
    const lib = partLib || zoneLib;
    const file = [...(dt.files ?? [])].find((f) => /^image\/(png|jpeg)$/.test(f.type));
    if (!lib && !file) return;
    e.preventDefault();
    if (!open()) return;
    const p = asmViewer?.pick(e.clientX, e.clientY);
    if (!p) { toast("Dépose la texture sur un élément du modèle.", "error"); return; }
    const singlePart = !!partLib || !!scope || e.shiftKey;
    let path = lib;
    try {
      if (!path) {
        const ext = file.type === "image/jpeg" ? "jpg" : "png";
        const base = file.name.replace(/\.[^.]+$/, "").replace(/[^\w-]+/g, "_").slice(0, 30) || "texture";
        path = (await api.upload(new File([file], `${base}-${Date.now().toString(36)}.${ext}`, { type: file.type }), "piece")).path;
        sent.add(path);
      }
      if (singlePart && p.key) {
        const cur = { ...(draft.materiaux[p.key] ?? {}) };
        cur.texture = path;
        delete cur.projection;
        draft.materiaux[p.key] = cur;
        selPls = [p.placement];
        pieceSel = p.piece;
        texMode = "piece";
        changed();
        asmViewer?.highlight([p.key]);
        setTimeout(() => asmViewer?.highlight(null), 700);
        toast(`Texture posée sur « ${p.key} »`, "ok");
        return;
      }
      const z = zones().find((zz) => zz.membres.some((m) => m.key === p.key));
      if (!z) return;
      zoneSel = z.key;
      texMode = "zones";
      applyTexture(z, path);
      asmViewer?.highlight(z.membres.map((m) => m.key));
      setTimeout(() => asmViewer?.highlight(null), 700);
      toast(`Texture posée sur la zone ${z.nom ?? z.couleur} (${z.membres.length} élément${z.membres.length > 1 ? "s" : ""})`, "ok");
    } catch (err) { toast(`Texture non envoyée : ${err.message}`, "error"); }
  }

  function zoneEditor(z, edit) {
    const setAll = (k, v) => { setZone(z, { [k]: v }); changed(); };
    const setLive = (k, v) => { setZone(z, { [k]: v }); live(); };
    const tex = common(z, "texture");
    const mixed = !tex && z.membres.some((m) => draft.materiaux[m.key]?.texture);
    const tinted = common(z, "couleur") === z.couleur;
    const proj = common(z, "projection") === true;
    const mixedProj = !proj && z.membres.some((m) => draft.materiaux[m.key]?.projection);
    const userFiles = new Set((texLibItems ?? []).filter((t) => t.source === "utilisateur").map((t) => t.fichier));
    const apply = (path) => applyTexture(z, path);
    const fileIn = h("input", { type: "file", accept: "image/png,image/jpeg", hidden: true, onchange: async (e) => {
      const f = e.target.files[0];
      e.target.value = "";
      if (!f) return;
      try {
        const ext = /\.jpe?g$/i.test(f.name) || f.type === "image/jpeg" ? "jpg" : "png";
        const base = f.name.replace(/\.[^.]+$/, "").replace(/[^\w-]+/g, "_").slice(0, 30) || "texture";
        const { path } = await api.upload(new File([f], `${base}-${Date.now().toString(36)}.${ext}`, { type: f.type }), "piece");
        sent.add(path);
        apply(path);
      } catch (err) { toast(`Texture non envoyée : ${err.message}`, "error"); }
    } });
    const slider = (k, label) => {
      const v = common(z, k);
      const out = h("span.at-val", v === undefined ? "—" : v.toFixed(2));
      return h("label.at-mat-row", h("span.field-label", label),
        h("input", {
          type: "range", min: "0", max: "1", step: "0.01", value: String(v ?? z.membres[0][k === "metal" ? "metal" : "rugosite"]), disabled: !edit,
          oninput: (e) => { const n = Number(e.target.value); out.textContent = n.toFixed(2); setLive(k, n); },
          onchange: (e) => setAll(k, Number(e.target.value)),
        }), out);
    };
    const r0 = () => draft.materiaux[(z.membres.find((m) => draft.materiaux[m.key]?.texture) ?? z.membres[0]).key] ?? {};
    return h("div.at-zone-ed",
      h("div.at-mat-head", h("span.at-zone-sw.big", { style: { background: z.couleur, ...(z.apercu ? { backgroundImage: `url("${z.apercu}")`, backgroundSize: "cover" } : {}) } }),
        z.nom ? h("strong", z.nom) : h("strong.mono", z.couleur), h("span.muted.small", `${z.nom ? "texture du modèle · " : ""}${z.membres.length} élément${z.membres.length > 1 ? "s" : ""}`),
        h("span.spacer"),
        edit && z.membres.some((m) => draft.materiaux[m.key]) ? h("button.btn.ghost.small", { type: "button", title: "Rendre à tous les éléments de la zone leur matériau d'origine", onclick: () => { for (const m of z.membres) delete draft.materiaux[m.key]; if (texTarget?.kind === "zone" && texTarget.key === z.key) texTarget = null; changed(); } }, icon("refresh", 12), "Origine") : null),
      h("div.at-zone-members.small.muted", z.membres.map((m) => m.key).join(" · ")),
      edit ? h("div.at-pbr-presets", PBR_PRESETS.map((p) => h("button.btn.small.ghost", {
        type: "button",
        onclick: () => { setZone(z, { metal: p.metal, rugosite: p.rugosite, ...(p.emission ? { emission: p.emission } : {}) }); changed(); },
      }, p.label))) : null,
      a.projection ? h("div.at-zone-tex", h("span.field-label", "Images"),
        proj ? h("span.small", icon("image", 12), " peinte avec les images de référence") : h("span.muted.small", mixedProj ? "en partie peinte avec les images" : "les vues de référence projetées"),
        h("span.spacer"),
        edit ? (proj
          ? h("button.btn.ghost.small", { type: "button", onclick: () => setAll("projection", null) }, "Retirer")
          : h("button.btn.small", { type: "button", title: "Chaque face prend la couleur de la vue de référence vers laquelle elle est tournée (face, côté, dessus)", onclick: () => { setZone(z, { projection: true, texture: null, couleur: null }); changed(); } }, icon("image", 13), "Peindre avec les images")) : null) : null,
      h("div.at-zone-tex", h("span.field-label", "Texture"),
        tex ? h("img.at-tex", { src: fileUrl(tex), alt: "texture", title: tex, onclick: () => lightbox(fileUrl(tex)) }) : h("span.muted.small", mixed ? "différentes selon l'élément" : z.nom ? "celle du modèle" : "aucune"),
        h("span.spacer"),
        edit ? h("button.btn.small.ghost", { type: "button", onclick: () => { texSubTab = "biblio"; inspSig = ""; renderInspector(); } }, "Bibliothèque") : null,
        edit ? [fileIn, h("button.btn.small", { type: "button", onclick: () => fileIn.click() }, icon("image", 12), "PNG")] : null,
        edit && tex && !userFiles.has(tex) ? h("button.btn.small.ghost", { type: "button", title: "Enregistrer cette texture dans ta bibliothèque", onclick: () => void saveTextureIntoLibrary(tex, z.nom || "Zone") }, "+ Biblio") : null,
        edit && (tex || mixed) ? h("button.btn.ghost.small", { type: "button", onclick: () => { if (texTarget?.kind === "zone" && texTarget.key === z.key) texTarget = null; setAll("texture", null); } }, "Retirer") : null),
      tex || mixed ? [
        uvPlacementControls(r0, (partial) => setZone(z, partial), { kind: "zone", key: z.key }, edit),
        z.nom ? null : h("label.at-mat-row", h("span.field-label", "Teinte"),
          h("span.small", h("input", { type: "checkbox", checked: tinted, disabled: !edit, onchange: (e) => setAll("couleur", e.target.checked ? z.couleur : null) }), " teinter la texture avec la couleur de la zone")),
      ] : null,
      h("div.at-mat-row", h("span.field-label", "Couleur"),
        colorPicker({
          value: common(z, "couleur") ?? z.couleur, fallback: z.couleur, disabled: !edit, title: "Couleur de la zone",
          onInput: (hex) => setLive("couleur", hex),
          onChange: (hex) => setAll("couleur", hex),
        })),
      slider("metal", "Métal"),
      slider("rugosite", "Rugosité"),
      h("div.at-mat-row", h("span.field-label", "Émission"),
        colorPicker({
          value: common(z, "emission") ?? "", allowEmpty: true, fallback: "#000000", disabled: !edit, title: "Émission lumineuse de la zone",
          onInput: (hex) => setLive("emission", hex || "#000000"),
          onChange: (hex) => setAll("emission", hex || null),
        }),
        common(z, "emission") && edit ? h("button.btn.ghost.small", { type: "button", onclick: () => setAll("emission", "#000000") }, "Éteindre") : null));
  }

  /* ---------- Composeur : texte, images (référence ou capture), capture annotée de la visionneuse ---------- */

  function updateChatScopeBar() {
    if (!chatScopeBar || !a) return;
    const ps = pieces();
    if (!ps.length || atTab === "animations") { chatScope = { cible: "assemblage", piece: null }; clear(chatScopeBar); chatScopeBar.hidden = true; if (chatTextarea && atTab === "animations") chatTextarea.placeholder = "Décris l'animation ou les points d'attache souhaités (transmis au Pilote d'assets)…"; return; }
    chatScopeBar.hidden = false;
    if (chatScope.cible === "piece" && (!chatScope.piece || !ps.includes(chatScope.piece))) {
      chatScope.piece = pieceSel && ps.includes(pieceSel) ? pieceSel : ps[0];
    }
    const curPiece = chatScope.piece && ps.includes(chatScope.piece) ? chatScope.piece : ps[0];
    const selEl = h("select", {
      disabled: !open(),
      value: curPiece,
      onchange: (e) => { chatScope = { cible: "piece", piece: e.target.value }; updateChatScopeBar(); },
    }, ps.map((p) => h("option", { value: p }, p)));
    fill(chatScopeBar,
      h("span.muted.small", "Parler de :"),
      h("button.btn.small" + (chatScope.cible === "assemblage" ? ".on" : ".ghost"), {
        type: "button",
        onclick: () => { chatScope = { cible: "assemblage", piece: curPiece }; updateChatScopeBar(); chatTextarea?.focus(); },
      }, icon("layers", 12), "Assemblage"),
      h("button.btn.small" + (chatScope.cible === "piece" ? ".on" : ".ghost"), {
        type: "button",
        onclick: () => { chatScope = { cible: "piece", piece: curPiece }; updateChatScopeBar(); chatTextarea?.focus(); },
      }, icon("box", 12), "Pièce"),
      chatScope.cible === "piece" ? selEl : null);
    if (chatTextarea) {
      if (atTab === "textures") {
        chatTextarea.placeholder = chatScope.cible === "piece"
          ? `Textures et matières sur « ${curPiece} » seule…`
          : "Demande de textures PBR, projection ou couleurs sur l'assemblage…";
      } else {
        chatTextarea.placeholder = chatScope.cible === "piece"
          ? `Retouche géométrique sur « ${curPiece} » seule… (Colle une image ou joins une capture)`
          : "Demande sur la géométrie / les placements (nouvelle pièce, retouche, tickets)…";
      }
    }
  }

  function renderComposer() {
    composerAtt?.destroy(); composerAtt = null;
    composerRecBtn?.destroy(); composerRecBtn = null;
    if (!open()) {
      chatScopeBar = null; chatTextarea = null;
      fill(composerBox, h("div.note.small", a.statut === "preparation"
        ? "L'agent démarre : tu pourras lui écrire dans un instant."
        : a.statut === "valide" ? "Atelier validé : la discussion est close." : "Atelier abandonné : la discussion est close."));
      return;
    }
    const att = imageAttacher("atelier", { allowVideoCapture: false });
    composerAtt = att;
    const captureCtxByPath = new Map();
    chatScopeBar = h("div.at-chat-scope");
    const ta = h("textarea", { rows: "3", placeholder: "Ce qui va, ce qui ne va pas, ce que tu veux à la place… Colle une image/vidéo (Ctrl+V) ou capture la vue." });
    chatTextarea = ta;
    const send = h("button.btn.primary", { type: "button", onclick: () => submit() }, icon("send", 14), "Envoyer");
    const cap = h("button.btn.ghost.small", {
      type: "button", title: "Capturer la vue 3D, l'annoter (zones, traits, numéros, dessin, zoom) et la joindre",
      onclick: async () => {
        const vw = view === "assemblage" ? asmViewer : viewer;
        if (!vw?.capture || cmp) { toast(cmp ? "Quitte la comparaison pour capturer une version." : "Capture possible sur un modèle 3D seulement.", "error"); return; }
        try {
          const camCtx = vw.cameraContext?.() ?? null;
          const file = await annotateCapture(await vw.capture(), {
            title: view === "assemblage" ? "Capture de l'assemblage" : `Capture de la version ${selV}`,
            onNotes: (legend) => {
              const cur = ta.value.trimEnd();
              ta.value = cur ? `${cur}\n\n${legend}` : legend;
            },
          });
          if (file) {
            const beforeLen = att.paths().length;
            await att.add([file]);
            const after = att.paths();
            if (camCtx && after.length > beforeLen) captureCtxByPath.set(after[after.length - 1], camCtx);
            ta.focus();
          }
        } catch (e) { toast(e.message, "error"); }
      },
    }, icon("camera", 13), "Capture de la vue");
    composerRecBtn = createVideoRecordButton({
      label: "Capture vidéo",
      title: "Enregistrer une capture vidéo (vue 3D directe en Modèle/Textures/Animations, ou écran/fenêtre ailleurs)",
      getCanvasRecorder: () => {
        if (!isStudioTab(atTab) || cmp) return null;
        const vw = view === "assemblage" ? asmViewer : viewer;
        return vw?.startRecording ? vw : null;
      },
      onCaptured: async (file) => {
        await att.add([file]);
        ta.focus();
      },
    });
    const box = h("div.composer.at-compose", att.button, ta, send);
    att.bind(box);
    async function submit() {
      const text = ta.value.trim();
      const paths = att.paths();
      if (!text && !paths.length) { ta.focus(); return; }
      send.disabled = true;
      try {
        const domain = chefDomainOf(atTab);
        const hasMultiple = pieces().length > 1 || !!a.assemblage;
        const sendScope = domain === "animation" ? null : (hasMultiple ? chatScope : null);
        const captureContexts = paths
          .filter((p) => captureCtxByPath.has(p))
          .map((p) => ({ image: p, vue: captureCtxByPath.get(p) }));
        a = await api.atelierMessage(id, text, paths, sendScope, captureContexts, domain);
        ta.value = "";
        att.clear();
        captureCtxByPath.clear();
        followLast = true;
        toast(`Message envoyé au ${CHEF_META[domain].title}`, "ok");
        syncChefConversation();
        soon();
      } catch (e) {
        toast(isMissingRoute(e) ? `L'atelier sera ${RESTART_HINT}.` : e.message, "error");
      } finally {
        send.disabled = false;
      }
    }
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) submit(); });
    const newPiece = atTab === "modele" ? h("button.btn.ghost.small", { type: "button", title: "Demander au Chef Modèle 3D une pièce de plus à placer dans l'assemblage", onclick: askPiece }, icon("plus", 13), "Nouvelle pièce") : null;
    fill(composerBox, chatScopeBar, att.thumbs, box,
      h("div.composer-foot", cap, composerRecBtn.el, newPiece, h("span.spacer"), h("span", "Ctrl+Entrée : envoyer")));
    updateChatScopeBar();
  }

  function askPiece() {
    const nom = h("input", { type: "text", placeholder: "ex. train_avant, propulseur, canon" });
    const desc = h("textarea", { rows: "4", placeholder: "Ce que doit être la pièce et où elle va : « propulseur cylindrique au milieu de chaque aile, tuyère bleue vers l'arrière »…" });
    modal({
      title: "Nouvelle pièce",
      body: h("div.ticket-form",
        h("p.muted.small", "L'agent modèle la pièce à part (ses propres versions), puis la place dans l'assemblage. Tu pourras la déplacer et changer ses matières ici."),
        h("label.field", h("span.field-label", "Nom de la pièce"), nom),
        h("label.field", h("span.field-label", "Description et emplacement"), desc)),
      actions: [
        { label: "Annuler", onClick: (c) => c() },
        { label: "Demander à l'agent", kind: "primary", onClick: async (c) => {
          const n = nom.value.trim(), d = desc.value.trim();
          if (!n || !d) { (n ? desc : nom).focus(); return; }
          try {
            a = await api.atelierMessage(id, `Nouvelle pièce « ${n} » : ${d}\nFormalise cette spécification au Pilote (transmettre_au_pilote_atelier) pour qu'un ouvrier modélise « ${n} » et l'intègre à l'assemblage.`, [], null, null, "modele");
            c();
            toast(`Demande de pièce « ${n} » transmise au Chef Modèle 3D`, "ok");
            soon();
          } catch (e) { toast(e.message, "error"); }
        } },
      ],
    });
  }

  /* ---------- Valider, abandonner ---------- */

  function validate() {
    const asm = a.assemblage?.placements.length;
    const animN = (draft?.animations ?? a.assemblage?.animations ?? []).length;
    const ptN = (draft?.points ?? a.assemblage?.points ?? []).length;
    const sel = h("select", { value: asm && view === "assemblage" ? "asm" : String(selV) },
      asm ? h("option", { value: "asm" }, `Assemblage complet — ${a.assemblage.placements.length} placements, ${new Set(a.assemblage.placements.map((p) => p.piece)).size} pièces${animN ? `, ${animN} anim.` : ""}${ptN ? `, ${ptN} pts` : ""}`) : null,
      [...a.versions].reverse().map((v) => h("option", { value: String(v.n) }, `${hasPieces() ? `${pieceOfV(v)} · ` : ""}Version ${v.n} — ${v.note.slice(0, 70)}${v.note.length > 70 ? "…" : ""}`)));
    const note = h("textarea", { rows: "3", placeholder: "Note pour le ticket d'intégration (facultative) : échelle, placement, ce qu'il reste à ajuster…" });
    const simpWidget = a.versions.some((v) => extOf(v.fichier) === ".glb")
      ? createSimplifyWidget({
          optional: true,
          defaultEnabled: false,
          initialRatio: 0.4,
          info: asm ? asmViewer?.info : viewer?.info,
          previewFn: async (ratio, agressif, extra) => {
            if (dirty || saving) { clearTimeout(saveTimer); await save(); }
            const isAsm = sel.value === "asm";
            return api.atelierSimplifier(id, {
              version: isAsm ? null : Number(sel.value),
              ratio,
              agressif,
              ...(extra?.textures !== undefined ? { textures: extra.textures } : {}),
              ...(extra?.maxTexturePx !== undefined ? { maxTexturePx: extra.maxTexturePx } : {}),
            });
          },
          sourceUrlFn: (res) => fileUrl(res.source),
        })
      : null;
    modal({
      title: `Valider · ${a.id} ${a.titre}`,
      wide: !!simpWidget,
      onClose: () => simpWidget?.destroy(),
      body: h("div.ticket-form",
        h("p.muted.small", "La version choisie est commitée dans assets_utilisateur/atelier/, puis un ticket « asset » part au pilote pour l'intégrer au jeu. L'atelier se ferme."),
        asm ? h("p.muted.small", `Assemblage : un seul .glb avec toutes les pièces placées, leurs matières et textures${animN || ptN ? `, ${animN} animation(s) glTF et ${ptN} point(s) d'attache` : ""}, plus les pièces séparées et assemblage.json.`) : null,
        h("label.field", h("span.field-label", "Version"), sel),
        simpWidget?.el || null,
        h("label.field", h("span.field-label", "Note"), note)),
      actions: [
        { label: "Annuler", onClick: (c) => c() },
        { label: "Valider et créer le ticket", kind: "primary", onClick: async (c) => {
          try {
            if (dirty || saving) { clearTimeout(saveTimer); await save(); }
            const isAsm = sel.value === "asm";
            const simplifier = simpWidget?.value() || null;
            a = await api.validerAtelier(id, isAsm ? null : Number(sel.value), note.value.trim(), simplifier);
            c();
            toast(`${isAsm ? "Assemblage" : `Version ${sel.value}`} validé${a.ticketId ? ` : ticket ${a.ticketId} créé` : ""}`, "ok");
            sig = "";
            render();
          } catch (e) {
            toast(isMissingRoute(e) ? `L'atelier sera ${RESTART_HINT}.` : e.message, "error");
          }
        } },
      ],
    });
  }

  async function abandon() {
    if (!(await confirmBox(`Abandonner ${a.id}`, "L'agent s'arrête et aucune version n'est gardée dans le jeu. Les versions restent consultables ici.", "Abandonner"))) return;
    try {
      a = await api.abandonnerAtelier(id);
      toast(`Atelier ${id} abandonné`, "ok");
      sig = "";
      render();
    } catch (e) {
      toast(e.message, "error");
    }
  }

  function onKey(e) {
    if (dead) return;
    if (e.key === "Escape" && openTicketId && !document.querySelector(".overlay")) {
      closeDrawer();
      return;
    }
    if (!open() || !isStudioTab(atTab) || view !== "assemblage" || !draft || document.querySelector(".overlay")) return;
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const el = document.activeElement;
    if (el) {
      const tag = el.tagName;
      if (tag === "TEXTAREA" || el.isContentEditable) return;
      if (tag === "INPUT" && ["text", "number", "search", "email", "url", "password", ""].includes((el.type || "").toLowerCase())) return;
    }
    const k = e.key.toLowerCase();
    if (k === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
    else if ((k === "z" && e.shiftKey) || k === "y") { e.preventDefault(); redo(); }
  }
  document.addEventListener("keydown", onKey);

  fill(stage, h("div.at-wait", h("div.spinner"), h("span.muted", "Chargement de l'atelier…")));
  load();
  return {
    update() {},
    unmount() {
      document.removeEventListener("keydown", onKey);
      stopAnim(false);
      if (dirty && draft && !saving) api.atelierAssemblage(id, draft).catch(() => {});
      dead = true; clearTimeout(timer); clearTimeout(refetch); clearTimeout(saveTimer);
      clearShape(); clearMarker();
      composerAtt?.destroy(); composerRecBtn?.destroy(); drawerAtt?.destroy();
      cyclePicker.destroy(); conceptionInstance?.destroy(); conceptionInstance = null; treeInstance = null;
      conv?.destroy(); viewer?.destroy(); asmViewer?.destroy(); cmpView?.destroy(); clear(stage);
    },
  };
}
