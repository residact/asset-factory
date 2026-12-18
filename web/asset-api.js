import { req, ApiError } from "./client.js";
const enc = encodeURIComponent;
export const assetApi = {
  /** Inventaire des assets du jeu et ateliers. */
  reviewAsset: (path, mode, clip = 0) => req("POST", "/api/assets/review", {path, mode, clip}),
  localAssetReview: (path,mode,clip) => req("POST", "/api/assets/review/local", {path,mode,clip}),
  assets: () => req("GET", "/api/assets"),
  assetHistory: (path) => req("GET", `/api/assets/history?path=${enc(path)}`),
  simplifyAsset: (path, ratio, agressif = false, preview = false, extra = {}) =>
    req("POST", "/api/assets/simplifier", {
      path,
      ratio,
      agressif,
      preview,
      ...(extra?.textures !== undefined ? { textures: !!extra.textures } : {}),
      ...(extra?.maxTexturePx !== undefined ? { maxTexturePx: extra.maxTexturePx } : {}),
    }),
  ateliers: () => req("GET", "/api/ateliers"),
  atelier: (id) => req("GET", `/api/ateliers/${enc(id)}`),
  createAtelier: (body) => req("POST", "/api/ateliers", body),
  atelierMessage: (id, text, images = [], scope = null, captureContexts = null, chef = null) => req("POST", `/api/ateliers/${enc(id)}/message`, {
    text,
    ...(images.length ? { images } : {}),
    ...(chef ? { chef } : {}),
    ...(scope?.cible ? { cible: scope.cible } : {}),
    ...(scope?.piece ? { piece: scope.piece } : {}),
    ...(captureContexts?.length ? { captureContexts } : {}),
  }),
  atelierResetChef: (id, chef = null) => req("POST", `/api/ateliers/${enc(id)}/reset`, chef ? { chef } : {}),
  atelierSnapshotCreate: (id, label = "") => req("POST", `/api/ateliers/${enc(id)}/snapshots`, label ? { label } : {}),
  atelierSnapshotRestore: (id, snapId) => req("POST", `/api/ateliers/${enc(id)}/snapshots/${enc(snapId)}/restaurer`),
  atelierSnapshotDelete: (id, snapId) => req("DELETE", `/api/ateliers/${enc(id)}/snapshots/${enc(snapId)}`),
  atelierUsinePatch: (id, body) => req("PATCH", `/api/ateliers/${enc(id)}/usine`, body),
  atelierConceptionPut: (id, body) => req("PUT", `/api/ateliers/${enc(id)}/conception`, body),
  atelierConceptionSubmit: (id, note = "") => req("POST", `/api/ateliers/${enc(id)}/conception/soumettre`, note ? { note } : {}),
  atelierConceptionApprove: (id, note = "") => req("POST", `/api/ateliers/${enc(id)}/conception/approuver`, note ? { note } : {}),
  atelierConceptionReject: (id, note) => req("POST", `/api/ateliers/${enc(id)}/conception/rejeter`, { note }),
  atelierNewCycle: (id, intent) => req("POST", `/api/ateliers/${enc(id)}/cycle`, { intent }),
  atelierInsertMilestone: (id, body) => req("POST", `/api/ateliers/${enc(id)}/jalons`, body),
  atelierGenererFicheJalon: (id, jid) => req("POST", `/api/ateliers/${enc(id)}/jalons/${enc(jid)}/fiche`),
  atelierValidateMilestone: (id, jid, note = "") => req("POST", `/api/ateliers/${enc(id)}/jalons/${enc(jid)}/valider`, note ? { note } : {}),
  atelierRejectMilestone: (id, jid, note) => req("POST", `/api/ateliers/${enc(id)}/jalons/${enc(jid)}/refuser`, { note }),
  atelierTaskCreate: (id, body) => req("POST", `/api/ateliers/${enc(id)}/taches`, body),
  atelierTaskPatch: (id, taskId, body) => req("PATCH", `/api/ateliers/${enc(id)}/taches/${enc(taskId)}`, body),
  atelierTaskComment: (id, taskId, text, images = []) => req("POST", `/api/ateliers/${enc(id)}/taches/${enc(taskId)}/comment`, images.length ? { text, images } : { text }),
  atelierTaskAction: (id, taskId, action, note = null, images = []) => req("POST", `/api/ateliers/${enc(id)}/taches/${enc(taskId)}/action`, {
    action,
    ...(note ? { note } : {}),
    ...(images.length ? { images } : {}),
  }),
  atelierTaskDelete: (id, taskId) => req("DELETE", `/api/ateliers/${enc(id)}/taches/${enc(taskId)}`),
  atelierDeletePiece: (id, piece) => req("DELETE", `/api/ateliers/${enc(id)}/pieces/${enc(piece)}`),
  atelierDeleteAnimation: (id, animId) => req("DELETE", `/api/ateliers/${enc(id)}/animations/${enc(animId)}`),
  atelierDeleteEffect: (id, effetId) => req("DELETE", `/api/ateliers/${enc(id)}/effets/${enc(effetId)}`),
  atelierStaff: (id) => req("GET", `/api/ateliers/${enc(id)}/personnel`),
  atelierStaffPut: (id, patch) => req("PUT", `/api/ateliers/${enc(id)}/personnel`, patch),
  bibliotheque: (q = "", category = "") => {
    const p = new URLSearchParams();
    if (q) p.set("q", q);
    if (category) p.set("category", category);
    const qs = p.toString();
    return req("GET", `/api/bibliotheque${qs ? `?${qs}` : ""}`);
  },
  threeExample: (id) => req("GET", `/api/bibliotheque/exemples/${enc(id)}`),
  importThreeExample: (id) => req("POST", "/api/bibliotheque/exemples/importer", { id }),
  textureLibrary: ({ q = "", category = "", source = "", atelierId = "" } = {}) => {
    const p = new URLSearchParams();
    if (q) p.set("q", q);
    if (category) p.set("category", category);
    if (source) p.set("source", source);
    if (atelierId) p.set("atelierId", atelierId);
    const qs = p.toString();
    return req("GET", `/api/bibliotheque/textures${qs ? `?${qs}` : ""}`);
  },
  uploadTextureLibrary: async (file, { nom = "", categorie = "autre", tags = [] } = {}) => {
    const p = new URLSearchParams();
    p.set("name", file.name || "texture.png");
    if (nom) p.set("nom", nom);
    if (categorie) p.set("categorie", categorie);
    if (Array.isArray(tags) && tags.length) p.set("tags", tags.join(","));
    let res;
    try {
      res = await fetch(`/api/bibliotheque/textures?${p.toString()}`, {
        method: "POST",
        headers: { "Content-Type": file.type || "image/png" },
        body: file,
      });
    } catch {
      throw new ApiError("Serveur injoignable");
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError((data && data.error) || `Erreur ${res.status}`, res.status);
    return data;
  },
  saveTextureToLibrary: (body) => req("POST", "/api/bibliotheque/textures", body),
  deleteTextureLibrary: (texId) => req("DELETE", `/api/bibliotheque/textures/${enc(texId)}`),
  validerAtelier: (id, version, note, simplifier = null) => req("POST", `/api/ateliers/${enc(id)}/valider`, {
    ...(version ? { version } : {}),
    ...(note ? { note } : {}),
    ...(simplifier ? { simplifier } : {}),
  }),
  abandonnerAtelier: (id) => req("POST", `/api/ateliers/${enc(id)}/abandonner`),
  /** Assemblage complet : { placements, versions, materiaux } (voir API.md). */
  atelierAssemblage: (id, body) => req("PUT", `/api/ateliers/${enc(id)}/assemblage`, body),
  /** Rendu three.js headless de l'assemblage (quelques secondes). */
  atelierApercu: (id) => req("POST", `/api/ateliers/${enc(id)}/apercu`),
  /** Forme simple (nouvelle sous-partie, ajout ou soustraction CSG). */
  atelierForme: (id, body) => req("POST", `/api/ateliers/${enc(id)}/forme`, body),
  /** Opération booléenne entre deux sous-parties de l'assemblage. */
  atelierBooleen: (id, body) => req("POST", `/api/ateliers/${enc(id)}/booleen`, body),
  /** Prévisualisation de simplification du maillage avant validation. */
  atelierSimplifier: (id, body) => req("POST", `/api/ateliers/${enc(id)}/simplifier`, body),
};
/** Un asset à une révision git donnée (comparer avant/après). */
export const assetRevUrl = (path, rev) => `/api/assets/file?path=${enc(path)}&rev=${enc(rev)}`;
