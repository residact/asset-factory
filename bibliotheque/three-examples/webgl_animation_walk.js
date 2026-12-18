// Référence Three.js r187 — webgl_animation_walk
// Suivre une trajectoire CatmullRomCurve3, orienter l'objet vers la tangente et ajuster le timeScale.
import * as THREE from "three";

export function createCurveFollower(model, waypoints, speedMetersPerSec = 4, mixer = null) {
  const curve = new THREE.CatmullRomCurve3(
    waypoints.map((p) => new THREE.Vector3(...p)),
    true,
    "catmullrom",
    0.5,
  );
  const totalLen = Math.max(curve.getLength(), 0.001);
  let u = 0;
  const pos = new THREE.Vector3();
  const tangent = new THREE.Vector3();
  const lookTarget = new THREE.Vector3();

  return {
    curve,
    update(dt) {
      u = (u + (speedMetersPerSec * dt) / totalLen) % 1;
      curve.getPointAt(u, pos);
      curve.getTangentAt(u, tangent);
      model.position.copy(pos);
      lookTarget.copy(pos).add(tangent);
      model.lookAt(lookTarget);
      if (mixer) {
        mixer.timeScale = Math.max(0.25, speedMetersPerSec / 3.5);
        mixer.update(dt);
      }
    },
  };
}
