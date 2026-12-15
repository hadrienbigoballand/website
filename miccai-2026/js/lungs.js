/* Screen 6: the pulmonary vessel tree.  Same algorithm, different primitive --
   curves rather than a surface -- and the same controls as the vertebra: Play
   and a strip of thumbnails, driving a position in [0, nSteps].

   Only the two ends of this registration are stored, the source tree and the
   registered one. What is drawn between them is a straight interpolation, so
   the strip is labelled in percent of the way, not in algorithm steps. */

import {
  THREE, createStage, createScene, loadEnvironment, fitOrtho, srcColor, tgtColor, boneColor,
} from './viewer-core.js';
import { loadBlob, view, dequantise } from './binio.js';
import { tubeSegments, tubeMesh, lightTubes } from './tubes.js';

// The vertebra's pace, so the two Play buttons feel the same.
const STEP_SECONDS = 0.42;

/* Tube radii, in mm. One per tree: the data carries no vessel calibre. The
 * target is the thinner of the two, so that where the registration is right
 * the source closes over it, and the blue left showing is what it missed. */
const SOURCE_RADIUS = 0.62;
const TARGET_RADIUS = 0.5;

export function createLungsViewer({ container, lungs, nSteps, ui }) {
  const stage = createStage(container, { onFrame, onResize, radius: 200, touch: 'direct' });
  if (!stage) return null;

  let sourcePos, deformedPos, targetPos;
  let segments, sourceTubes;
  let halfW = 1;
  let halfH = 1;
  let sphere = null;         // bounds of what is drawn, for the thumbnails
  let pos = 0;               // continuous position in [0, nSteps]
  let goal = 0;
  let playing = false;

  async function load() {
    const [buffer, env] = await Promise.all([
      loadBlob(lungs.file),
      loadEnvironment(stage.renderer),
    ]);
    const b = lungs.buffers;
    const n = lungs.sourceTreeVerts;

    sourcePos = new Float32Array(n * 3);
    deformedPos = new Float32Array(n * 3);
    dequantise(view(buffer, b.sourceTreePoints), lungs.bboxMin, lungs.bboxSize, sourcePos);
    dequantise(view(buffer, b.deformedTreePoints), lungs.bboxMin, lungs.bboxSize, deformedPos);

    const tn = lungs.targetTreeVerts;
    targetPos = new Float32Array(tn * 3);
    dequantise(view(buffer, b.targetTreePoints), lungs.bboxMin, lungs.bboxSize, targetPos);

    // Source red, target blue: the same two roles as the vertebra screen, so
    // the strip reads as red being carried onto blue.
    segments = tubeSegments(view(buffer, b.sourceTreeIndex), sourcePos, deformedPos);
    sourceTubes = tubeMesh(segments, { color: srcColor(), radius: SOURCE_RADIUS });
    const targetTubes = tubeMesh(
      tubeSegments(view(buffer, b.targetTreeIndex), targetPos),
      { color: tgtColor(), radius: TARGET_RADIUS },
    );
    stage.scene.add(sourceTubes, targetTubes);

    createScene(env).children.slice().forEach((c) => stage.scene.add(c));
    if (env) {
      stage.scene.environment = env;
      stage.scene.environmentIntensity = 1.2;
    }
    lightTubes(stage.renderer, stage.scene);

    apply();
    frame();
    ui.onLoaded();
  }

  function frame() {
    // Frame what is actually on screen, not the manifest box. That box is the
    // union of six clouds -- inspiration AND expiration among them -- and those
    // differ a lot cranio-caudally, so it is far taller than anything drawn and
    // it shrank the figure to the middle of the canvas.
    const box = new THREE.Box3();
    const v = new THREE.Vector3();
    for (const arr of [deformedPos, targetPos]) {
      for (let i = 0; i < arr.length; i += 3) box.expandByPoint(v.fromArray(arr, i));
    }
    const c = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    // Anterior view: world X across the screen, world Z up it.
    halfW = size.x / 2;
    halfH = size.z / 2;
    const d = Math.max(halfW, halfH);
    stage.controls.target.copy(c);
    const a = THREE.MathUtils.degToRad(20);
    stage.camera.position.copy(c).add(new THREE.Vector3(0, -Math.cos(a), Math.sin(a)).multiplyScalar(d * 8));
    stage.camera.up.set(0, 0, 1);
    stage.camera.near = 0.01;
    stage.camera.far = d * 40;
    fitOrtho(stage.camera, container, halfW, halfH, 1.02);

    sphere = box.getBoundingSphere(new THREE.Sphere());
    stage.controls.update();
    stage.invalidate();
  }

  function onResize() {
    if (sphere) fitOrtho(stage.camera, container, halfW, halfH, 1.02);
  }

  function apply() {
    sourceTubes.material.uniforms.uT.value = pos / nSteps;
    ui.onPosition(pos);
    stage.invalidate();
  }

  function onFrame(dt) {
    if (!sphere) return false;
    if (playing) {
      pos += dt / STEP_SECONDS;
      if (pos >= nSteps) {
        pos = goal = nSteps;
        playing = false;
        ui.onPlayState(false);
      }
      apply();
      return true;
    }
    if (pos === goal) return false;
    pos += (goal - pos) * Math.min(1, dt * 9);
    if (Math.abs(goal - pos) < 1e-3) pos = goal;
    apply();
    return true;
  }

  return {
    stage,
    load,
    get position() { return pos; },
    goTo(p) {
      goal = Math.max(0, Math.min(nSteps, p));
      playing = false;
      ui.onPlayState(false);
      stage.invalidate();
    },
    togglePlay() {
      if (playing) { playing = false; goal = pos; }
      else { if (pos >= nSteps - 1e-3) pos = 0; playing = true; }
      ui.onPlayState(playing);
      stage.invalidate();
    },
    /** What the strip draws from; null until the tree is loaded. */
    get frameData() { return sphere ? { segments, sphere, nSteps } : null; },
    createPainter,
    dispose() { stage.dispose(); },
  };
}

