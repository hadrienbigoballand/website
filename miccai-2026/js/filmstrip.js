/* A strip of thumbnails, one per step, drawn live rather than pre-rendered: it
 * works for all 24 vertebrae with no extra payload, and it can follow the main
 * view -- rotate the vertebra and the whole strip shows it from the new angle.
 *
 * The camera and lights here never move: they stand on the spine selector's
 * viewpoint, so a thumbnail is shaded exactly as a vertebra in the column is.
 * The main view is followed by turning the VERTEBRA instead.
 *
 * The row, the redraw jobs and the gestures do not care what is drawn: that is
 * a "painter". The vertebra's is below; the lungs bring their own (lungs.js).
 */

import {
  THREE, createScene, loadEnvironment, surfaceMaterial, outlineMaterial,
  refreshOutlineColor, computeNormals, srcColor, boneColor, OUTLINE_FRACTION, syncMatcap,
  WORLD_STRENGTH,
} from './viewer-core.js';

// The spine selector's viewpoint: offset along +X, +Z up.
const REF_OFFSET = new THREE.Vector3(1, 0, 0);
const REF_UP = new THREE.Vector3(0, 0, 1);

const RENDER_PX = 192;   // offscreen square, downsampled into each thumbnail
const PHONE = matchMedia('(max-width: 820px)');

/**
 * `titles` has one entry per thumbnail. `createPainter({ scene, camera,
 * renderer, count, viewer })` returns what draws them:
 *   lit              whether the scene needs the HDRI and the key light
 *   begin(data)      (re)build for `data` and aim the camera
 *   isCurrent(data)  whether what was built is still for `data`
 *   pose(i, data)    put step i + 1 in the scene
 *   tint(picked)     colour it at rest, or as the picked step
 *   refreshTheme(), dispose()
 */
