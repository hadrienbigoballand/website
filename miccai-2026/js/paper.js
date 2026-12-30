/* Page controller: chrome, contents, the results table, and the WebGL stages. */

import { loadManifest, loadBlob } from './binio.js';
// isLoaded through a namespace, not by name: only paper.js carries a ?v= cache
// buster, so for a few minutes after a deploy a browser can pair this file with
// the binio.js it cached earlier. A named import the old copy lacks is a
// SyntaxError that takes the whole page down; a missing property is only "not
// ready yet". The same goes for any new export of the other modules.
import * as binio from './binio.js';
import { createVertebraViewer } from './vertebra.js';
import { createSpineSelector } from './spine.js';
import { createAtlasViewer } from './atlas.js';
import { createLungsViewer } from './lungs.js';
import { createFilmstrip } from './filmstrip.js';

/* --------------------------------------------------------------- theme -- */

function applyTheme(theme) {
  document.body.classList.toggle('night', theme === 'night');
  document.body.classList.toggle('day', theme !== 'night');
  document.documentElement.classList.remove('pre-day', 'pre-night');
  localStorage.setItem('theme', theme);
  window.dispatchEvent(new CustomEvent('themechange'));
}

/* No toggle of its own: the page follows the theme chosen on the main site,
   under the same key. Read at load, and again whenever another tab changes it
   -- the 'storage' event fires only in the OTHER tabs, so this cannot loop. */
applyTheme(localStorage.getItem('theme') || 'day');
window.addEventListener('storage', (e) => {
  if (e.key === 'theme') applyTheme(e.newValue || 'day');
});

/* ------------------------------------------------------------ contents -- */

// The contents screen holds the list; it is not an entry in it.
const screens = [...document.querySelectorAll('.screen:not(.contents-screen)')];
const rail = document.getElementById('rail');
// A plain dot above the line: back to the first screen, which has no entry of
// its own in the list.
const topDot = document.createElement('button');
topDot.className = 'top';
topDot.innerHTML = `<span class="n"></span><span class="t">${screens[0].dataset.title || 'Top'}</span>`;
topDot.setAttribute('aria-label', 'Back to the first screen');
topDot.addEventListener('click', () => screens[0].scrollIntoView({ behavior: 'smooth' }));
rail.appendChild(topDot);

// On a wide window the empty .n is one segment of a thin vertical line, filled
// down to the screen you are on; hovering the rail spells the titles out beside
// it. On a phone the list is just the titles.
const dots = screens.slice(1).map((section) => {
  const title = section.dataset.title || section.id;
  const dot = document.createElement('button');
  dot.innerHTML = `<span class="n"></span><span class="t">${title}</span>`;
  dot.setAttribute('aria-label', title);
  dot.addEventListener('click', () => section.scrollIntoView({ behavior: 'smooth' }));
  rail.appendChild(dot);
  return dot;
});

// Dot j is screen j + 1: the hero is the plain dot above, not one of these.
const spy = new IntersectionObserver((entries) => {
  entries.forEach((e) => {
    if (!e.isIntersecting) return;
    const i = screens.indexOf(e.target);
    dots.forEach((d, j) => {
      d.setAttribute('aria-current', String(j === i - 1));
      d.toggleAttribute('data-past', j <= i - 1);
    });
    topDot.setAttribute('aria-current', String(i === 0));
    // On the hero the rail is the contents list, spelled out beside the title.
    rail.dataset.expanded = String(i === 0);
  });
}, { threshold: 0.5 });
screens.forEach((s) => spy.observe(s));

/* ---------------------------------------------------------------- hero -- */

const LOGOS = [
  ['miccai', 'MICCAI 2026'],
  ['inria', 'Inria'],
  ['inserm', 'Inserm'],
  ['myfit', 'MyFit Solutions'],
  ['prairie', 'PRAIRIE Paris School of AI'],
  ['upc', 'Université Paris Cité'],
  ['aphp', 'Assistance Publique – Hôpitaux de Paris'],
];

