// Référence Three.js r187 — webgl_materials_pbr_textures
// Configurer MeshStandardMaterial avec textures répétables, encodage sRGB et réglages PBR.
import * as THREE from "three";

export async function createPbrMaterial({ albedoUrl, normalUrl, roughnessUrl, repeat = [2, 2], roughness = 0.65, metalness = 0.2 }) {
  const texLoader = new THREE.TextureLoader();

  const loadTex = async (url, isColor = false) => {
    const tex = await texLoader.loadAsync(url);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat[0], repeat[1]);
    tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.needsUpdate = true;
    return tex;
  };

  const map = albedoUrl ? await loadTex(albedoUrl, true) : null;
  const normalMap = normalUrl ? await loadTex(normalUrl, false) : null;
  const roughnessMap = roughnessUrl ? await loadTex(roughnessUrl, false) : null;

  return new THREE.MeshStandardMaterial({
    map,
    normalMap,
    roughnessMap,
    roughness,
    metalness,
  });
}