export function createFilmstrip({
  container, titles, viewer, onSeek, createPainter = createMeshPainter,
}) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      // drawImage() reads the drawing buffer after the render call returns.
      preserveDrawingBuffer: true,
    });
  } catch {
    return null;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(RENDER_PX, RENDER_PX, false);
  renderer.setClearAlpha(0);
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100);
  const painter = createPainter({ scene, camera, renderer, count: titles.length, viewer });
  let ready = false;

  (painter.lit ? loadEnvironment(renderer) : Promise.resolve(null)).then((env) => {
    if (painter.lit) createScene(env).children.slice().forEach((c) => scene.add(c));
    if (env) {
      scene.environment = env;
      scene.environmentIntensity = WORLD_STRENGTH;
    }
    ready = true;
    schedule();
  });

  /* ------------------------------------------------------------- the row -- */

  const frames = [];
  for (let i = 0; i < titles.length; i++) {
    const btn = document.createElement('button');
    btn.className = 'frame';
    btn.setAttribute('aria-label', titles[i].label);
    btn.title = titles[i].title;
    const idle = document.createElement('canvas');
    idle.className = 'c-idle';
    const live = document.createElement('canvas');
    live.className = 'c-live';
    btn.append(idle, live);
    btn.addEventListener('click', () => onSeek(i + 1));
    container.appendChild(btn);
    frames.push({
      btn,
      idle, idleCtx: idle.getContext('2d'),
      live, liveCtx: live.getContext('2d'),
    });
  }

  /* -------------------------------------------------------------- render -- */

  /* A redraw is a job, done a few thumbnails per frame within FRAME_BUDGET_MS:
   * all sixteen at once made a frame of 100+ ms on a phone. A new request
   * restarts the job from the first thumbnail. */
  const FRAME_BUDGET_MS = 6;
  let job = null;

  function draw() {
    const data = viewer.frameData;
    if (!ready || !data) return;
    if (held) { pending = true; return; }

    painter.begin(data);
    job = { data, next: 0 };
    step();
  }

  function step() {
    if (!job) return;
    if (held) { pending = true; job = null; return; }
    const { data } = job;
    if (!painter.isCurrent(data)) { job = null; return; }
    const t0 = performance.now();

    const dpr = Math.min(window.devicePixelRatio, 2);

    for (let i = job.next; i < frames.length; i++) {
      if (i > job.next && performance.now() - t0 > FRAME_BUDGET_MS) {
        job.next = i;
        queued = requestAnimationFrame(() => { queued = 0; step(); });
        return;
      }
      painter.pose(i, data);

      const { btn, idle, idleCtx, live, liveCtx } = frames[i];
      // On a phone the strip's lens blows a frame up to 1.6x: render for that
      // size, so the swollen frame stays sharp.
      const lens = PHONE.matches ? 1.6 : 1;
      const w = Math.max(1, Math.round(btn.clientWidth * dpr * lens));

      painter.tint(false);
      renderer.render(scene, camera);
      if (idle.width !== w) { idle.width = w; idle.height = w; }
      idleCtx.clearRect(0, 0, w, w);
      idleCtx.drawImage(renderer.domElement, 0, 0, w, w);

      painter.tint(true);
      renderer.render(scene, camera);
      if (live.width !== w) { live.width = w; live.height = w; }
      liveCtx.clearRect(0, 0, w, w);
      liveCtx.drawImage(renderer.domElement, 0, 0, w, w);
    }
    job = null;
  }

  // At most one redraw per displayed frame, however many 'change' events the
  // controls fire in between: a drag sends one per pointer event.
  let queued = 0;
  function schedule() {
    if (queued) cancelAnimationFrame(queued);   // a pending job step included
    job = null;
    queued = requestAnimationFrame(() => { queued = 0; draw(); });
  }

  /* Held while the spine is being dragged, or every vertebra crossed would
   * rebuild the strip. The thumbnails fade to say they are out of date, and the
   * strip catches up once the finger lifts. */
  let held = false;
  let pending = false;
  function hold(on) {
    if (held === on) return;
    held = on;
    container.dataset.stale = String(on && pending);
    if (!on) {
      container.dataset.stale = 'false';
      if (pending) { pending = false; schedule(); }
    }
  }

  /* Rotating the big vertebra rotates the strip with it, on release and not
   * during the drag: copying a WebGL canvas into a 2D one makes the GPU finish
   * its frame first, and doing that 32 times per frame stuttered on a phone.
   * The controls are damped, so the bone then coasts on a little: one more
   * redraw once it has come to rest. */
  const SETTLE_MS = 120;
  const controls = viewer.stage.controls;
  let gesture = false;
  let settle = null;

  controls.addEventListener('start', () => {
    gesture = true;
    clearTimeout(settle);
  });
  controls.addEventListener('end', () => {
    if (!gesture) return;
    gesture = false;
    schedule();
  });
  controls.addEventListener('change', () => {
    if (gesture) return;                         // pointer down: wait for it
    clearTimeout(settle);                        // coasting, or set by code
    settle = setTimeout(schedule, SETTLE_MS);
  });
  window.addEventListener('themechange', () => {
    painter.refreshTheme();
    schedule();
  });

  const resize = new ResizeObserver(schedule);
  resize.observe(container);

  /* ----------------------------------------------------------------- api -- */

  function render(pos) {
    const current = Math.max(1, Math.ceil(pos - 1e-6)) - 1;
    frames.forEach(({ btn }, i) => {
      btn.setAttribute('aria-current', String(i === current && pos > 0));
      btn.dataset.done = String(i + 1 <= pos + 1e-6);
    });
  }

  function stepAt(clientX) {
    let best = 0;
    let bestDist = Infinity;
    frames.forEach(({ btn }, i) => {
      const r = btn.getBoundingClientRect();
      const d = Math.abs(clientX - (r.left + r.width / 2));
      if (d < bestDist) { bestDist = d; best = i; }
    });
    return best + 1;
  }

  return {
    render,
    stepAt,
    redraw() {
      if (held) { pending = true; container.dataset.stale = 'true'; return; }
      schedule();
    },
    hold,
    dispose() {
      resize.disconnect();
      cancelAnimationFrame(queued);
      clearTimeout(settle);
      painter.dispose();
      renderer.dispose();
    },
  };
}