document.getElementById('logos').innerHTML = LOGOS
  .map(([file, alt]) => `<img src="assets/logos/${file}.png" alt="${alt}" loading="lazy">`)
  .join('');

/* The zoom of the loop over its duration, as [seconds, zoom] keys, scaled from
   the bottom of the frame (--hero-zoom in the sheet). The first and last key
   must be equal for the loop to stay seamless.
   Flat at 1: the zoom the flyover needs now lives in the camera, in
   build_hero_atlas_birth.py, where the pixels are rendered instead of
   magnified. The machinery is kept for the next change to the shot. */
const HERO_ZOOM_KEYS = [
  [0.0, 1.00],
  [15.0, 1.00],
];

function heroZoomAt(t) {
  for (let i = 0; i < HERO_ZOOM_KEYS.length - 1; i += 1) {
    const [t0, z0] = HERO_ZOOM_KEYS[i];
    const [t1, z1] = HERO_ZOOM_KEYS[i + 1];
    if (t >= t0 && t <= t1) {
      const u = t1 === t0 ? 0 : (t - t0) / (t1 - t0);
      return z0 + (z1 - z0) * u * u * (3 - 2 * u); // smoothstep
    }
  }
  return HERO_ZOOM_KEYS[HERO_ZOOM_KEYS.length - 1][1];
}

/* Where the loop starts, vertically: just under the title block. Measured,
   because that block is a height in pixels -- a few lines of a clamped font --
   and not a fraction of the window. */
(function placeHeroTop() {
  const stage = document.getElementById('hero-stage');
  const main = document.querySelector('#hero .hero-main');
  const hero = document.getElementById('hero');
  if (!stage || !main || !hero) return;

  const apply = () => {
    const gap = main.getBoundingClientRect().bottom - hero.getBoundingClientRect().top;
    stage.style.setProperty('--hero-top', `${Math.round(gap + 12)}px`);
  };
  apply();
  new ResizeObserver(apply).observe(main);
  window.addEventListener('resize', apply);
}());

(function driveHeroZoom() {
  const stage = document.getElementById('hero-stage');
  const video = stage?.querySelector('video');
  if (!stage || !video) return;

  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  // The mobile fallback puts the loop back in the flow at zoom 1, uncropped.
  const layered = window.matchMedia('(min-width: 821px) and (min-height: 561px)');

  let last = -1;
  (function frame() {
    requestAnimationFrame(frame);
    if (!layered.matches) return;
    const z = heroZoomAt(video.currentTime);
    if (Math.abs(z - last) < 0.002) return;
    last = z;
    stage.style.setProperty('--hero-zoom', z.toFixed(3));
  }());
}());

/* ------------------------------------------------------------- metrics -- */

/* Transcribed from Table 1 of the paper, bold exactly where the paper bolds. */
const METRICS = {
  head: [
    ['Method', ''],
    ['Chamfer', '(mm) &darr;'],
    ['HD95', '(mm) &darr;'],
    ['Log-Jacobian', 'Variance &darr;'],
    ['Training', 'Time &darr;'],
    ['Inference', 'Time &darr;'],
  ],
  rows: [
    ['VoxelMorph', ['2.39 ± 1.20'], ['7.68 ± 4.58'], ['0.12 ± 0.10', true], ['46 min'], ['15.2 ms', true]],
    ['Deformetrica', ['0.24 ± 0.12'], ['0.74 ± 1.61'], ['0.38 ± 0.47'], ['0 s', true], ['43.5 s']],
    ['Ours', ['0.22 ± 0.08', true], ['0.64 ± 0.40', true], ['0.16 ± 0.14'], ['0 s', true], ['1.05 s']],
  ],
};