// The column's bone tone, darkened: a twig a pixel wide has no contour to hold
// it against the page, and at full strength it all but vanished.
const REST_COLOR = boneColor().multiplyScalar(0.4);

/* The strip's thumbnails (see createFilmstrip() in filmstrip.js): the source
 * tree alone, in the same tubes, from the main view's angle. The matcap
 * follows the view, so turning the camera does not change the light. */
function createPainter({ scene, camera, renderer, viewer }) {
  let tubes = null;
  let builtFor = null;
  const back = new THREE.Vector3();

  function dispose() {
    if (!tubes) return;
    scene.remove(tubes);
    tubes.geometry.dispose();
    tubes.material.dispose();
    tubes = builtFor = null;
  }

  return {
    lit: true,
    begin({ segments, sphere }) {
      if (builtFor !== segments) {
        dispose();
        builtFor = segments;
        tubes = tubeMesh(segments, { color: REST_COLOR, radius: SOURCE_RADIUS, minPx: 2 });
        scene.add(tubes);
      }
      lightTubes(renderer, scene);
      const { center, radius } = sphere;
      const half = radius * 0.74;
      camera.quaternion.copy(viewer.stage.camera.quaternion);
      back.set(0, 0, 1).applyQuaternion(camera.quaternion);
      camera.position.copy(center).addScaledVector(back, radius * 6);
      camera.left = -half; camera.right = half;
      camera.top = half; camera.bottom = -half;
      camera.near = 0.01;
      camera.far = radius * 30;
      camera.updateProjectionMatrix();
    },
    isCurrent: ({ segments }) => segments === builtFor,
    pose(i, { nSteps }) { tubes.material.uniforms.uT.value = (i + 1) / nSteps; },
    tint(picked) { tubes.material.uniforms.uColor.value = picked ? srcColor() : REST_COLOR; },
    refreshTheme() {},
    dispose,
  };
}
