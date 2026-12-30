/* The Blender look, in WebGL.
 *
 * Everything here is a deliberate match for blender/miccai_style.py:
 *   VIEW_TRANSFORM "AgX"           -> THREE.AgXToneMapping
 *   world forest.exr @ 1.2         -> the same EXR through PMREM, intensity 1.2
 *   Principled, roughness .7       -> MeshStandardMaterial, metalness 0
 *   patte_tail() AO multiply @ .5  -> baseColor *= (0.5 + 0.5 * ao), baked
 *   mat_contour() inverted hull    -> BackSide shell pushed along the normal
 *   ortho cam, 20 deg tilt         -> OrthographicCamera, same default pose
 *
 * Lighting is the exception: surfaces are shaded by a matcap that follows the
 * view. The matcap is not drawn by hand, it is BAKED from the lighting above
 * (see bakeMatcap), so at each figure's opening pose the colours are exactly
 * what the HDRI and the key gave; only orbiting no longer changes them.
 *
 * The one honest divergence: Cycles bounces light between parts and we do not,
 * so there is no colour bleeding.  On roughness-0.7 dielectrics under an HDRI
 * that is invisible.  The AO term is what carries the read, and it is baked.
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EXRLoader } from 'three/addons/loaders/EXRLoader.js';
import { assetURL } from './asset-base.js';

export const CAM_TILT_DEG = 20.0;
export const ROUGHNESS = 0.7;
export const AO_MIX = 0.5;
export const WORLD_STRENGTH = 1.2;
export const TRAIT_FRACTION = 1.15 / 348.267; // contour thickness / frame height

// SRC_BASE_LINEAR pushed through HueSaturation(saturation=1.3) in Blender.
export const SRC_LINEAR = [1.0, 0.0, 0.008];
export const TGT_HEX = 0x1f77b4;
export const CONTOUR_DAY = 0x15151a;   // CONTOUR_HEX
export const CONTOUR_NIGHT = 0xe8e8ec; // HUD_HEX: a near-black rim vanishes on #18181a

// Every picker draws unselected anatomy in this tone and the selection in
// SRC red, so the vertical selector and the filmstrip share one grammar.
export const BONE_HEX = 0xb9b2a6;

let envPromise = null;

export function isNight() {
  return document.body.classList.contains('night');
}

export function srcColor() {
  return new THREE.Color().setRGB(...SRC_LINEAR, THREE.LinearSRGBColorSpace);
}

export function tgtColor() {
  return new THREE.Color().setHex(TGT_HEX, THREE.SRGBColorSpace);
}

export function boneColor() {
  return new THREE.Color().setHex(BONE_HEX, THREE.SRGBColorSpace);
}

/* ------------------------------------------------------------- renderer -- */

export function createRenderer(container) {
  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,          // film_transparent: the page shows through
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearAlpha(0);
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  container.appendChild(renderer.domElement);
  return renderer;
}

/**
 * forest.exr, the same file Blender lights these renders with.
 *
 * The EXR itself is fetched and parsed once -- that part is CPU data and is
 * shared.  The PMREM cube is NOT: it is a GPU texture owned by the renderer
 * that produced it, and each stage on this page has its own WebGLRenderer and
 * so its own GL context.  Handing one stage's cube to another samples an
 * unbound texture: no image-based light at all, leaving only the directional
 * key, which is why the atlas rendered as a black spine with a lit top edge.
 */
function loadEquirect() {
  if (!envPromise) {
    envPromise = new Promise((resolve) => {
      new EXRLoader().load(
        assetURL('assets/forest.exr'),
        (texture) => resolve(texture),
        undefined,
        () => resolve(null), // no HDRI: the lights below still give a readable image
      );
    });
  }
  return envPromise;
}

const envByRenderer = new WeakMap();