function buildMetrics() {
  const table = document.getElementById('metrics-table');

  const thead = document.createElement('thead');
  [0, 1].forEach((line) => {
    const tr = document.createElement('tr');
    tr.innerHTML = METRICS.head.map(([a, b]) => `<th>${line === 0 ? a : b}</th>`).join('');
    thead.appendChild(tr);
  });
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  METRICS.rows.forEach(([method, ...cells]) => {
    const tr = document.createElement('tr');
    if (method === 'Ours') tr.className = 'ours';
    tr.innerHTML = `<td>${method}</td>`
      + cells.map(([text, best]) => `<td${best ? ' class="best"' : ''}>${text}</td>`).join('');
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
}

/* ---------------------------------------------------------------- cite -- */

const BIBTEX = `@inproceedings{bigoballand2026optimal,
  title     = {Optimal Steps for Fast Diffeomorphic Shape Registration},
  author    = {Bigo-Balland, Hadrien and Boeken, Tom and Feydy, Jean},
  booktitle = {Medical Image Computing and Computer Assisted
               Intervention -- MICCAI 2026},
  year      = {2026},
}`;

function buildCite() {
  document.getElementById('bibtex').textContent = BIBTEX;
  const btn = document.getElementById('copy-bibtex');
  btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(BIBTEX);
      btn.textContent = 'Copied';
    } catch {
      btn.textContent = 'Select it manually';
    }
    setTimeout(() => { btn.textContent = 'Copy BibTeX'; }, 1800);
  });

  fetch('data/refs.json').then((r) => r.json()).then(({ refs }) => {
    document.getElementById('refs').innerHTML = refs.map((r) =>
      `<li><span>${r.url ? `<a href="${r.url}" target="_blank" rel="noopener">${r.text}</a>` : r.text}</span></li>`,
    ).join('');
  }).catch(() => { });
}

/* -------------------------------------------------------------- timeline -- */

/* Play and the strip of thumbnails, for any viewer with a position in
 * [0, nSteps]: the vertebra and the lungs. `painter` draws the thumbnails;
 * without one the strip draws the vertebra (filmstrip.js). `valueNow` maps a
 * position to the slider's aria value. */
function buildTimeline({ stripEl, playBtn, viewer, titles, painter, valueNow = Math.round }) {
  const nSteps = titles.length;

  // On a phone the strip is a scroller, and its scroll position IS the step:
  // see wireScrollScrub() below. With a mouse it is scrubbed by pointer.
  // Asked live, never cached: a phone turned to landscape changes mode.
  const phoneMQ = matchMedia('(max-width: 820px)');
  let scrub = null;
  const scrolling = () => !!scrub && phoneMQ.matches;

  const strip = createFilmstrip({
    container: stripEl,
    titles,
    viewer,
    createPainter: painter,
    onSeek: (step) => (scrolling() ? scrub.scrollToStep(step) : viewer.goTo(step)),
  });
  if (strip) scrub = wireScrollScrub(stripEl, nSteps, viewer, phoneMQ);

  /* ----------------------------------------------------------- scrubbing -- */

  let scrubbing = false;
  stripEl.addEventListener('pointerdown', (e) => {
    if (!strip || scrolling()) return;
    scrubbing = true;
    stripEl.setPointerCapture(e.pointerId);
    viewer.goTo(strip.stepAt(e.clientX));
  });
  stripEl.addEventListener('pointermove', (e) => {
    if (scrubbing && strip) viewer.goTo(strip.stepAt(e.clientX));
  });
  const endScrub = (e) => {
    if (!scrubbing) return;
    scrubbing = false;
    try { stripEl.releasePointerCapture(e.pointerId); } catch { /* already gone */ }
  };
  stripEl.addEventListener('pointerup', endScrub);
  stripEl.addEventListener('pointercancel', endScrub);

  stripEl.addEventListener('keydown', (e) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    // Through the scroller where it is the source of truth, or the next
    // scroll event would put the vertebra straight back where the strip is.
    if (scrolling()) scrub.scrollToStep(scrub.current() + d);
    else viewer.goTo(Math.round(viewer.position) + d);
  });

  playBtn.addEventListener('click', () => viewer.togglePlay());

  /* -------------------------------------------------------------- render -- */

  function render(pos) {
    strip?.render(pos);
    stripEl.setAttribute('aria-valuenow', String(valueNow(pos)));
  }

  function setPlaying(on) {
    playBtn.textContent = on ? 'Pause' : 'Play';
    playBtn.setAttribute('aria-label', on ? 'Pause' : 'Play the registration');
  }

  /** What was just loaded starts at its rest pose, so the strip goes back. */
  function onLoaded() {
    strip?.redraw();
    if (scrolling()) scrub.scrollToStep(0, true);
  }

  return { render, setPlaying, strip, onLoaded };
}

