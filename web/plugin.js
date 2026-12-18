import { assetApi } from "./asset-api.js";
import { mountAssets, mountAteliers } from "./assets.js";
import { mountAtelier } from "./atelier.js";

const enabled = config => config?.plugins?.atelier !== false;
export default {
  api: assetApi,
  styles: ["asset-factory.css"],
  roles: { atelier: { label: "Atelier", desc: "Crée et retouche les assets et les textures.", now: true } },
  tabs: [
    { id: "assets", label: "Assets", icon: "box", title: "Modèles, textures et sons",
      mount: (root, { query }) => mountAssets(root, { query }) },
    { id: "ateliers", label: "Ateliers", icon: "sparkles", enabled, title: "Ateliers de création et d’assemblage 3D",
      mount: (root, { query }) => mountAteliers(root, { query }) },
    { id: "atelier", parent: "ateliers", enabled, mount: (root, { arg }) => mountAtelier(root, arg) },
  ],
};