export async function loadEnvironment(renderer) {
  if (envByRenderer.has(renderer)) return envByRenderer.get(renderer);
  const texture = await loadEquirect();
  if (!texture) return null;
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const env = pmrem.fromEquirectangular(texture).texture;
  pmrem.dispose();
  envByRenderer.set(renderer, env);
  return env;
}

export function createScene(env) {
  const scene = new THREE.Scene();
  if (env) {
    scene.environment = env;
    scene.environmentIntensity = WORLD_STRENGTH;
  }
  // SUN_ENERGY 2.0, small angle: a crisp key from above-front.
  const key = new THREE.DirectionalLight(0xffffff, env ? 1.4 : 2.6);
  key.position.set(0.35, 0.9, 0.6);
  scene.add(key);
  if (!env) {
    scene.add(new THREE.HemisphereLight(0xffffff, 0x3a3a46, 1.1));
  }
  return scene;
}

/* --------------------------------------------------------------- camera -- */

/** Orthographic, like Cam_Src: it also makes the outline a constant width. */
export function createCamera(aspect, radius) {
  const h = radius * 1.25;
  const cam = new THREE.OrthographicCamera(-h * aspect, h * aspect, h, -h, 0.01, radius * 40);
  const a = THREE.MathUtils.degToRad(CAM_TILT_DEG);
  cam.position.set(0, Math.sin(a) * radius * 6, Math.cos(a) * radius * 6);
  cam.lookAt(0, 0, 0);
  return cam;
}

export function frameHeight(camera) {
  return (camera.top - camera.bottom) / camera.zoom;
}

/**
 * Fit an orthographic camera around a half-extent, honouring BOTH axes.
 *
 * Sizing from the vertical alone is fine for a subject that is roughly square,
 * but the atlas laid on its side is 576 mm long and 115 mm deep: driven by its
 * height it would run off both edges. Whichever axis is tighter wins.
 */
export function fitOrtho(camera, container, halfW, halfH, margin = 1.06) {
  const w = container.clientWidth || 1;
  const h = container.clientHeight || 1;
  const aspect = w / h;
  const half = Math.max(halfH * margin, (halfW * margin) / aspect);
  camera.top = half;
  camera.bottom = -half;
  camera.left = -half * aspect;
  camera.right = half * aspect;
  camera.updateProjectionMatrix();
  return half;
}

export function createControls(camera, dom) {
  const controls = new OrbitControls(camera, dom);
  controls.enableDamping = true;
  controls.dampingFactor = 0.09;
  controls.enablePan = false;
  controls.zoomSpeed = 0.7;
  controls.rotateSpeed = 0.8;

  // Touch is set per stage, by createStage().
  return controls;
}

/* Touch policy 'arm': the stage is inert until tapped, then one finger rotates
 * it until a tap lands elsewhere. OrbitControls' one-finger rotate would
 * otherwise trap a reader trying to scroll past the figure.
 *
 * Armed on `click`, not `pointerdown`: a click only follows a tap that did not
 * become a drag, so sweeping across the figure leaves it alone.
 *
 * touch-action is written on the element because OrbitControls sets it inline
 * in its constructor, where no stylesheet rule can outrank it. */
export function armTouch(container, controls) {
  const canvas = controls.domElement;
  let armed = null;

  const set = (on) => {
    if (on === armed) return;
    armed = on;
    container.dataset.touch = on ? 'armed' : 'idle';
    controls.touches = on
      ? { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_ROTATE }
      : { ONE: null, TWO: THREE.TOUCH.ROTATE };
    canvas.style.touchAction = on ? 'none' : 'pan-y';
  };
  set(false);

  container.addEventListener('click', () => set(true));
  // Capture, so it still fires when the tap lands on a control that stops the
  // event -- Play, a filmstrip frame, the spine.
  document.addEventListener('pointerdown', (e) => {
    if (!container.contains(e.target)) set(false);
  }, true);

  return { release: () => set(false) };
}

/* Touch policy 'direct': one finger turns the model from the first touch, two
 * zoom, and the page scrolls only from outside the figure. */