/* The kernel halo. Off by default: it is an explanation, not the subject, and
   it repaints the bone in colours that would otherwise be read as anatomy.
   Returns what refreshes the radius beside it, called on every move. */
function wireKernelToggle(viewer) {
  const btn = document.getElementById('kernel-toggle');
  const out = document.getElementById('kernel-radius');
  let on = false;
  const showRadius = () => {
    out.textContent = on ? `r = ${viewer.kernelRadius.toFixed(2)} mm` : '';
  };
  btn.addEventListener('click', () => {
    on = !on;
    viewer.setKernelVisible(on);
    btn.textContent = on
      ? 'Hide the kernel under the mouse pointer'
      : 'Show the kernel under the mouse pointer';
    btn.setAttribute('aria-pressed', String(on));
    showRadius();
  });
  return showRadius;
}

/* The spine toggle, on a phone: the selector takes a third of an already
 * narrow screen, and with it gone the vertebra has the whole width. Visible by
 * default -- it is how the other twenty-three are reached -- and not
 * remembered, so every visit starts with it there. The layout itself is in
 * the sheet (body[data-spine-hidden]); the viewer reframes on its own resize.
 *
 * The icon only shows while the steps screen is the one in view: it acts on
 * that viewer alone. "In view" is the screen spanning the middle of the
 * window, which the snap makes true of exactly one screen at a time.
 */
function wireSpineToggle(viewer) {
  const btn = document.getElementById('spine-btn');
  const spineEl = document.getElementById('spine-selector');
  const stageEl = document.getElementById('vertebra-stage');
  if (!btn || !spineEl || !stageEl) return;

  /* How much of the stage the spine covers. On a phone the stage runs under
     it; on a wide window they sit side by side and the answer is zero.
     Measured from the layout boxes (offset*, which ignore the transform), so
     it is right even while the spine is mid-slide. */
  const cover = () => {
    if ('spineHidden' in document.body.dataset) return 0;
    const over = stageEl.offsetLeft + stageEl.offsetWidth - spineEl.offsetLeft;
    if (over <= 0) return 0;
    return over + parseFloat(getComputedStyle(stageEl.parentElement).columnGap || 0);
  };
  const sync = (animate) => viewer.setRightInset?.(cover(), animate);

  btn.addEventListener('click', () => {
    const show = btn.getAttribute('aria-pressed') !== 'true';
    btn.setAttribute('aria-pressed', String(show));
    btn.setAttribute('aria-label', show ? 'Hide the spine' : 'Show the spine');
    if (show) delete document.body.dataset.spineHidden;
    else document.body.dataset.spineHidden = '';
    sync(true);
  });

  // Layout changes -- a rotation, the wide layout taking over -- are not a
  // gesture to animate: the inset just follows.
  new ResizeObserver(() => sync(false)).observe(stageEl);
  sync(false);

  new IntersectionObserver(([e]) => {
    if (e.isIntersecting) document.body.dataset.screenSteps = '';
    else delete document.body.dataset.screenSteps;
  }, { rootMargin: '-50% 0px -50% 0px' }).observe(document.getElementById('steps'));
}