/* The vertebra, lit and outlined. */
function createMeshPainter({ scene, camera, renderer, count, viewer }) {
  let mesh, outline, pivot;
  let states = [];      // { geometry, thickness } per step; see stateFor()
  let builtFor = null;  // the index array the states were built from
  let indexAttr = null;

  /** Start over if the vertebra has changed. The viewer makes a fresh index
   *  view on each load, so its identity is the test. */
  function ensureStates(data) {
    if (builtFor === data.index) return;
    dispose();
    builtFor = data.index;
    indexAttr = new THREE.BufferAttribute(data.index, 1);
    states = new Array(count).fill(null);
    stateFor(0, data);

    mesh = new THREE.Mesh(states[0].geometry, surfaceMaterial({ color: boneColor() }));
    outline = new THREE.Mesh(states[0].geometry, outlineMaterial(0.2));
    // The geometry sits in patient coordinates, so it is shifted back to the
    // origin before the pivot can spin it about its own centre.
    pivot = new THREE.Group();
    pivot.add(mesh, outline);
    scene.add(pivot);
  }

  /** One step's geometry, decoded the first time it is drawn: building all
   *  sixteen up front was the one long frame after every new vertebra. */
  function stateFor(i, data) {
    if (states[i]) return states[i];
    const positions = new Float32Array(data.nVerts * 3);
    const normals = new Float32Array(data.nVerts * 3);
    const ao = new Float32Array(data.nVerts);
    viewer.sampleState(i + 1, positions, ao);
    computeNormals(positions, data.index, normals);

    const geometry = new THREE.BufferGeometry();
    geometry.setIndex(indexAttr);
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute('aAo', new THREE.BufferAttribute(ao, 1));
    geometry.computeBoundingSphere();
    // Same fraction of the mesh as the column's clamped rule.
    states[i] = { geometry, thickness: OUTLINE_FRACTION * geometry.boundingSphere.radius };
    return states[i];
  }

  function dispose() {
    [mesh, outline].forEach((m) => { if (m) m.material.dispose(); });
    if (pivot) scene.remove(pivot);
    states.forEach((st) => st && st.geometry.dispose());
    states = [];
    builtFor = null;
    mesh = outline = pivot = null;
  }

  const centre = new THREE.Vector3();

  /**
   * Fixed camera, turning subject.
   *
   * Framed on the bounding sphere, so no rotation can push the vertebra out of
   * frame, and identically for all 16 or it would jitter along the strip.
   */
  function aimCamera(data) {
    centre.set(
      data.bboxMin[0] + data.bboxSize[0] / 2,
      data.bboxMin[1] + data.bboxSize[1] / 2,
      data.bboxMin[2] + data.bboxSize[2] / 2,
    );
    const radius = 0.5 * Math.hypot(...data.bboxSize);

    camera.up.copy(REF_UP);
    camera.position.copy(centre).addScaledVector(REF_OFFSET, radius * 6);
    camera.lookAt(centre);
    const half = radius * 0.74;
    camera.left = -half; camera.right = half;
    camera.top = half; camera.bottom = -half;
    camera.near = 0.01;
    camera.far = radius * 30;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();

    // Show what the main view shows: for the subject to face this camera the
    // way it faces the main one, turn it by q_here * q_main^-1.
    pivot.position.copy(centre);
    mesh.position.copy(centre).negate();
    outline.position.copy(centre).negate();
    pivot.quaternion
      .copy(camera.quaternion)
      .multiply(viewer.stage.camera.quaternion.clone().invert());
  }

  return {
    lit: true,
    begin(data) {
      ensureStates(data);
      aimCamera(data);
      syncMatcap(renderer, scene, camera);
    },
    isCurrent: (data) => data.index === builtFor,
    pose(i, data) {
      const st = stateFor(i, data);
      mesh.geometry = outline.geometry = st.geometry;
      outline.material.uniforms.uThickness.value = st.thickness;
    },
    tint(picked) { mesh.material.color.copy(picked ? srcColor() : boneColor()); },
    refreshTheme() { if (outline) refreshOutlineColor(outline.material); },
    dispose,
  };
}
