/* Screen 6: the pulmonary vessel tree.  Same algorithm, different primitive --
   curves rather than a surface -- and the same controls as the vertebra: Play
   and a strip of thumbnails, driving a position in [0, nSteps].

   Only the two ends of this registration are stored, the source tree and the
   registered one. What is drawn between them is a straight interpolation, so
   the strip is labelled in percent of the way, not in algorithm steps. */

import { THREE, createStage, fitOrtho, srcColor, tgtColor, boneColor } from './viewer-core.js';
import { loadBlob, view, dequantise } from './binio.js';

// The vertebra's pace, so the two Play buttons feel the same.
const STEP_SECONDS = 0.42;

/**
 * Round, softened points with a depth fade.
 *
 * THREE.PointsMaterial draws square sprites and gives every point the same
 * weight, which on 43k vessel samples reads as confetti. A disc with a feathered
 * rim, and far points dimmed, lets the tree read as a volume instead.
 */
function dotMaterial(color, { size, opacity }) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uColor: { value: color },
      uSize: { value: size },
      uOpacity: { value: opacity },
      uPixelRatio: { value: 1 },
      uNear: { value: 0 },
      uFar: { value: 1 },
    },
    vertexShader: `
      uniform float uSize;
      uniform float uPixelRatio;
      varying float vDepth;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vDepth = -mv.z;
        gl_PointSize = uSize * uPixelRatio;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uOpacity;
      uniform float uNear;
      uniform float uFar;
      varying float vDepth;
      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float d = length(c);
        if (d > 0.5) discard;
        float edge = smoothstep(0.5, 0.34, d);
        float depth = mix(0.3, 1.0, smoothstep(uFar, uNear, vDepth));
        gl_FragColor = vec4(uColor, uOpacity * edge * depth);
      }`,
  });
}

export function createLungsViewer({ container, lungs, nSteps, ui }) {
  const stage = createStage(container, { onFrame, onResize, radius: 200, touch: 'direct' });
  if (!stage) return null;

  let sourcePos, deformedPos, targetPos, livePos, geometry;
  let lines, sourceDots, targetLines, targetDots;
  let halfW = 1;
  let halfH = 1;
  let sphere = null;         // bounds of what is drawn, for the thumbnails
  let pos = 0;               // continuous position in [0, nSteps]
  let goal = 0;
  let playing = false;

  async function load() {
    const buffer = await loadBlob(lungs.file);
    const b = lungs.buffers;
    const n = lungs.sourceTreeVerts;

    sourcePos = new Float32Array(n * 3);
    deformedPos = new Float32Array(n * 3);
    dequantise(view(buffer, b.sourceTreePoints), lungs.bboxMin, lungs.bboxSize, sourcePos);
    dequantise(view(buffer, b.deformedTreePoints), lungs.bboxMin, lungs.bboxSize, deformedPos);
    livePos = new Float32Array(n * 3);

    const idx = view(buffer, b.sourceTreeIndex);

    geometry = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(livePos, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', posAttr);
    geometry.setIndex(new THREE.BufferAttribute(idx, 1));

    // Source red, target blue: the same two roles as the vertebra screen, so
    // the slider reads as red being carried onto blue. This replaces the
    // residual colourmap that used to tint the tree.
    const src = srcColor();
    const tgt = tgtColor();

    // toneMapped off: these are identity colours, not lit surfaces, and AgX
    // would wash them out.
    // The lines only hold the branching structure together; the dots carry the
    // weight, since WebGL pins line width to 1 px almost everywhere.
    lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({
      color: src, transparent: true, opacity: 0.22, toneMapped: false,
    }));
    sourceDots = new THREE.Points(geometry, dotMaterial(src, { size: 2.8, opacity: 0.95 }));
    stage.scene.add(lines, sourceDots);

    // The target, as a quiet ghost to register against.
    const tn = lungs.targetTreeVerts;
    const tp = new Float32Array(tn * 3);
    dequantise(view(buffer, b.targetTreePoints), lungs.bboxMin, lungs.bboxSize, tp);
    targetPos = tp;
    const tg = new THREE.BufferGeometry();
    tg.setAttribute('position', new THREE.BufferAttribute(tp, 3));
    tg.setIndex(new THREE.BufferAttribute(view(buffer, b.targetTreeIndex), 1));
    targetLines = new THREE.LineSegments(tg, new THREE.LineBasicMaterial({
      color: tgt, transparent: true, opacity: 0.16, toneMapped: false,
    }));
    // Wider than the source dots on purpose: once registered the two clouds
    // coincide, and equal sizes would simply hide the target under the source.
    // A blue halo around each red core says "these agree" instead.
    targetDots = new THREE.Points(tg, dotMaterial(tgt, { size: 4.6, opacity: 0.55 }));
    targetDots.renderOrder = -1;
    targetLines.renderOrder = -2;
    stage.scene.add(targetLines, targetDots);

    apply(true);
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
    const { radius } = sphere;
    const dist = stage.camera.position.distanceTo(c);
    const pr = stage.renderer.getPixelRatio();
    [sourceDots, targetDots].forEach((p) => {
      if (!p) return;
      p.material.uniforms.uNear.value = dist - radius;
      p.material.uniforms.uFar.value = dist + radius;
      p.material.uniforms.uPixelRatio.value = pr;
    });

    stage.controls.update();
    stage.invalidate();
  }

  function onResize() {
    if (livePos) fitOrtho(stage.camera, container, halfW, halfH, 1.02);
  }

  /** The source carried `p` / nSteps of the way to its registered pose. */
  function sample(p, out) {
    const t = p / nSteps;
    const u = 1 - t;
    for (let i = 0, n = out.length; i < n; i++) {
      out[i] = sourcePos[i] * u + deformedPos[i] * t;
    }
  }

  function apply(force = false) {
    if (!livePos) return;
    sample(pos, livePos);
    geometry.attributes.position.needsUpdate = true;
    if (force) geometry.computeBoundingSphere();
    ui.onPosition(pos);
    stage.invalidate();
  }

  function onFrame(dt) {
    if (!livePos) return false;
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
    get frameData() { return sphere ? { key: sourcePos, sphere } : null; },
    sample,
    createPainter,
    dispose() { stage.dispose(); },
  };
}