/* The strip as a dial, on a phone.
 *
 * Swiping the strip sideways IS moving through the registration: whatever sits
 * under the centre of the strip is where the vertebra is, continuously, so the
 * bone morphs under the thumb instead of jumping when a frame is tapped. The
 * scroll is the browser's own, so it keeps its momentum, and it snaps to a
 * whole step when it comes to rest, so it always settles on a state the
 * algorithm actually produced.
 *
 * A leading slot stands for step 0, the source before any step: without it
 * the first frame would be the furthest left the strip could go, and the rest
 * pose -- the one a vertebra loads in -- could not be scrolled back to.
 *
 * Wired whatever the width, but only acts while the phone query matches, so it
 * follows the layout across a rotation. Returns scrollToStep(step, instant),
 * used by a tap on a frame (which centres that frame, the scroll then driving
 * the vertebra there), the arrow keys and a new load; and current(), the step
 * under the caret.
 */
function wireScrollScrub(stripEl, nSteps, viewer, phoneMQ) {
  // Always in the strip, shown by the phone block of the sheet only.
  const rest = document.createElement('span');
  rest.className = 'frame-rest';
  rest.setAttribute('aria-hidden', 'true');
  stripEl.prepend(rest);

  // Slot k is step k: slot 0 the rest pose, slot i + 1 the frame of step i + 1.
  const slots = () => [rest, ...stripEl.querySelectorAll('.frame')];
  // From the rendered boxes, not offsetLeft, which is rounded to whole pixels
  // while the snap lands on the fractional layout: the resting step came out at
  // 5.01, which the strip reads as "on the way to 6".
  //
  // Measured once and kept, in the strip's own scroll coordinates: reading
  // seventeen rects per scroll frame, with the lens writing styles in between,
  // forced a layout each and stuttered. The lens transforms what is inside a
  // slot, never the slot, so these stay valid until a resize.
  let centres = null;
  const measure = () => {
    const base = stripEl.getBoundingClientRect().left - stripEl.scrollLeft;
    centres = new Map(slots().map((el) => {
      const r = el.getBoundingClientRect();
      return [el, r.left + r.width / 2 - base];
    }));
  };
  new ResizeObserver(() => { centres = null; }).observe(stripEl);
  phoneMQ.addEventListener('change', () => { centres = null; });
  const centreOf = (el) => {
    if (!centres || !centres.has(el)) measure();
    return centres.get(el);
  };

  function stepAtScroll() {
    const c = slots().map(centreOf);
    const x = stripEl.scrollLeft + stripEl.clientWidth / 2;
    let s = c.length - 1;
    if (x <= c[0]) s = 0;
    else {
      for (let k = 0; k < c.length - 1; k++) {
        if (x <= c[k + 1]) { s = k + (x - c[k]) / (c[k + 1] - c[k] || 1); break; }
      }
    }
    // A resting strip is on a whole step; what is left is layout rounding.
    const whole = Math.round(s);
    return Math.min(nSteps, Math.abs(s - whole) < 0.04 ? whole : s);
  }

  // One tick each time a step crosses the caret, like a picker wheel.
  const haptic = createHaptic();
  let ticked = 0;
  const tickAt = (s) => {
    const whole = Math.round(s);
    if (whole !== ticked) { ticked = whole; haptic.tick(); }
  };

  // iOS plays its haptic only inside a user gesture, which a scroll callback is
  // not: there the tick is taken in the touchmove itself. The momentum after a
  // flick has no finger and so no tick.
  if (haptic.needsGesture) {
    stripEl.addEventListener('touchmove', () => {
      if (phoneMQ.matches) tickAt(stepAtScroll());
    }, { passive: true });
  }

  const lens = createStripLens(stripEl, slots, centreOf, phoneMQ);

  let frame = 0;
  stripEl.addEventListener('scroll', () => {
    lens.wake();
    if (!phoneMQ.matches || frame) return;
    // Once per frame is all the viewer can show, and a fling fires more.
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!phoneMQ.matches) return;
      const s = stepAtScroll();
      viewer.goTo(s);
      if (!haptic.needsGesture) tickAt(s);
    });
  }, { passive: true });

  function scrollToStep(step, instant = false) {
    const k = Math.max(0, Math.min(nSteps, Math.round(step)));
    const el = slots()[k];
    if (!el) return;
    // A jump the reader did not make (a new vertebra) should not buzz.
    if (instant) ticked = k;
    stripEl.scrollTo({
      left: centreOf(el) - stripEl.clientWidth / 2,
      behavior: instant ? 'auto' : 'smooth',
    });
  }

  rest.addEventListener('click', () => scrollToStep(0));

  // Turned back to portrait: the strip has just become a scroller again, still
  // at whatever offset it had, so bring it to the step the vertebra is on.
  phoneMQ.addEventListener('change', () => {
    if (!phoneMQ.matches) return;
    requestAnimationFrame(() => scrollToStep(Math.round(viewer.position), true));
  });

  return { scrollToStep, current: () => Math.round(stepAtScroll()) };
}

