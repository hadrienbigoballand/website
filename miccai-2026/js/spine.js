/* The vertebra picker: a real spine seen from the side, not a stack of bars.
   It reuses atlas.bin, so it costs one extra draw pass and no extra download. */

import {
  THREE, createStage, createScene, loadEnvironment, surfaceMaterial,
  outlineMaterial, refreshOutlineColor, updateOutlineThickness, fitOrtho, srcColor,
  projectedBounds, boneColor, WORLD_STRENGTH,
} from './viewer-core.js';
import { loadBlob } from './binio.js';
import { buildAtlasGeometries, atlasCentre } from './atlas-data.js';

/** Per-second rate of the colour blend; the highlight travels, never snaps. */
const HIGHLIGHT_EASE = 13;

/** ms of stillness on one vertebra before a drag loads it, when its file still
 *  has to be downloaded; see aim(). */
const COMMIT_DELAY = 90;

/** How far to either side of the column still counts as pointing at it. */
const BAND_MARGIN_PX = 30;

/* The magnifier, on a phone. There the column is ~90 px wide for 24 bones, so
 * each one is a few pixels tall under a finger that covers five of them. While
 * it is being dragged, the vertebra under the finger and its neighbours swell
 * with a gaussian falloff -- the Dock's magnification, not a camera zoom -- and
 * the rest of the column gives up the room, so both ends stay where they were.
 *
 * Only the drawing moves. Resolving the finger still reads the RESTING layout
 * (projectedBounds ignores the mesh transforms), or the slider would chase its
 * own lens: magnify around T7, the bones below slide down, the finger is now
 * over T6, the lens moves up, and so on. */
const MAGNIFY = matchMedia('(max-width: 820px)');
/** Extra scale at the centre of the lens: 1 + MAG_PEAK before the column
 *  shrinks to make room, so about 1.5x on the bone itself. */
const MAG_PEAK = 0.62;
/** Falloff, in vertebrae: the two neighbours on either side still grow. */
const MAG_SIGMA = 1.6;
/** Per-second rates: the lens opening/closing, and following the finger. */
const MAG_RATE = 7;
const FOCUS_RATE = 11;
/** ms the lens stays open after the finger lifts, so the result is readable. */
const MAG_HOLD_MS = 700;