function directTouch(container, controls) {
  controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_ROTATE };
  controls.domElement.style.touchAction = 'none';
  container.dataset.touch = 'direct';
}

/* Touch policy 'none': the element handles its own pointer events (the spine
 * picker), so the browser must not take a vertical drag as a page scroll. */
function ownTouch(controls) {
  controls.domElement.style.touchAction = 'none';
}

/* ------------------------------------------------------------ materials -- */

/* The kernel halo of video 2, as a shader: k = exp(-|q - q_w| / r), pushed
 * through a colour ramp into both base colour and emission. The witness point
 * q_w is wherever the pointer is, and the distance is measured on the CURRENT
 * deformed geometry, as in the Blender script.
 *
 * Euclidean distance, not geodesic: that is what K is in the method. So the
 * halo reaches round the bone, to points near in space but not along the
 * surface. It surprises at first sight and it is correct.
 *
 * The ramp is mat_halo()'s, in linear light. It is cool so as to stand apart
 * from the red bone, and stop 0 is the mesh's own red so the skirt fades into
 * the surface rather than ending on an edge. */
const HALO_RAMP = `
vec3 haloRamp(float t) {
  vec3 c0 = vec3(1.0, 0.0345, 0.0424);
  vec3 c1 = vec3(0.26225, 0.04231, 0.10224);
  vec3 c2 = vec3(0.04971, 0.11444, 0.39157);
  vec3 c3 = vec3(0.21223, 0.76815, 0.7454);
  if (t < 0.30) return mix(c0, c1, t / 0.30);
  if (t < 0.62) return mix(c1, c2, (t - 0.30) / 0.32);
  return mix(c2, c3, min((t - 0.62) / 0.38, 1.0));
}
`;

/* The matcap lookup. `normal` is view space, and with an orthographic camera
 * its x and y are exactly where that normal sits on the baked sphere. The
 * bake keeps diffuse and specular apart (white base, then black base), so the
 * base colour tints only the diffuse part, as it does in the Principled BSDF. */
export const MATCAP_LOOKUP = `
uniform sampler2D uMatcapWhite;
uniform sampler2D uMatcapBlack;
uniform vec3 emissive;
vec3 matcapShade(vec3 base, vec3 n) {
  vec2 muv = n.xy * 0.49 + 0.5;
  vec3 white = texture2D(uMatcapWhite, muv).rgb;
  vec3 black = texture2D(uMatcapBlack, muv).rgb;
  return base * (white - black) + black;
}
`;