/* The strip's magnifier, the same as the spine's: while the strip is moving,
 * the frames around the caret swell with a gaussian falloff and the others
 * slide apart to make room, like the Dock. It closes again once the strip has
 * come to rest.
 *
 * Transforms only, so neither the layout, the scrolling nor the step read off
 * it ever changes. Scaling in place would make the swollen frames overlap, so
 * each one is also pushed outwards by the integral of the extra width between
 * it and the caret -- erf, in closed form.
 *
 * The transform goes on what is INSIDE each slot, through --lens, never on the
 * slot: Chrome snaps to a slot's transformed box, so moving the slot moved the
 * snap point, and the strip never came to rest. The frames grow upwards, into
 * a top padding the strip keeps for them. */
const LENS_PEAK = 0.6;         // 1.6x on the frame under the caret
const LENS_SIGMA = 1.15;       // in frames
const LENS_RATE = 9;           // per second, opening and closing
const LENS_HOLD_MS = 450;      // open this long after the last scroll event

function erf(x) {
  // Abramowitz-Stegun 7.1.26: 1e-7, far below a pixel.
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t
    - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x < 0 ? -y : y;
}

function createStripLens(stripEl, slots, centreOf, phoneMQ) {
  let mag = 0, want = 0, raf = 0, last = 0, hold = null;
  let seenLeft = stripEl.scrollLeft;

  function apply() {
    const els = slots();
    if (mag < 1e-3) {
      for (const el of els) el.style.removeProperty('--lens');
      return;
    }
    const caret = stripEl.scrollLeft + stripEl.clientWidth / 2;
    const pitch = els.length > 1 ? centreOf(els[1]) - centreOf(els[0]) : 48;
    const width = els[0].offsetWidth || 44;
    const push = width * LENS_PEAK * mag * LENS_SIGMA * Math.sqrt(Math.PI) / 2;
    for (const el of els) {
      const d = (centreOf(el) - caret) / pitch;
      const scale = 1 + LENS_PEAK * mag * Math.exp(-((d / LENS_SIGMA) ** 2));
      const dx = push * erf(d / LENS_SIGMA);
      el.style.setProperty('--lens', `translateX(${dx.toFixed(2)}px) scale(${scale.toFixed(4)})`);
    }
  }

  function tick(t) {
    raf = 0;
    const dt = last ? Math.min(0.05, (t - last) / 1000) : 1 / 60;
    last = t;
    if (!phoneMQ.matches) want = 0;
    mag += (want - mag) * Math.min(1, dt * LENS_RATE);
    if (Math.abs(want - mag) < 1e-3) mag = want;
    apply();
    if (mag !== want || want > 0) raf = requestAnimationFrame(tick);
    else last = 0;
  }

  function run() { if (!raf) raf = requestAnimationFrame(tick); }

  return {
    /** The strip moved: open, and keep open until it has been still a while. */
    wake() {
      if (!phoneMQ.matches) return;
      // Only a real move. The pushed frames change the scroller's overflow,
      // and the scroll events that fires would otherwise hold it open forever.
      if (Math.abs(stripEl.scrollLeft - seenLeft) < 0.5) return;
      seenLeft = stripEl.scrollLeft;
      want = 1;
      clearTimeout(hold);
      hold = setTimeout(() => { want = 0; run(); }, LENS_HOLD_MS);
      run();
    },
  };
}