export function createSpineSelector({ container, atlas, labelEl, onSelect, isReady, onDrag }) {
  // 'none': it is a picker with its own drag, so a vertical swipe on the
  // column picks a vertebra instead of scrolling the page.
  const stage = createStage(container, { onFrame, onResize, radius: 300, touch: 'none' });
  if (!stage) return null;

  const entries = [];
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let pointerInside = false;
  let hovered = null;
  let selectedLabel = null;
  let committedLabel = null;
  let dragging = false;
  let commitTimer = null;
  let halfW = 1;
  let halfH = 1;
  let labelKey = null;
  const at = { x: 0, y: 0 };

  let ordered = [];           // entries by label, top of the column first
  let focus = 0;              // the lens's centre, as a continuous index; eased
  let mag = 0;                // how open the lens is, 0..1; eased
  let magWant = 0;
  let magTimer = null;
  let magApplied = false;     // whether any mesh currently carries a transform

  loadEnvironment(stage.renderer).then((env) => {
    createScene(env).children.slice().forEach((c) => stage.scene.add(c));
    if (env) {
      stage.scene.environment = env;
      stage.scene.environmentIntensity = WORLD_STRENGTH;
    }
    stage.invalidate();
  });

  async function load() {
    const buffer = await loadBlob(atlas.file);
    const group = new THREE.Group();
    const outlineGroup = new THREE.Group();

    for (const { item, geometry } of buildAtlasGeometries(buffer, atlas)) {
      const mesh = new THREE.Mesh(geometry, surfaceMaterial({ color: boneColor() }));
      mesh.userData = item;
      group.add(mesh);

      const outline = new THREE.Mesh(geometry, outlineMaterial(0.3));
      outlineGroup.add(outline);

      const centre = geometry.boundingBox.getCenter(new THREE.Vector3());
      entries.push({ item, mesh, outline, mix: 0, centre, index: 0 });
    }
    ordered = entries.slice().sort((a, b) => a.item.label - b.item.label);
    ordered.forEach((e, i) => { e.index = i; });
    stage.scene.add(group, outlineGroup);
    frame();
  }

  /** Lateral view: superior to the left, exactly how a sagittal figure reads. */
  function frame() {
    const c = atlasCentre(atlas);
    halfW = atlas.bboxSize[1] / 2;  // anterior-posterior runs across the column
    halfH = atlas.bboxSize[2] / 2;  // superior-inferior runs down it
    stage.controls.target.copy(c);
    stage.camera.position.copy(c).add(new THREE.Vector3(1, 0, 0).multiplyScalar(halfH * 8));
    stage.camera.up.set(0, 0, 1);
    stage.camera.near = 0.01;
    stage.camera.far = halfH * 40;
    fitOrtho(stage.camera, container, halfW, halfH, 1.04);
    stage.controls.update();
    stage.controls.enabled = false; // it is a picker, not a viewer
    stage.invalidate();
  }

  function onResize() {
    if (!entries.length) return;
    fitOrtho(stage.camera, container, halfW, halfH, 1.04);
    applyLens();                   // its sideways clamp reads the frustum
    placeLabel(currentEntry());
  }

  /**
   * Which vertebra the pointer means, in client pixels.
   *
   * A raycast, for precise pointing. In the gap between two vertebrae it hits
   * nothing: that resolves to the nearest one by screen height, provided the
   * pointer is beside the column at all.
   *
   * `byHeight` drops the raycast entirely, and a drag uses it: it is a slider
   * and has to be monotonic in position, where a raycast stutters (T8, T7, T9)
   * because a spinous process overhangs its neighbour. It also keeps tracking
   * once the pointer leaves the column.
   */
  function resolveAt(clientX, clientY, { byHeight = false } = {}) {
    if (!entries.length) return null;
    // Only a render refreshes the camera's world inverse, and a pointer event
    // can land before the first one: projecting would then miss by far.
    stage.camera.updateMatrixWorld();
    const rect = container.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    pointer.x = (px / rect.width) * 2 - 1;
    pointer.y = -(py / rect.height) * 2 + 1;

    if (!byHeight) {
      raycaster.setFromCamera(pointer, stage.camera);
      const hit = raycaster.intersectObjects(entries.map((e) => e.mesh), false)[0];
      if (hit) return entries.find((e) => e.mesh === hit.object) || null;
    }

    let best = null;
    let bestDy = Infinity;
    let beside = false;
    for (const e of entries) {
      const b = projectedBounds(e.mesh.geometry, stage.camera, container);
      if (px >= b.left - BAND_MARGIN_PX && px <= b.right + BAND_MARGIN_PX) beside = true;
      // Distance to the centre, not to the band: centres are ordered down the
      // column, so nearest-centre is monotonic in y where nearest-edge ties.
      const dy = Math.abs(py - b.cy);
      if (dy < bestDy) { bestDy = dy; best = e; }
    }
    return (byHeight || beside) ? best : null;
  }

  /**
   * The name sits just off the right-hand silhouette of the column, at the
   * height of its own vertebra, so it tracks the curve of the spine. On a phone
   * the column is the last thing before the edge of the page, so the name is
   * measured, and flipped to the left where it would be cut off.
   */
  function placeLabel(entry) {
    if (!labelEl) return;
    if (!entry) {
      labelEl.dataset.shown = 'false';
      labelKey = null;
      return;
    }
    const { item } = entry;
    const b = drawnBounds(entry);
    const key = `${item.label}:${b.right.toFixed(1)}:${b.cy.toFixed(1)}`;
    if (key === labelKey) return;
    labelKey = key;
    labelEl.textContent = item.name;
    labelEl.style.setProperty('--ly', `${b.cy}px`);
    labelEl.dataset.shown = 'true';

    // offsetWidth, NOT getBoundingClientRect: the position is transitioned, so
    // the rect still reports where the label is coming from. The width includes
    // the 7 px that hold the name off the bone.
    labelEl.dataset.side = 'right';
    const originX = container.getBoundingClientRect().left;
    const fits = originX + b.right + labelEl.offsetWidth
      <= document.documentElement.clientWidth - 4;
    labelEl.dataset.side = fits ? 'right' : 'left';
    labelEl.style.setProperty('--lx', `${fits ? b.right : b.left}px`);
  }

  const _p = new THREE.Vector3();

  /** Screen bounds of a vertebra as it is drawn, lens included. The lens scales
   *  the mesh by `s` about its centre and moves it, which an orthographic
   *  camera maps to the same scale about the centre's projection. */
  function drawnBounds(entry) {
    const b = projectedBounds(entry.mesh.geometry, stage.camera, container);
    if (!magApplied) return b;
    const s = entry.mesh.scale.x;
    _p.copy(entry.centre).project(stage.camera);
    const ox = (_p.x * 0.5 + 0.5) * container.clientWidth;
    const oy = (-_p.y * 0.5 + 0.5) * container.clientHeight;
    _p.copy(entry.centre).multiplyScalar(s).add(entry.mesh.position).project(stage.camera);
    const nx = (_p.x * 0.5 + 0.5) * container.clientWidth;
    const ny = (-_p.y * 0.5 + 0.5) * container.clientHeight;
    const left = nx + (b.left - ox) * s, right = nx + (b.right - ox) * s;
    const top = ny + (b.top - oy) * s, bottom = ny + (b.bottom - oy) * s;
    return { left, right, top, bottom, cx: (left + right) / 2, cy: (top + bottom) / 2 };
  }

  const _seg = new THREE.Vector3();
  const _err = new THREE.Vector3();
  const _hw = new THREE.Vector3();

  /**
   * Lay the column out under the lens. Each bone gets a size from a gaussian
   * around `focus`; each gap between two centres is stretched by the mean of
   * its two bones, so neighbours never overlap; and the whole is scaled back
   * so the column keeps its length. The chain is then bent back by whatever
   * the curve left over, so the last vertebra lands exactly where it rests.
   */
  function applyLens() {
    const n = ordered.length;
    if (!n) return;
    if (mag < 1e-3) {
      if (magApplied) {
        for (const e of ordered) {
          e.mesh.scale.setScalar(1);
          e.mesh.position.set(0, 0, 0);
          e.outline.scale.setScalar(1);
          e.outline.position.set(0, 0, 0);
        }
        magApplied = false;
      }
      return;
    }
    const size = ordered.map((e, i) => 1 + MAG_PEAK * mag * Math.exp(-(((i - focus) / MAG_SIGMA) ** 2)));
    let rest = 0, grown = 0;
    for (let k = 0; k < n - 1; k++) {
      const len = ordered[k + 1].centre.distanceTo(ordered[k].centre);
      rest += len;
      grown += len * (size[k] + size[k + 1]) / 2;
    }
    const norm = rest / grown;
    const centres = ordered.map(() => new THREE.Vector3());
    centres[0].copy(ordered[0].centre);
    for (let k = 0; k < n - 1; k++) {
      _seg.subVectors(ordered[k + 1].centre, ordered[k].centre)
        .multiplyScalar((size[k] + size[k + 1]) / 2 * norm);
      centres[k + 1].copy(centres[k]).add(_seg);
    }
    _err.subVectors(ordered[n - 1].centre, centres[n - 1]);
    // Kept inside the canvas sideways, where a swollen lumbar bone would be cut
    // off, with a margin for the contour, which is drawn outwards.
    const cam = stage.camera;
    const span = (cam.right - cam.left) / cam.zoom;
    const margin = span * 0.06;
    const yMin = stage.controls.target.y + cam.left / cam.zoom + margin;
    const yMax = stage.controls.target.y + cam.right / cam.zoom - margin;
    for (let i = 0; i < n; i++) {
      const e = ordered[i];
      const bb = e.mesh.geometry.boundingBox;
      const wide = bb.max.y - bb.min.y;
      // And no wider than what is left: a bone that cannot fit at full size
      // swells only as far as it can.
      const s = Math.min(size[i] * norm, Math.max(1, (yMax - yMin) / wide));
      centres[i].addScaledVector(_err, n > 1 ? i / (n - 1) : 0);
      _hw.subVectors(bb.max, bb.min).multiplyScalar(s / 2);
      const lo = yMin + _hw.y, hi = yMax - _hw.y;
      // A bone held to the size cap above has lo == hi, give or take a
      // rounding: centred then, rather than not placed at all (L2, L3).
      centres[i].y = lo < hi ? Math.min(hi, Math.max(lo, centres[i].y)) : (lo + hi) / 2;
      // Scale about the bone's own centre, then carry that centre to centres[i].
      e.mesh.scale.setScalar(s);
      e.mesh.position.copy(e.centre).multiplyScalar(-s).add(centres[i]);
      e.outline.scale.copy(e.mesh.scale);
      e.outline.position.copy(e.mesh.position);
    }
    magApplied = true;
  }

  function openLens() {
    clearTimeout(magTimer);
    magTimer = null;
    if (!MAGNIFY.matches) return;
    // Opened from shut, it grows where the finger is instead of sliding over
    // from wherever it last closed.
    if (mag < 0.02) {
      const e = entries.find((x) => x.item.label === selectedLabel);
      if (e) focus = e.index;
    }
    magWant = 1;
    stage.invalidate();
  }

  function closeLensSoon() {
    clearTimeout(magTimer);
    magTimer = setTimeout(() => { magTimer = null; magWant = 0; stage.invalidate(); }, MAG_HOLD_MS);
  }

  function currentEntry() {
    if (hovered) return entries.find((e) => e.item === hovered) || null;
    return entries.find((e) => e.item.label === selectedLabel) || null;
  }

  function setHovered(item) {
    if (hovered === item) return;
    hovered = item;
    // Not while dragging: the cursor is 'grabbing' for the whole gesture.
    if (!dragging) container.style.cursor = item ? 'pointer' : 'default';
    placeLabel(currentEntry());
    stage.invalidate();
  }

  container.addEventListener('pointermove', (event) => {
    at.x = event.clientX;
    at.y = event.clientY;
    pointerInside = true;
    if (dragging) aim(resolveAt(at.x, at.y, { byHeight: true }));
    stage.invalidate();
  });

  container.addEventListener('pointerleave', () => {
    if (dragging) return;          // a capture keeps the drag alive off-canvas
    pointerInside = false;
    setHovered(null);
  });

  container.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    at.x = event.clientX;
    at.y = event.clientY;
    // With the lens still open from the last drag, the bones are not where they
    // rest; a raycast would pick the drawn one and the drag that follows, which
    // reads the resting layout, would jump. Height it is, like the drag.
    const entry = resolveAt(at.x, at.y, { byHeight: magApplied });
    if (!entry) return;
    dragging = true;
    onDrag?.(true);
    pointerInside = true;
    try { container.setPointerCapture(event.pointerId); } catch { /* no capture */ }
    container.style.cursor = 'grabbing';
    aim(entry);
    openLens();
    event.preventDefault();
  });

  const endDrag = (event) => {
    if (!dragging) return;
    dragging = false;
    try { container.releasePointerCapture(event.pointerId); } catch { /* gone */ }
    container.style.cursor = hovered ? 'pointer' : 'default';
    commitNow();                   // whatever it landed on, load it now
    closeLensSoon();
    onDrag?.(false);
  };
  container.addEventListener('pointerup', endDrag);
  container.addEventListener('pointercancel', endDrag);

  /**
   * Point at a vertebra: highlight and label move at once, and so does the big
   * view when the file is already in memory, which is the usual case since the
   * page prefetches them all.
   *
   * Otherwise the load waits for COMMIT_DELAY, so that one sweep of the column
   * does not fire two dozen ~1 MB fetches. The release always commits.
   */
  function aim(entry) {
    if (!entry) return;
    setSelection(entry.item.label);
    clearTimeout(commitTimer);
    if (isReady?.(entry.item.label)) commitNow();
    else commitTimer = setTimeout(commitNow, COMMIT_DELAY);
  }

  function setSelection(label) {
    if (selectedLabel === label) return;
    selectedLabel = label;
    placeLabel(currentEntry());
    stage.invalidate();
  }

  function commitNow() {
    clearTimeout(commitTimer);
    commitTimer = null;
    if (selectedLabel == null || selectedLabel === committedLabel) return;
    committedLabel = selectedLabel;
    onSelect?.(committedLabel);
  }

  function select(label) {
    setSelection(label);
    commitNow();
  }

  function onFrame(dt) {
    for (const e of entries) {
      const r = e.outline.geometry.boundingSphere?.radius;
      if (r && updateOutlineThickness(e.outline, stage.camera, r)) stage.invalidate();
    }
    if (pointerInside && entries.length) {
      // During a drag too: currentEntry() prefers `hovered` over the selection,
      // so a stale one would pin the label where the drag started.
      const entry = resolveAt(at.x, at.y, { byHeight: dragging });
      if (entry || !dragging) setHovered(entry ? entry.item : null);
    }
    if (entries.length) placeLabel(currentEntry());

    // The lens: opens and closes, and follows the selection, both eased.
    let moving = false;
    if (!MAGNIFY.matches) magWant = 0;
    if (Math.abs(magWant - mag) > 1e-3) {
      mag += (magWant - mag) * Math.min(1, dt * MAG_RATE);
      moving = true;
    } else if (mag !== magWant) {
      mag = magWant;
      moving = true;
    }
    const sel = entries.find((x) => x.item.label === selectedLabel);
    if (sel && Math.abs(sel.index - focus) > 1e-3) {
      focus += (sel.index - focus) * Math.min(1, dt * FOCUS_RATE);
      moving = true;
    } else if (sel && focus !== sel.index) {
      focus = sel.index;
      moving = true;
    }
    if (moving || (mag > 0 && !magApplied)) {
      applyLens();
      if (entries.length) placeLabel(currentEntry());
    }

    // The highlight is eased, so that dragging reads as one highlight
    // travelling down the column. Colour only: dimming with opacity would let
    // the contour shell show through the surface.
    const bone = boneColor();
    const src = srcColor();
    const k = Math.min(1, dt * HIGHLIGHT_EASE);
    for (const e of entries) {
      const goal = (e.item.label === selectedLabel || e.item === hovered) ? 1 : 0;
      if (Math.abs(goal - e.mix) > 1e-3) {
        e.mix += (goal - e.mix) * k;
        moving = true;
      } else if (e.mix !== goal) {
        e.mix = goal;
        moving = true;
      }
      e.mesh.material.color.copy(bone).lerp(src, e.mix);
    }
    return moving;
  }

  return {
    stage,
    load,
    select,
    refreshTheme() {
      entries.forEach((e) => refreshOutlineColor(e.outline.material));
      stage.invalidate();
    },
    dispose() { stage.dispose(); },
  };
}
