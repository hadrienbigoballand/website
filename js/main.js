/* Behaviour of the main page: theme, language, PhD countdown, nav scrolling,
   collapsible sections. Loaded with `defer`, after translations.js. */

(function () {
  /* -------------------------------------------------------------- theme -- */

  function applyTheme(theme) {
    document.body.classList.toggle('night', theme === 'night');
    document.body.classList.toggle('day', theme !== 'night');
  }

  function switchTheme(theme) {
    // An immediate switch: with the hover transitions running, texts and
    // borders would fade to their new colours after the background changed.
    const root = document.documentElement;
    root.classList.add('theme-switching');
    applyTheme(theme);
    // Forces the new colours to be computed before the transitions come back.
    void getComputedStyle(document.body).color;
    root.classList.remove('theme-switching');
    // The MICCAI page reads the same key.
    localStorage.setItem('theme', theme);
  }

  applyTheme(localStorage.getItem('theme') || 'day');
  document.getElementById('moon').addEventListener('click', () => switchTheme('day'));
  document.getElementById('sun').addEventListener('click', () => switchTheme('night'));

  /* ---------------------------------------------------------- countdown -- */

  const PHD_START = new Date(2023, 9, 2, 9).getTime();

  const currentLang = () => localStorage.getItem('lang') || 'en';

  function updateCountdown() {
    // Looked up every time: translating the bio replaces the element.
    const counter = document.getElementById('counter');
    if (!counter) return;

    const elapsed = Math.floor((Date.now() - PHD_START) / 1000);
    const days = Math.floor(elapsed / 86400);
    const hours = Math.floor(elapsed / 3600) % 24;
    const minutes = Math.floor(elapsed / 60) % 60;
    const seconds = elapsed % 60;

    // Zero is singular in French, plural in English.
    const fr = currentLang() === 'fr';
    const count = (n, unit) => `${n} ${unit}${(fr ? n > 1 : n !== 1) ? 's' : ''}`;

    counter.textContent = fr
      ? `${days} jours, ${count(hours, 'heure')}, ${count(minutes, 'minute')}, et ${count(seconds, 'seconde')}`
      : `${days} days, ${count(hours, 'hour')}, ${count(minutes, 'minute')}, and ${count(seconds, 'second')}`;
  }

  /* ----------------------------------------------------------- language -- */

  const langToggle = document.getElementById('lang-toggle');

  function applyLang(lang) {
    langToggle.textContent = lang.toUpperCase();
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const text = TRANSLATIONS[lang]?.[el.dataset.i18n];
      if (text) el.innerHTML = text;
    });
    updateCountdown();
  }

  langToggle.addEventListener('click', () => {
    const lang = currentLang() === 'en' ? 'fr' : 'en';
    localStorage.setItem('lang', lang);
    applyLang(lang);
  });

  applyLang(currentLang());
  setInterval(updateCountdown, 1000);

  /* ------------------------------------------------------ nav scrolling -- */

  const SCROLL_MS = 450;
  const NAV_OFFSET_PX = 60;

  let scrollFrame = 0;

  function smoothScrollTo(target) {
    cancelAnimationFrame(scrollFrame);
    const start = window.scrollY;
    const startTime = performance.now();
    const easeOutQuart = (t) => 1 - (1 - t) ** 4;

    function step(now) {
      const progress = Math.max(0, Math.min((now - startTime) / SCROLL_MS, 1));
      window.scrollTo(0, start + (target - start) * easeOutQuart(progress));
      if (progress < 1) scrollFrame = requestAnimationFrame(step);
    }
    scrollFrame = requestAnimationFrame(step);
  }

  document.querySelectorAll('.top-nav-link').forEach((link) => {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      const section = document.querySelector(link.getAttribute('href'));
      if (section) {
        smoothScrollTo(section.getBoundingClientRect().top + window.scrollY - NAV_OFFSET_PX);
      }
    });
  });

  document.querySelector('.top-nav-title').addEventListener('click', (e) => {
    e.preventDefault();
    smoothScrollTo(0);
  });

  /* ----------------------------------------------- collapsible sections -- */

  /* max-height is what animates, and it cannot animate to or from `none`: it
     goes through the content's height in pixels, and is only released once
     open, so that the content can then reflow freely. */
  function setExpanded(header, expanded) {
    const content = header.nextElementSibling;
    const sectionId = header.closest('.collapsible-section').id;

    if (!expanded && content.style.maxHeight === 'none') {
      content.style.maxHeight = `${content.scrollHeight}px`;
      void content.offsetHeight; // the transition starts from this height
    }

    header.classList.toggle('active', expanded);
    content.classList.toggle('expanded', expanded);
    localStorage.setItem(`section_${sectionId}`, expanded ? 'expanded' : 'collapsed');

    if (expanded) {
      content.style.maxHeight = `${content.scrollHeight}px`;
      setTimeout(() => {
        if (!content.classList.contains('expanded')) return;
        content.style.maxHeight = 'none';
        content.style.overflow = 'visible';
      }, 500);
    } else {
      content.style.overflow = 'hidden';
      setTimeout(() => { content.style.maxHeight = null; }, 10);
    }
  }

  // The reader's last choice, or else the state written in the HTML.
  document.querySelectorAll('.collapsible-header').forEach((header) => {
    const saved = localStorage.getItem(`section_${header.closest('.collapsible-section').id}`);
    setExpanded(header, saved ? saved === 'expanded' : header.classList.contains('active'));
    header.addEventListener('click', () => {
      setExpanded(header, !header.classList.contains('active'));
    });
  });

  // A link to #teaching opens the teaching section, even if it was collapsed.
  function expandFromHash() {
    const section = document.getElementById(`${window.location.hash.slice(1)}-section`);
    if (section) setExpanded(section.querySelector('.collapsible-header'), true);
  }
  expandFromHash();
  window.addEventListener('hashchange', expandFromHash);

  // Resized while still opening: the target height has changed.
  window.addEventListener('resize', () => {
    document.querySelectorAll('.collapsible-content.expanded').forEach((content) => {
      if (content.style.maxHeight !== 'none') {
        content.style.maxHeight = `${content.scrollHeight}px`;
      }
    });
  });

  /* ------------------------------------------------------- GitHub stars -- */

  fetch('https://api.github.com/repos/scikit-shapes/scikit-shapes')
    .then((r) => r.json())
    .then(({ stargazers_count: stars }) => {
      if (stars !== undefined) document.getElementById('scikit-shapes-stars').textContent = stars;
    })
    .catch(() => {}); // offline or rate-limited: the placeholder stays
}());