/* A light haptic tick, where the platform has one.
 *
 * Android and other browsers with the Vibration API get a very short pulse.
 * Safari has never implemented that API, but since iOS 18 it gives the native
 * switch control -- <input type="checkbox" switch> -- the system's own
 * selection haptic when it toggles, and a click on its label toggles it from
 * script. So a hidden switch is kept and its label clicked once per tick.
 * Where neither exists (desktop, older iOS) this is a no-op, and it is only
 * ever called from the phone strip.
 */
function createHaptic() {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!ios && typeof navigator.vibrate === 'function') {
    return { needsGesture: false, tick: () => { try { navigator.vibrate(6); } catch { /* blocked */ } } };
  }
  if (!ios) return { needsGesture: false, tick: () => {} };
  // A fresh switch each time, in the head and never rendered: the same recipe
  // the ios-haptics package uses.
  return {
    needsGesture: true,
    tick() {
      try {
        const label = document.createElement('label');
        label.setAttribute('aria-hidden', 'true');
        label.style.display = 'none';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.setAttribute('switch', '');
        label.appendChild(input);
        document.head.appendChild(label);
        label.click();
        label.remove();
      } catch { /* no haptics here */ }
    },
  };
}

/* ----------------------------------------------------------------- boot -- */

/* Download every vertebra ahead of the click, once the reader gets near the
 * selector: two at a time, outwards from the vertebra on show, since its
 * neighbours are the likeliest next pick. A picked one still on its way is not
 * delayed: loadBlob hands back the request already in flight.
 *
 * Not on a connection that asked to save data: the set is ~18 MB.
 */
function prefetchVertebrae(vertebrae, fromLabel, nearEl) {
  if (navigator.connection?.saveData || !nearEl) return;
  const queue = vertebrae
    .slice()
    .sort((a, b) => Math.abs(a.label - fromLabel) - Math.abs(b.label - fromLabel));
  const next = () => {
    const entry = queue.shift();
    if (!entry) return;
    loadBlob(entry.file, 'data', { priority: 'low' }).catch(() => {}).then(next);
  };
  const near = new IntersectionObserver(([e]) => {
    if (!e.isIntersecting) return;
    near.disconnect();
    next();
    next();
  }, { rootMargin: '800px' });
  near.observe(nearEl);
}

