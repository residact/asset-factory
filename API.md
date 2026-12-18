# Contrôle des modèles

POST JSON sur le projet actif. Le chemin doit mener à un GLB situé dans game/assets ou assets_utilisateur.

| Route | Corps | Résultat |
|---|---|---|
| /api/assets/review | path, mode et clip optionnel | En mode inspect, dimensions, géométrie, validation glTF, animations et alertes. Les modes turntable et animation ajoutent les chemins video et sheet accessibles via GET /api/files?path=… |
| /api/assets/review/local | path, mode turntable ou animation, clip optionnel | model, media et text. Analyse par le relecteur sur la boucle locale uniquement. |

Les indices de clip commencent à zéro. Un modèle non conforme ou un clip absent provoque une erreur
de contrôle. Un modèle de langage absent ou distant ne déclenche aucun repli sur un service externe.