/** Matcap shading and the baked AO multiply. Needs an `aAo` float attribute. */
export function surfaceMaterial({ color, opacity = 1, kernel = false }) {
  const mat = new THREE.MeshMatcapMaterial({
    color,
    transparent: opacity < 1,
    opacity,
    side: THREE.FrontSide,
  });

  // The halo replaces the base colour BEFORE the AO multiply, because in
  // Blender the ramp is what patte_tail() receives -- the modelling darkens the
  // halo as it darkens the bone, and a halo that ignored AO would float.
  const haloColour = kernel ? `
  {
    float kd = distance(vKernelPos, uKernelCentre) / max(uKernelRadius, 1e-4);
    float k = pow(exp(-kd), 0.75);
    vKernelShaped = k * uKernelMix;
    diffuseColor.rgb = mix(diffuseColor.rgb, haloRamp(vKernelShaped), uKernelMix);
  }` : '';

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uMatcapWhite = mat.userData.uMatcapWhite;
    shader.uniforms.uMatcapBlack = mat.userData.uMatcapBlack;
    // Under three's own name: seeing `material.emissive`, the renderer
    // refreshes this uniform itself, from emissive * emissiveIntensity.
    shader.uniforms.emissive = { value: new THREE.Color() };
    if (kernel) {
      shader.uniforms.uKernelCentre = mat.userData.uKernelCentre;
      shader.uniforms.uKernelRadius = mat.userData.uKernelRadius;
      shader.uniforms.uKernelMix = mat.userData.uKernelMix;
    }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
attribute float aAo;
varying float vAo;
varying vec3 vKernelPos;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
  vAo = aAo;
  vKernelPos = transformed;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying float vAo;
varying vec3 vKernelPos;${kernel ? `
uniform vec3 uKernelCentre;
uniform float uKernelRadius;
uniform float uKernelMix;
float vKernelShaped;
${HALO_RAMP}` : ''}`)
      .replace('#include <normal_pars_fragment>', `#include <normal_pars_fragment>
${MATCAP_LOOKUP}`)
      // A matcap has no emissive stage: `emissive` (the atlas hover) and the
      // halo's glow, mat_halo()'s emission of strength 1.1 * k, are added here.
      .replace(
        'vec3 outgoingLight = diffuseColor.rgb * matcapColor.rgb;',
        `vec3 outgoingLight = matcapShade(diffuseColor.rgb, normal) + emissive;${kernel ? `
  outgoingLight += haloRamp(vKernelShaped) * (vKernelShaped * 1.1);` : ''}`,
      )
      // Blender MixRGB MULTIPLY at factor f: A*(1-f) + A*B*f = A*(1-f+f*B).
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>${haloColour}
  diffuseColor.rgb *= (1.0 - ${AO_MIX.toFixed(3)} + ${AO_MIX.toFixed(3)} * vAo);`,
      );
  };
  // Distinct key, or three reuses another material's compiled program -- and
  // the two variants here differ, so the key has to say which one this is.
  mat.customProgramCacheKey = () =>
    `miccai-ao-matcap${kernel ? '-kernel' : ''}`;

  // Not matcap properties: they feed the `emissive` uniform above.
  mat.emissive = new THREE.Color(0x000000);
  mat.emissiveIntensity = 1;

  // Filled in by syncMatcap() once the stage's lights exist.
  mat.userData.uMatcapWhite = { value: null };
  mat.userData.uMatcapBlack = { value: null };

  if (kernel) {
    // Held on the material so the caller can write to them before the program
    // exists; onBeforeCompile hands the same objects to the shader.
    mat.userData.uKernelCentre = { value: new THREE.Vector3() };
    mat.userData.uKernelRadius = { value: 10.0 };
    mat.userData.uKernelMix = { value: 0.0 };
  }
  return mat;
}

/* ---------------------------------------------------------------- matcap -- */

const MATCAP_PX = 256;

/**
 * Bake the scene's own lighting into a matcap.
 *
 * A unit sphere in the Principled material is rendered under the scene's
 * lights and HDRI, from the camera's orientation, by an orthographic camera
 * that it exactly fills: each pixel is then the colour a surface with that
 * view-space normal had in the original render. Twice -- white base, then
 * black base -- so diffuse and specular can be separated at lookup. Rendered
 * to a float target, before tone mapping; AgX is still applied on screen.
 */
function bakeMatcap(renderer, scene, camera) {
  const bake = new THREE.Scene();
  bake.environment = scene.environment;
  bake.environmentIntensity = scene.environmentIntensity;
  scene.traverse((o) => {
    if (!o.isLight) return;
    const l = o.clone();
    o.getWorldPosition(l.position);
    bake.add(l);
  });

  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: ROUGHNESS, metalness: 0 });
  const sphere = new THREE.Mesh(new THREE.SphereGeometry(1, 128, 64), mat);
  bake.add(sphere);

  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.updateMatrixWorld();
  camera.getWorldQuaternion(cam.quaternion);
  cam.position.set(0, 0, 5).applyQuaternion(cam.quaternion);
  cam.updateMatrixWorld();

  const target = () => new THREE.WebGLRenderTarget(MATCAP_PX, MATCAP_PX, {
    type: THREE.HalfFloatType, samples: 4,
  });
  const white = target(), black = target();
  const prev = renderer.getRenderTarget();
  renderer.setRenderTarget(white);
  renderer.clear();
  renderer.render(bake, cam);
  mat.color.setRGB(0, 0, 0);
  renderer.setRenderTarget(black);
  renderer.clear();
  renderer.render(bake, cam);
  renderer.setRenderTarget(prev);

  sphere.geometry.dispose();
  mat.dispose();
  return { white: white.texture, black: black.texture };
}

