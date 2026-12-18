// Référence Usine Three.js r187 — webgl_animation_procedural_pivot
// Pattern exact du schéma `assembler({ animations, points })` converti en clips glTF 2.0 dans gltf.ts :
// - chaque piste anime un placement nommé (`coque-1`, `helice-1`, `verriere-1`, `train_avant-1`...)
// - `pivot` [x, y, z] en mètres : point fixe autour duquel la pièce pivote (charnière ou axe de rotation)
// - `cles`: { t (0..1), position?: [x,y,z], rotation?: [rx,ry,rz] en degrés, echelle?: [sx,sy,sz] }
// - Modes glTF exportés : "boucle" (continu), "ping_pong" (aller-retour), "bascule" (ouvert/fermé), "une_fois"

export const EXEMPLE_ANIMATIONS_GLTF = {
  animations: [
    {
      id: "ouverture_verriere",
      nom: "Ouverture verrière",
      mode: "bascule",
      duree: 1.2,
      lissage: "smooth",
      description: "Pivote la verrière vers l'arrière autour de sa charnière arrière.",
      pistes: [
        {
          cible: "verriere-1",
          pivot: [0, 0.55, -0.45],
          cles: [
            { t: 0, rotation: [0, 0, 0] },
            { t: 1, rotation: [-48, 0, 0] },
          ],
        },
      ],
    },
    {
      id: "rotation_helice",
      nom: "Rotation continue",
      mode: "boucle",
      duree: 0.4,
      lissage: "linear",
      description: "Rotation continue 360° autour de l'axe Z.",
      pistes: [
        {
          cible: "helice-1",
          pivot: [0, 0.4, 2.2],
          cles: [
            { t: 0, rotation: [0, 0, 0] },
            { t: 0.5, rotation: [0, 0, 180] },
            { t: 1, rotation: [0, 0, 360] },
          ],
        },
      ],
    },
    {
      id: "oscillation_volets",
      nom: "Oscillation volets",
      mode: "ping_pong",
      duree: 1.6,
      lissage: "smooth",
      pistes: [
        {
          cible: "aile-1",
          pivot: [1.5, 0.1, -0.3],
          cles: [
            { t: 0, rotation: [0, 0, -6] },
            { t: 1, rotation: [0, 0, 6] },
          ],
        },
      ],
    },
  ],
  points: [
    { id: "tuyere_g", parent: "coque-1", position: [-0.45, 0.2, -2.1], rotation: [0, 180, 0], role: "reacteur" },
    { id: "tuyere_d", parent: "coque-1", position: [0.45, 0.2, -2.1], rotation: [0, 180, 0], role: "reacteur" },
  ],
};
