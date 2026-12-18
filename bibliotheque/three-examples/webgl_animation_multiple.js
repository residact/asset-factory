// Référence Three.js r187 — webgl_animation_multiple
// Instancier plusieurs copies d'un modèle animé (SkeletonUtils.clone) avec des mixeurs indépendants.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import * as SkeletonUtils from "three/addons/utils/SkeletonUtils.js";

export async function spawnAnimatedFleet(scene, glbUrl, positions) {
  const gltf = await new GLTFLoader().loadAsync(glbUrl);
  const mixers = [];

  for (let i = 0; i < positions.length; i++) {
    const clone = SkeletonUtils.clone(gltf.scene);
    clone.position.fromArray(positions[i]);
    scene.add(clone);

    const mixer = new THREE.AnimationMixer(clone);
    if (gltf.animations[0]) {
      const action = mixer.clipAction(gltf.animations[0]);
      action.play();
      // Décalage de phase pour éviter les mouvements identiques
      mixer.update(i * 0.35);
    }
    mixers.push(mixer);
  }

  return {
    mixers,
    update(dt) {
      for (const m of mixers) m.update(dt);
    },
  };
}