/**
 * Hand the scene's matcap to every surface in it, baking it on first use.
 * Waits for the lights: until loadEnvironment() resolves there are none, and
 * a bake then would be black.
 */
export function syncMatcap(renderer, scene, camera) {
  let matcap = scene.userData.matcap;
  if (!matcap) {
    let lit = false;
    scene.traverse((o) => { if (o.isLight) lit = true; });
    if (!lit) return;
    matcap = scene.userData.matcap = bakeMatcap(renderer, scene, camera);
  }
  scene.traverse((o) => {
    const u = o.material && o.material.userData;
    if (u && u.uMatcapWhite && u.uMatcapWhite.value !== matcap.white) {
      u.uMatcapWhite.value = matcap.white;
      u.uMatcapBlack.value = matcap.black;
    }
  });
}

/** mat_contour(): backfaces of a shell pushed out along the normal. */
export function outlineMaterial(thickness) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uThickness: { value: thickness },
      uColor: { value: new THREE.Color().setHex(isNight() ? CONTOUR_NIGHT : CONTOUR_DAY, THREE.SRGBColorSpace) },
    },
    vertexShader: `
      uniform float uThickness;
      void main() {
        vec3 p = position + normalize(normal) * uThickness;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 uColor;
      // No *_pars_fragment includes here: three already prepends them to every
      // ShaderMaterial, and repeating them is a redefinition error.
      void main() {
        gl_FragColor = vec4(uColor, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    side: THREE.BackSide,
  });
}

/**
 * Screen-constant width, but never wider than the geometry can carry.
 *
 * TRAIT_FRACTION of the frame height is Blender's rule, and it holds only while
 * the subject fills the frame. With all 576 mm of spine in view it makes a
 * 2.1 mm shell around 4 mm transverse processes, and the outline becomes a
 * black fill: hence the clamp to a fraction of the mesh's own radius.
 */
export const OUTLINE_FRACTION = 0.012;

export function updateOutlineThickness(outline, camera, radius) {
  const screen = TRAIT_FRACTION * frameHeight(camera);
  const th = Math.min(screen, OUTLINE_FRACTION * radius);
  if (Math.abs(outline.material.uniforms.uThickness.value - th) < 1e-7) return false;
  outline.material.uniforms.uThickness.value = th;
  return true;
}

export function refreshOutlineColor(mat) {
  mat.uniforms.uColor.value.setHex(isNight() ? CONTOUR_NIGHT : CONTOUR_DAY, THREE.SRGBColorSpace);
}

/* ------------------------------------------------------------- geometry -- */

/** Area-weighted smooth normals, in place. Called on every morph frame. */
export function computeNormals(positions, index, normals) {
  normals.fill(0);
  for (let f = 0, n = index.length; f < n; f += 3) {
    const a = index[f] * 3, b = index[f + 1] * 3, c = index[f + 2] * 3;
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
    const e1x = positions[b] - ax, e1y = positions[b + 1] - ay, e1z = positions[b + 2] - az;
    const e2x = positions[c] - ax, e2y = positions[c + 1] - ay, e2z = positions[c + 2] - az;
    // Unnormalised cross product: its length is twice the area, which is the
    // weight we want anyway.
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    normals[a] += nx; normals[a + 1] += ny; normals[a + 2] += nz;
    normals[b] += nx; normals[b + 1] += ny; normals[b + 2] += nz;
    normals[c] += nx; normals[c + 1] += ny; normals[c + 2] += nz;
  }
  for (let i = 0, n = normals.length; i < n; i += 3) {
    const x = normals[i], y = normals[i + 1], z = normals[i + 2];
    const len = Math.hypot(x, y, z);
    if (len > 0) {
      const k = 1 / len;
      normals[i] = x * k; normals[i + 1] = y * k; normals[i + 2] = z * k;
    }
  }
  return normals;
}

const _corner = new THREE.Vector3();

/**
 * Where a mesh lands on screen, in container pixels. Read off the projected
 * bounding box, so a label anchored to it stays put at any camera orientation.
 */
export function projectedBounds(geometry, camera, container) {
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const bb = geometry.boundingBox;
  const w = container.clientWidth;
  const h = container.clientHeight;
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;

  for (let i = 0; i < 8; i++) {
    _corner.set(
      i & 1 ? bb.max.x : bb.min.x,
      i & 2 ? bb.max.y : bb.min.y,
      i & 4 ? bb.max.z : bb.min.z,
    ).project(camera);
    const x = (_corner.x * 0.5 + 0.5) * w;
    const y = (-_corner.y * 0.5 + 0.5) * h;
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  }
  return { left, right, top, bottom, cx: (left + right) / 2, cy: (top + bottom) / 2 };
}

/* ---------------------------------------------------------------- stage -- */

/**
 * A viewer bound to one `.stage` element: sized to it, rendered only while it
 * is on screen, and torn down cleanly.  `onFrame(dt)` may return true to ask
 * for another frame when nothing else changed.  `touch` picks what a finger
 * does on a phone: 'arm', 'direct' or 'none', see above.
 */
export function createStage(container, { onFrame, onResize, radius = 1, touch: touchMode = 'arm' } = {}) {
  let renderer;
  try {
    renderer = createRenderer(container);
  } catch {
    container.dataset.failed = 'true';
    container.dataset.failedMessage = 'This figure needs WebGL, which this browser blocked.';
    return null;
  }

  const scene = new THREE.Scene();
  const camera = createCamera(1, radius);
  const controls = createControls(camera, renderer.domElement);
  // Phones only: with a mouse every stage keeps OrbitControls' own defaults.
  const phone = matchMedia('(max-width: 820px)').matches;
  let armed = null;
  if (phone) {
    if (touchMode === 'direct') directTouch(container, controls);
    else if (touchMode === 'none') ownTouch(controls);
    else armed = armTouch(container, controls);
  }

  const stage = {
    renderer, scene, camera, controls,
    dirty: true,
    visible: false,
    invalidate() { stage.dirty = true; },
    dispose() {
      observer.disconnect();
      resize.disconnect();
      controls.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };

  const resize = new ResizeObserver(() => {
    const w = container.clientWidth, h = container.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    if (onResize) {
      onResize(w, h);
    } else {
      const aspect = w / h;
      const half = (camera.top - camera.bottom) / 2;
      camera.left = -half * aspect;
      camera.right = half * aspect;
      camera.updateProjectionMatrix();
    }
    stage.dirty = true;
  });
  resize.observe(container);

  // A stage scrolled away costs nothing, and is disarmed for the next visit.
  const observer = new IntersectionObserver(
    ([e]) => {
      stage.visible = e.isIntersecting;
      stage.dirty = true;
      if (!e.isIntersecting) armed?.release();
    },
    { rootMargin: '120px' },
  );
  observer.observe(container);

  const clock = new THREE.Clock();
  renderer.setAnimationLoop(() => {
    if (!stage.visible) return;
    const dt = clock.getDelta();
    const moved = controls.update();
    const wants = onFrame ? onFrame(dt) : false;
    if (stage.dirty || moved || wants) {
      syncMatcap(renderer, stage.scene, stage.camera);
      renderer.render(stage.scene, stage.camera);
      stage.dirty = false;
    }
  });

  return stage;
}

export { THREE };