async function boot() {
  buildMetrics();
  buildCite();

  let manifest;
  try {
    manifest = await loadManifest();
  } catch {
    document.querySelectorAll('.stage').forEach((s) => {
      s.dataset.failed = 'true';
      s.dataset.failedMessage = 'Could not load the 3D data (data/manifest.json).';
    });
    return;
  }

  // For the console.
  window.__miccai = { manifest };

  // The opening loop is the Blender render in #hero-stage. js/hero.js, the live
  // WebGL prototype of the same shot, is kept for reference and not mounted.

  let timeline;
  let showRadius;
  const viewer = createVertebraViewer({
    container: document.getElementById('vertebra-stage'),
    manifest,
    ui: {
      onLoaded() { timeline?.onLoaded(); },
      onPosition(p) { timeline?.render(p); showRadius?.(); },
      onPlayState(on) { timeline?.setPlaying(on); },
    },
  });

  if (viewer) {
    window.__miccai.vertebra = viewer;
    showRadius = wireKernelToggle(viewer);
    timeline = buildTimeline({
      stripEl: document.getElementById('timeline-ticks'),
      playBtn: document.getElementById('timeline-play'),
      viewer,
      titles: manifest.steps.map((step, i) => ({
        label: `Step ${i + 1}`,
        title: `step ${i + 1} — mean displacement ${step.mean_u_norm.toFixed(2)} mm`,
      })),
    });
    window.__miccai.timeline = timeline;

    const byLabel = new Map(manifest.vertebrae.map((v) => [v.label, v]));
    const spine = manifest.atlas && createSpineSelector({
      container: document.getElementById('spine-selector'),
      atlas: manifest.atlas,
      labelEl: document.getElementById('spine-label'),
      onSelect: (label) => { const e = byLabel.get(label); if (e) viewer.load(e); },
      isReady: (label) => { const e = byLabel.get(label); return !!e && !!binio.isLoaded?.(e.file); },
      // The big view follows the finger; the strip waits for it to lift.
      onDrag: (on) => timeline?.strip?.hold?.(on),
    });

    const first = byLabel.get(manifest.realLabel) || manifest.vertebrae[0];
    viewer.load(first);
    if (spine) prefetchVertebrae(manifest.vertebrae, first.label, document.getElementById('spine-selector'));

    if (spine) {
      window.__miccai.spine = spine;
      wireSpineToggle(viewer);
      await spine.load();
      spine.select(first.label);
      window.addEventListener('themechange', () => spine.refreshTheme());
    }
    window.addEventListener('themechange', () => viewer.refreshTheme());
  }

  if (manifest.atlas) {
    const atlas = createAtlasViewer({
      container: document.getElementById('atlas-stage'),
      atlas: manifest.atlas,
      labelEl: document.getElementById('atlas-label'),
    });
    if (atlas) {
      window.__miccai.atlas = atlas;
      atlas.load();
      window.addEventListener('themechange', () => atlas.refreshTheme());
    }
  }

  if (manifest.lungs) {
    // As many thumbnails as the vertebra has steps, for the same strip; here
    // they are evenly spaced poses between the two stored ones (see lungs.js).
    const { nSteps } = manifest;
    const percent = (p) => Math.round((p / nSteps) * 100);
    let lungsTimeline;
    const lungs = createLungsViewer({
      container: document.getElementById('lungs-stage'),
      lungs: manifest.lungs,
      nSteps,
      ui: {
        onLoaded() { lungsTimeline?.onLoaded(); },
        onPosition(p) { lungsTimeline?.render(p); },
        onPlayState(on) { lungsTimeline?.setPlaying(on); },
      },
    });
    if (lungs) {
      window.__miccai.lungs = lungs;
      lungsTimeline = buildTimeline({
        stripEl: document.getElementById('lungs-ticks'),
        playBtn: document.getElementById('lungs-play'),
        viewer: lungs,
        painter: lungs.createPainter,
        valueNow: percent,
        titles: Array.from({ length: nSteps }, (_, i) => ({
          label: `${percent(i + 1)} % of the way`,
          title: `${percent(i + 1)} % of the way to the registered tree`,
        })),
      });
      lungs.load();
    }
  }
}

/* ------------------------------------------------- sideways overflow cue -- */

/* Anything that scrolls sideways says so: on a phone, which draws no scrollbar,
 * a cut table looks like a table that ends there.
 *
 * Measured rather than left to the sheet: only a box that overflows gets a cue,
 * and only on the side that has something on it. The 1 px of tolerance is for
 * fractional layout widths, which leave a sub-pixel of scroll on boxes that fit.
 */
function markOverflow() {
  document.querySelectorAll('.table-wrap, .bibtex').forEach((box) => {
    const frame = document.createElement('div');
    frame.className = 'table-scroll';
    frame.dataset.touched = 'false';
    box.parentNode.insertBefore(frame, box);
    frame.appendChild(box);

    const hint = document.createElement('span');
    hint.className = 'table-hint';
    hint.textContent = 'drag \u2192';
    frame.appendChild(hint);

    const update = () => {
      const more = [];
      if (box.scrollLeft > 1) more.push('left');
      if (box.scrollWidth - box.clientWidth - box.scrollLeft > 1) more.push('right');
      frame.dataset.more = more.join(' ');
    };

    box.addEventListener('scroll', () => {
      if (box.scrollLeft > 1) frame.dataset.touched = 'true';
      update();
    }, { passive: true });

    // The content too, not only the box: the box is block-level, so its own
    // width never moves, while the table's changes when the paper font loads.
    const ro = new ResizeObserver(update);
    ro.observe(box);
    if (box.firstElementChild) ro.observe(box.firstElementChild);
    if (document.fonts) document.fonts.ready.then(update);
    update();
  });
}
markOverflow();

boot();
