// Référence Three.js r187 — webgl_animation_skinning_morph
// Machine à états simple : clips bouclés + actions ponctuelles (LoopOnce + clampWhenFinished + événement "finished").
import * as THREE from "three";

export function setupStateMachine(model, animations, initialState = "Idle", oneShotNames = new Set(["Jump", "Yes", "Wave"])) {
  const mixer = new THREE.AnimationMixer(model);
  const actions = {};

  for (const clip of animations) {
    const action = mixer.clipAction(clip);
    actions[clip.name] = action;
    if (oneShotNames.has(clip.name)) {
      action.clampWhenFinished = true;
      action.loop = THREE.LoopOnce;
    }
  }

  let activeAction = actions[initialState] ?? Object.values(actions)[0];
  activeAction?.play();

  function fadeToAction(name, duration = 0.2) {
    const nextAction = actions[name];
    if (!nextAction || nextAction === activeAction) return;
    const prevAction = activeAction;
    activeAction = nextAction;
    prevAction?.fadeOut(duration);
    activeAction.reset().setEffectiveTimeScale(1).setEffectiveWeight(1).fadeIn(duration).play();
  }

  function playOneShot(name, returnTo = initialState) {
    fadeToAction(name, 0.15);
    const restore = () => {
      mixer.removeEventListener("finished", restore);
      fadeToAction(returnTo, 0.2);
    };
    mixer.addEventListener("finished", restore);
  }

  return { mixer, actions, fadeToAction, playOneShot };
}
