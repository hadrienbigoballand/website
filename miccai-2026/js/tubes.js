/* Vessels as shaded tubes.
 *
 * Every segment of a tree is a capsule, and a capsule is drawn as ONE
 * camera-facing quad whose fragments solve for the surface they see: round at
 * any zoom, and two triangles instead of the two dozen a modelled tube needs,
 * which is what lets 78 000 of them turn on a phone. The fragment writes its
 * true depth, so tubes hide and cross each other as solids do.
 *
 * Orthographic cameras only: the solve assumes rays along the view's z.
 *
 * The shading is the vertebra's own: the same matcap baked from the same HDRI
 * and key (viewer-core.js), then the same tone mapping.
 */

// A namespace, not names: see the note on binio.js in paper.js. A copy of
// viewer-core.js cached before a deploy must not take the page down.
import * as core from './viewer-core.js';

const { THREE } = core;

/* The lighting is baked as the vertebra screen sees it, +Y up and 20 degrees
 * above the axis. The lungs are looked at from the front of the patient, with
 * +Z up: baked from there, the key light would be behind them. */
const LIGHT_VIEW = new THREE.OrthographicCamera();
LIGHT_VIEW.position.set(
  0,
  Math.sin(THREE.MathUtils.degToRad(core.CAM_TILT_DEG)),
  Math.cos(THREE.MathUtils.degToRad(core.CAM_TILT_DEG)),
);
LIGHT_VIEW.lookAt(0, 0, 0);

/** Hand `scene`'s lighting to its tubes. Does nothing until it has lights. */
export function lightTubes(renderer, scene) {
  core.syncMatcap(renderer, scene, LIGHT_VIEW);
}

/** Longest real segment, in mm. Neighbouring samples are at most 0.87 mm apart
 *  (half a voxel diagonal); the hundred or so longer ones, up to 39 mm, are
 *  bridges that tie separate pieces of the tree together, not vessels. */
const MAX_SEGMENT_MM = 1.1;

/**
 * The end points of every segment, ready for tubeMesh(). `from` is the tree
 * its index describes; `to`, optional, the same points somewhere else.
 */
export function tubeSegments(index, from, to = from) {
  const n = from.length / 3;
  const pairs = [];
  const used = new Uint8Array(n);
  for (let i = 0; i < index.length; i += 2) {
    const a = index[i], b = index[i + 1];
    const d = Math.hypot(
      from[a * 3] - from[b * 3],
      from[a * 3 + 1] - from[b * 3 + 1],
      from[a * 3 + 2] - from[b * 3 + 2],
    );
    if (d > MAX_SEGMENT_MM) continue;
    pairs.push(a, b);
    used[a] = used[b] = 1;
  }
  // A point left without a segment is still data: a bead.
  for (let i = 0; i < n; i++) if (!used[i]) pairs.push(i, i);

  const count = pairs.length / 2;
  const gather = (points, end) => {
    const out = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const p = pairs[i * 2 + end] * 3;
      out[i * 3] = points[p];
      out[i * 3 + 1] = points[p + 1];
      out[i * 3 + 2] = points[p + 2];
    }
    return out;
  };
  const a0 = gather(from, 0), b0 = gather(from, 1);
  return to === from
    ? { count, a0, b0, a1: a0, b1: b0 }
    : { count, a0, b0, a1: gather(to, 0), b1: gather(to, 1) };
}

const VERTEX = `
uniform float uT;
uniform float uRadius;
uniform float uMinPx;
uniform float uPx;          // size of a pixel, in mm
attribute vec3 aA0, aB0, aA1, aB1;
varying vec2 vP;            // this fragment, relative to end A, in view space
flat varying vec3 vBA;      // end B, likewise
flat varying float vR;
flat varying vec3 vDepth;   // A's view z, then the projection's z terms
void main() {
  vec3 a = (modelViewMatrix * vec4(mix(aA0, aA1, uT), 1.0)).xyz;
  vec3 b = (modelViewMatrix * vec4(mix(aB0, aB1, uT), 1.0)).xyz;
  float r = max(uRadius, uMinPx * uPx);
  vec2 d = b.xy - a.xy;
  float len = length(d);
  vec2 dir = len > 1e-5 ? d / len : vec2(1.0, 0.0);
  vec2 side = vec2(-dir.y, dir.x);
  float pad = r + uPx;
  vec2 p = (position.x < 0.0 ? a.xy : b.xy)
         + dir * position.x * pad + side * position.y * pad;
  vP = p - a.xy;
  vBA = b - a;
  vR = r;
  vDepth = vec3(a.z, projectionMatrix[2][2], projectionMatrix[3][2]);
  gl_Position = projectionMatrix * vec4(p, a.z, 1.0);
}`;

