// Référence Three.js r187 — misc_animation_groups
// Animer plusieurs objets synchronisés avec AnimationObjectGroup + KeyframeTracks procéduraux.
import * as THREE from "three";

export function createGroupPulseAndSpin(meshes) {
  const group = new THREE.AnimationObjectGroup(...meshes);

  // Piste d'échelle : pulsation douce sur [0, 1, 2] s
  const scaleKF = new THREE.VectorKeyframeTrack(".scale", [0, 1, 2], [
    1, 1, 1,
    1.15, 1.15, 1.15,
    1, 1, 1,
  ]);

  // Piste de rotation autour de Y via quaternions
  const q0 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0);
  const q1 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
  const q2 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI * 2);
  const quatKF = new THREE.QuaternionKeyframeTrack(".quaternion", [0, 1, 2], [
    q0.x, q0.y, q0.z, q0.w,
    q1.x, q1.y, q1.z, q1.w,
    q2.x, q2.y, q2.z, q2.w,
  ]);

  const clip = new THREE.AnimationClip("GroupSpinPulse", 2, [scaleKF, quatKF]);
  const mixer = new THREE.AnimationMixer(group);
  const action = mixer.clipAction(clip);
  action.setLoop(THREE.LoopRepeat, Infinity);
  action.play();

  return { group, mixer, clip, update: (dt) => mixer.update(dt) };
}