/* The strip's thumbnails (see createFilmstrip() in filmstrip.js): the dots
 * alone, the 1 px lines being below what a thumbnail resolves. Nothing here is
 * lit, so the camera simply takes the main view's orientation. */
function createPainter({ scene, camera, renderer, viewer }) {
  let geometry = null;
  let dots = null;
  let builtFor = null;
  const back = new THREE.Vector3();

  function dispose() {
    if (!dots) return;
    scene.remove(dots);
    geometry.dispose();
    dots.material.dispose();
    dots = geometry = builtFor = null;
  }

  return {
    lit: false,
    begin({ key, sphere }) {
      if (builtFor !== key) {
        dispose();
        builtFor = key;
        geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(key.length), 3));
        dots = new THREE.Points(geometry, dotMaterial(boneColor(), { size: 1.5, opacity: 0.8 }));
        dots.frustumCulled = false;
        scene.add(dots);
      }
      const { center, radius } = sphere;
      const half = radius * 0.74;
      const dist = radius * 6;
      camera.quaternion.copy(viewer.stage.camera.quaternion);
      back.set(0, 0, 1).applyQuaternion(camera.quaternion);
      camera.position.copy(center).addScaledVector(back, dist);
      camera.left = -half; camera.right = half;
      camera.top = half; camera.bottom = -half;
      camera.near = 0.01;
      camera.far = radius * 30;
      camera.updateProjectionMatrix();
      const u = dots.material.uniforms;
      u.uNear.value = dist - radius;
      u.uFar.value = dist + radius;
      u.uPixelRatio.value = renderer.getPixelRatio();
    },
    isCurrent: ({ key }) => key === builtFor,
    pose(i) {
      viewer.sample(i + 1, geometry.attributes.position.array);
      geometry.attributes.position.needsUpdate = true;
    },
    tint(picked) { dots.material.uniforms.uColor.value = picked ? srcColor() : boneColor(); },
    refreshTheme() {},
    dispose,
  };
}
