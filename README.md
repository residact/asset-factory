# asset-factory

Sous-factory de conception, production et validation de modèles, textures et animations.
Elle s’exécute dans le processus de la factory hôte. Elle fournit ses propres prompts, ses outils,
ses contrats, ses routes HTTP, sa bibliothèque et ses vues web.

Installer Node 24 ou supérieur et placer meta-factory à côté de ce dépôt. Depuis asset-factory,
lancer les commandes suivantes.

```sh
(cd ../../meta-factory && npm ci)
npm ci
npm run check
npm test
```

## Intégration dans une factory

- Déclarer la dépendance locale asset-factory et étendre AssetFactory de
  [runtime.ts](src/runtime.ts). Surcharger assetIntegration pour définir la destination des
  fichiers, les contrôles et les consignes d’intégration. Fournir le rôle atelier avec un
  modèle de repli, les limites du projet et le répertoire de ce paquet dans pluginRoots.
- Le constructeur accepte network, address et atelier. Le nœud enfant répond à
  [delegate et progress](src/atelier-plugin.ts) sur l’adresse du parent suivie de /atelier.
  Envoyer un requestId stable à chaque opération. Passer atelier à false pour couper la
  planification et la délégation tout en conservant la consultation des ressources existantes.
- Le moteur hérite de buildAgents. Si l’hôte le redéfinit, composer le résultat de
  `assetAgents(this.m, this.toolHost())` avec ses outils quand atelierNode existe.
- Dans le callback routes du serveur commun, appeler
  `mountAssetRoutes(app, F, wrap, body, HttpError)` depuis asset-factory/routes.
  Exposer `plugins: f => ({ atelier: !!f.atelierNode })`. Enregistrer le dossier web avec
  l’entrée plugin.js dans mountUI. Fournir une import map pour three et three/addons/.
- Le rendu 3D utilise Chromium, Three.js dans .tooling, le pilote partagé src/browser.mjs
  et les binaires de l’hôte. Définir FACTORY_ROOT si le répertoire de lancement diffère de la
  racine de l’hôte ou de son sous-dossier factory. Les traitements avancés utilisent Sculta,
  gltfpack et FFmpeg. Les tests de rendu et de compression sont exécutés chez l’hôte Three.js.

Voir [le guide commun](../../meta-factory/docs/FACTORY.md) pour les rôles et les surcharges.

## Contrôle vidéo des GLB

Dans la fiche d’un modèle, ouvrir **Contrôle 360°**. La vue inspecte le fichier courant du projet,
quelle que soit la révision affichée dans la visionneuse. Choisir le tour complet ou une animation.
Les clips sont normalisés sur quatre secondes à 12 images par seconde pour la comparaison.
Le rendu animé montre deux angles synchronisés. Une planche PNG regroupe six instants.
Les sorties sont mises en cache par contenu, mode et index dans .cache/assets/reviews.

Le serveur hôte déclare `plugins.assetVideo` à true. Le dernier argument optionnel de mountAssetRoutes
retourne les budgets et les extensions non prises en charge pour le moteur. Fournir la même politique
à assetAgents. L’outil `asset_video` accepte les mêmes paramètres que la route de contrôle.
Les relecteurs reçoivent le MP4 si le modèle le permet, sinon une planche contact.

**Avis du modèle local** envoie uniquement le rendu au relecteur local paramétré dans Personnel.
La route refuse un autre provider ou un serveur hors boucle locale. Il n’y a pas de bascule vers Codex.
L’avis visuel est indicatif, sans modification du modèle ni validation automatique.

Le [validateur Khronos](https://github.com/KhronosGroup/glTF-Validator) vérifie la conformité du fichier.
Les dimensions sont des bornes géométriques en pose initiale. Un budget dépassé produit un avertissement.
Le chargement dans le moteur et les interactions du jeu restent à vérifier séparément.
