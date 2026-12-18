// Référence Three.js r187 — webgl_animation_skinning_blending
// Transitions fluides entre clips d'animation via prepareCrossFade, crossFadeTo et setEffectiveWeight.
import * as THREE from "three";

export function createBlendController(model, animations) {
  const mixer = new THREE.AnimationMixer(model);
  const actions = new Map();

  for (const clip of animations) {
    const action = mixer.clipAction(clip);
    actions.set(clip.name, action);
    action.enabled = true;
    action.setEffectiveTimeScale(1);
    action.setEffectiveWeight(0);
    action.play();
  }

  let current = null;

  function activate(name, weight = 1) {
    const action = actions.get(name);
    if (!action) return;
    action.setEffectiveWeight(weight);
    if (weight > 0) current = action;
  }

  function crossFadeTo(nextName, duration = 0.35) {
    const endAction = actions.get(nextName);
    if (!endAction || endAction === current) return;
    endAction.enabled = true;
    endAction.reset();
    endAction.setEffectiveTimeScale(1);
    endAction.setEffectiveWeight(1);
    if (current) {
      current.crossFadeTo(endAction, duration, true);
    } else {
      endAction.fadeIn(duration);
    }
    current = endAction;
  }

  return { mixer, actions, activate, crossFadeTo, update: (dt) => mixer.update(dt) };
}
