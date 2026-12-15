/* Screen 3: one vertebra, its 16 registration steps, and the spine selector. */

import {
  THREE, createStage, createScene, loadEnvironment, surfaceMaterial,
  outlineMaterial, refreshOutlineColor, computeNormals, srcColor, tgtColor,
  updateOutlineThickness,
} from './viewer-core.js';
import { loadBlob, view, dequantise, dequantiseLerp, lerpU8ToFloat } from './binio.js';

const STEP_SECONDS = 0.42;

export function createVertebraViewer({ container, manifest, ui }) {
  // Reframing on resize is not optional: centreOn writes the orthographic
  // bounds from the container's aspect, and without this they kept whatever
  // aspect the vertebra happened to load at -- a wide-then-narrow window left
  // the bone outside its own frustum and the canvas simply went black.
  const stage = createStage(container, {
    onFrame,
    radius: 40,
    onResize: () => { if (asset) centreOn(asset); },
    // On a phone one finger turns the bone straight away; the page scrolls
    // from the screen around the viewer, the spine and the strip.
    touch: 'direct',
  });
  if (!stage) return null;

  let env = null;
  let asset = null;        // the vertebra currently loaded
  let states = [];         // Uint16Array per state
  let aoStates = [];       // Uint8Array per state
  let positions, normals, ao, index;
  let geometry, mesh, outline, targetMesh;
  let bboxMin, bboxSize;

  let pos = 0;             // continuous position in [0, nSteps]
  let goal = 0;
  let playing = false;
  let loadToken = 0;

  loadEnvironment(stage.renderer).then((e) => {
    env = e;
    const lit = createScene(e);
    lit.children.slice().forEach((c) => stage.scene.add(c));
    if (e) {
      stage.scene.environment = e;
      stage.scene.environmentIntensity = 1.2;
    }
    stage.invalidate();
  });

  /* ------------------------------------------------------------- loading -- */

  async function load(entry) {
    const token = ++loadToken;
    const buffer = await loadBlob(entry.file);
    if (token !== loadToken) return; // a faster click won

    asset = entry;
    bboxMin = entry.bboxMin;
    bboxSize = entry.bboxSize;

    const b = entry.buffers;
    const nV = entry.nVerts;
    index = view(buffer, b.faces);
    const allPos = view(buffer, b.positions);
    const allAo = view(buffer, b.ao);
    states = [];
    aoStates = [];
    for (let s = 0; s < entry.nStates; s++) {
      states.push(allPos.subarray(s * nV * 3, (s + 1) * nV * 3));
      aoStates.push(allAo.subarray(s * nV, (s + 1) * nV));
    }

    positions = new Float32Array(nV * 3);
    normals = new Float32Array(nV * 3);
    ao = new Float32Array(nV);

    disposeMeshes();

    geometry = new THREE.BufferGeometry();
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    const posAttr = new THREE.BufferAttribute(positions, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    const nrmAttr = new THREE.BufferAttribute(normals, 3);
    nrmAttr.setUsage(THREE.DynamicDrawUsage);
    const aoAttr = new THREE.BufferAttribute(ao, 1);
    aoAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', posAttr);
    geometry.setAttribute('normal', nrmAttr);
    geometry.setAttribute('aAo', aoAttr);

    mesh = new THREE.Mesh(geometry, surfaceMaterial({
      color: srcColor(), kernel: true,
    }));
    outline = new THREE.Mesh(geometry, outlineMaterial(0.1));

    stage.scene.add(mesh, outline);

    buildTarget(buffer, entry);
    centreOn(entry);

    pos = 0;
    goal = 0;
    playing = false;
    applyPosition(true);
    ui.onLoaded(entry);
    stage.invalidate();
  }

  function buildTarget(buffer, entry) {
    const b = entry.buffers;
    const tv = entry.target.nVerts;
    const tp = new Float32Array(tv * 3);
    dequantise(view(buffer, b.targetPositions), bboxMin, bboxSize, tp);
    const tn = new Float32Array(tv * 3);
    const ti = view(buffer, b.targetFaces);
    computeNormals(tp, ti, tn);
    const tao = new Float32Array(tv);
    lerpU8ToFloat(view(buffer, b.targetAo), view(buffer, b.targetAo), 0, tao);

    const g = new THREE.BufferGeometry();
    g.setIndex(new THREE.BufferAttribute(ti, 1));
    g.setAttribute('position', new THREE.BufferAttribute(tp, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(tn, 3));
    g.setAttribute('aAo', new THREE.BufferAttribute(tao, 1));

    // Backfaces only, like Blender's blue cage: the target reads as an
    // envelope around the moving source instead of a film in front of it.
    targetMesh = new THREE.Mesh(g, surfaceMaterial({
      color: tgtColor(), opacity: 0.42,
    }));
    targetMesh.material.side = THREE.BackSide;
    targetMesh.material.depthWrite = false;
    targetMesh.renderOrder = -1;

    stage.scene.add(targetMesh);
  }

  function disposeMeshes() {
    [mesh, outline, targetMesh].forEach((m) => {
      if (!m) return;
      m.parent?.remove(m);
      m.material.dispose();
    });
    if (geometry) geometry.dispose();
    if (targetMesh) targetMesh.geometry.dispose();
    mesh = outline = targetMesh = geometry = null;
  }

  function centreOn(entry) {
    const c = new THREE.Vector3(
      entry.bboxMin[0] + entry.bboxSize[0] / 2,
      entry.bboxMin[1] + entry.bboxSize[1] / 2,
      entry.bboxMin[2] + entry.bboxSize[2] / 2,
    );
    // The orthographic box is r tall and r * aspect wide, so on a portrait
    // canvas -- a phone -- the width is the smaller of the two and the bone
    // loses its transverse processes off both sides. Divide by the aspect when
    // it is under 1 and the fit covers whichever dimension is tighter. On a
    // wide canvas this is exactly the old value.
    const r = fitRadius(entry);
    stage.controls.target.copy(c);
    const dir = new THREE.Vector3(0, Math.sin(THREE.MathUtils.degToRad(20)), Math.cos(THREE.MathUtils.degToRad(20)));
    stage.camera.position.copy(c).addScaledVector(dir, r * 8);
    stage.camera.near = 0.01;
    stage.camera.far = r * 40;
    stage.camera.zoom = 1;
    setFrustum(r);
    stage.controls.update();
  }

  /* The right inset: a strip of the canvas, in CSS pixels, that something
   * else is drawn over -- on a phone the spine selector lies on top of the
   * stage's right edge. The bone is fitted to, and centred in, what is left.
   *
   * It is a property of the camera rather than of the layout so that it can
   * move: hiding the spine eases the inset to zero and the bone grows into
   * the freed width frame by frame. Doing the same by resizing the canvas
   * reallocated the drawing buffer on every frame of the transition, and
   * that is what stuttered. */
  let inset = 0;
  let insetFrom = 0, insetTo = 0, insetT = 1;
  const INSET_MOVE_S = 0.38;

  /** Aspect of the part of the canvas the bone actually has. */
  function freeAspect() {
    const w = Math.max(1, (container.clientWidth || 1) - inset);
    return w / (container.clientHeight || 1);
  }

  /** Half-height of the view that holds the whole bone. */
  function fitRadius(entry) {
    return Math.max(...entry.bboxSize) * 0.62 / Math.min(1, freeAspect());
  }

  function setFrustum(r) {
    const w = container.clientWidth || 1, h = container.clientHeight || 1;
    const cam = stage.camera;
    cam.top = r;
    cam.bottom = -r;
    cam.left = -r * (w / h);
    cam.right = r * (w / h);
    // Shifting the view, not the target: the orbit still turns about the
    // bone's own centre, it is only drawn half an inset to the left.
    if (inset > 0.5) cam.setViewOffset(w, h, inset / 2, 0, w, h);
    else cam.clearViewOffset();
    cam.updateProjectionMatrix();
  }

  /** Refit to the current inset without touching the orientation or the
   *  zoom: centreOn() would put the camera back on its opening pose. */
  function refit() {
    if (!asset) return;
    setFrustum(fitRadius(asset));
    stage.invalidate();
  }

  /* -------------------------------------------------------------- kernel -- */

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let kernelOn = false;
  let pointerInside = false;
  let kernelMix = 0;          // eased, so the halo does not pop on and off
  let kernelHit = false;

  /** r for the step the timeline is sitting on. Piecewise constant on purpose:
   *  the real run holds one radius for four iterations and then drops to the
   *  next scale, so the halo should jump where the scale jumps. Interpolating
   *  would draw radii the algorithm never used. */
  function kernelRadiusAt(p) {
    const steps = manifest.steps;
    if (!steps || !steps.length) return 10;
    const i = Math.max(0, Math.min(steps.length - 1, Math.floor(p)));
    return steps[i].kernel_radius_r;
  }

  function traceKernel() {
    if (!mesh) return;
    const u = mesh.material.userData;
    kernelHit = false;
    if (!kernelOn || !pointerInside) return;
    raycaster.setFromCamera(ndc, stage.camera);
    const hit = raycaster.intersectObject(mesh, false)[0];
    if (!hit) return;
    // The mesh sits at identity, but going through worldToLocal keeps this
    // correct if it is ever parented or moved: vKernelPos is object space.
    mesh.worldToLocal(u.uKernelCentre.value.copy(hit.point));
    u.uKernelRadius.value = kernelRadiusAt(pos);
    kernelHit = true;
  }

  function onPointerMove(ev) {
    const r = stage.renderer.domElement.getBoundingClientRect();
    ndc.x = ((ev.clientX - r.left) / r.width) * 2 - 1;
    ndc.y = -((ev.clientY - r.top) / r.height) * 2 + 1;
    pointerInside = true;
    if (kernelOn) stage.invalidate();
  }

  function onPointerLeave() {
    pointerInside = false;
    if (kernelOn) stage.invalidate();
  }

  stage.renderer.domElement.addEventListener('pointermove', onPointerMove);
  stage.renderer.domElement.addEventListener('pointerleave', onPointerLeave);

  /* ------------------------------------------------------------ stepping -- */

  /** Where along the trajectory step `p` sits, and between which two states. */
  function resolve(p) {
    const nSteps = manifest.nSteps;
    const clamped = Math.max(0, Math.min(nSteps, p));
    if (asset.mode === 'steps') {
      const i = Math.min(Math.floor(clamped), asset.nStates - 2);
      return { a: i, b: i + 1, t: clamped - i };
    }
    // Placeholder: two stored states, paced by the real run's arc length.
    const prof = manifest.progressProfile;
    const i = Math.min(Math.floor(clamped), prof.length - 2);
    const local = clamped - i;
    const u = prof[i] * (1 - local) + prof[i + 1] * local;
    return { a: 0, b: 1, t: u };
  }

  function applyPosition(force = false) {
    if (!asset) return;
    const { a, b, t } = resolve(pos);
    dequantiseLerp(states[a], states[b], t, bboxMin, bboxSize, positions);
    lerpU8ToFloat(aoStates[a], aoStates[b], t, ao);
    computeNormals(positions, index, normals);
    geometry.attributes.position.needsUpdate = true;
    geometry.attributes.normal.needsUpdate = true;
    geometry.attributes.aAo.needsUpdate = true;
    // The raycast tests the bounding sphere before it tests any triangle, so a
    // sphere left over from the rest pose makes the halo drop out at the edges
    // once the mesh has moved. Cheap enough at 10 k vertices to just redo it.
    if (force || kernelOn) geometry.computeBoundingSphere();
    ui.onPosition(pos);
    stage.invalidate();
  }

  function onFrame(dt) {
    let busy = false;

    if (insetT < 1) {
      insetT = Math.min(1, insetT + dt / INSET_MOVE_S);
      // Ease in and out, like the spine sliding beside it.
      const k = insetT * insetT * (3 - 2 * insetT);
      inset = insetFrom + (insetTo - insetFrom) * k;
      refit();
      busy = true;
    }

    if (mesh && mesh.material.userData.uKernelMix) {
      traceKernel();
      const want = kernelHit ? 1 : 0;
      if (Math.abs(want - kernelMix) > 1e-3) {
        kernelMix += (want - kernelMix) * Math.min(1, dt * 14);
        busy = true;
      } else {
        kernelMix = want;
      }
      mesh.material.userData.uKernelMix.value = kernelMix;
      if (kernelOn) mesh.material.userData.uKernelRadius.value = kernelRadiusAt(pos);
    }
    if (outline && geometry.boundingSphere) {
      if (updateOutlineThickness(outline, stage.camera, geometry.boundingSphere.radius)) {
        stage.invalidate();
      }
    }
    if (!asset) return busy;

    if (playing) {
      pos += dt / STEP_SECONDS;
      if (pos >= manifest.nSteps) {
        pos = manifest.nSteps;
        playing = false;
        ui.onPlayState(false);
      }
      applyPosition();
      return true;
    }
    if (Math.abs(goal - pos) > 1e-3) {
      pos += (goal - pos) * Math.min(1, dt * 9);
      applyPosition();
      return true;
    }
    if (pos !== goal) {
      pos = goal;
      applyPosition();
    }
    return busy;
  }

  /* ----------------------------------------------------------------- api -- */

  return {
    stage,
    load,
    get asset() { return asset; },
    get position() { return pos; },
    /** Geometry the filmstrip needs to draw the same mesh at another size. */
    get frameData() {
      return asset ? { index, nVerts: asset.nVerts, bboxMin, bboxSize } : null;
    },
    /** Decode one whole step into caller-owned buffers. */
    sampleState(step, outPos, outAo) {
      if (!asset) return;
      const { a, b, t } = resolve(step);
      dequantiseLerp(states[a], states[b], t, bboxMin, bboxSize, outPos);
      lerpU8ToFloat(aoStates[a], aoStates[b], t, outAo);
    },
    goTo(p) { goal = Math.max(0, Math.min(manifest.nSteps, p)); playing = false; ui.onPlayState(false); },
    togglePlay() {
      if (playing) { playing = false; }
      else { if (pos >= manifest.nSteps - 1e-3) { pos = 0; } playing = true; }
      ui.onPlayState(playing);
      stage.invalidate();
    },
    setTargetVisible(v) { if (targetMesh) { targetMesh.visible = v; stage.invalidate(); } },
    setKernelVisible(v) {
      kernelOn = v;
      if (!v) pointerInside = false;
      if (v && geometry) geometry.computeBoundingSphere();
      stage.invalidate();
    },
    /** The radius the halo is drawing right now, for the caption. */
    get kernelRadius() { return kernelRadiusAt(pos); },
    /** Reserve `px` CSS pixels on the right of the canvas; see `inset`. */
    setRightInset(px, animate = true) {
      px = Math.max(0, px);
      if (px === insetTo) return;
      insetFrom = inset;
      insetTo = px;
      if (animate && asset) {
        insetT = 0;
      } else {
        insetT = 1;
        inset = px;
        refit();
      }
      stage.invalidate();
    },
    refreshTheme() { if (outline) { refreshOutlineColor(outline.material); stage.invalidate(); } },
    dispose() {
      stage.renderer.domElement.removeEventListener('pointermove', onPointerMove);
      stage.renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
      disposeMeshes();
      stage.dispose();
    },
  };
}