const FRAGMENT = `
uniform vec3 uColor;
uniform float uPx;
varying vec2 vP;
flat varying vec3 vBA;
flat varying float vR;
flat varying vec3 vDepth;
${core.MATCAP_LOOKUP}
void main() {
  // The outline of a capsule seen along z is a 2D capsule.
  vec2 p = vP;
  float h = clamp(dot(p, vBA.xy) / max(dot(vBA.xy, vBA.xy), 1e-9), 0.0, 1.0);
  vec2 off = p - vBA.xy * h;
  float d = length(off);
  float cover = clamp((vR - d) / uPx + 0.5, 0.0, 1.0);
  if (cover <= 0.0) discard;
  // The antialiased rim lies just outside the surface: shade it as the edge.
  if (d > vR * 0.999) p = vBA.xy * h + off * (vR * 0.999 / d);

  // The nearest of the two end spheres and the cylinder between them.
  float r2 = vR * vR;
  float z = -1e9;
  vec3 n = vec3(0.0, 0.0, 1.0);
  float s = r2 - dot(p, p);
  if (s > 0.0) { z = sqrt(s); n = vec3(p, z) / vR; }
  vec2 q = p - vBA.xy;
  s = r2 - dot(q, q);
  if (s > 0.0 && vBA.z + sqrt(s) > z) {
    z = vBA.z + sqrt(s);
    n = vec3(q, sqrt(s)) / vR;
  }
  if (dot(vBA.xy, vBA.xy) > 1e-8) {
    float len = length(vBA);
    vec3 u = vBA / len;
    float k = dot(p, u.xy);
    float a = 1.0 - u.z * u.z;
    float disc = k * k * u.z * u.z - a * (dot(p, p) - k * k - r2);
    if (disc > 0.0) {
      float zc = (k * u.z + sqrt(disc)) / a;
      float t = k + zc * u.z;
      if (t > 0.0 && t < len && zc > z) {
        z = zc;
        n = (vec3(p, zc) - u * t) / vR;
      }
    }
  }
  if (z < -1e8) z = vBA.z * h;
  gl_FragDepth = clamp((vDepth.y * (vDepth.x + z) + vDepth.z) * 0.5 + 0.5, 0.0, 1.0);

  gl_FragColor = vec4(matcapShade(uColor, n), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  // Antialiased twice, by blending and by alpha-to-coverage, each of which
  // applies the alpha once: hence the root. Coverage alone lets whatever is
  // drawn later show through the rim; blending alone rims it with the page.
  gl_FragColor.a = sqrt(cover);
}`;

const CORNERS = new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]);

/**
 * A tree of tubes. `radius` is in mm, so they grow with the zoom; `minPx` is a
 * floor in pixels, below which a tube would break up into dots.
 * Move it along with `mesh.material.uniforms.uT`, 0 to 1.
 */
export function tubeMesh(segments, { color, radius, minPx = 0.6 }) {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.instanceCount = segments.count;
  geometry.setAttribute('position', new THREE.BufferAttribute(CORNERS, 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  for (const [name, key] of [['aA0', 'a0'], ['aB0', 'b0'], ['aA1', 'a1'], ['aB1', 'b1']]) {
    geometry.setAttribute(name, new THREE.InstancedBufferAttribute(segments[key], 3));
  }

  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    transparent: true,
    depthWrite: true,
    alphaToCoverage: true,
    side: THREE.DoubleSide,
    uniforms: {
      uT: { value: 0 },
      uColor: { value: color },
      uRadius: { value: radius },
      uMinPx: { value: minPx },
      uPx: { value: 1 },
      uMatcapWhite: { value: null },
      uMatcapBlack: { value: null },
      emissive: { value: new THREE.Color(0x000000) },
    },
  });
  // Where syncMatcap() looks for them.
  material.userData.uMatcapWhite = material.uniforms.uMatcapWhite;
  material.userData.uMatcapBlack = material.uniforms.uMatcapBlack;

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  const size = new THREE.Vector2();
  mesh.onBeforeRender = (renderer, scene, camera) => {
    material.uniforms.uPx.value = core.frameHeight(camera) / renderer.getDrawingBufferSize(size).y;
  };
  return mesh;
}
