import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter-tight/700.css';
import '@fontsource/inter-tight/800.css';
import '@fontsource/jetbrains-mono/300.css';
import './style.css';

import { Configurator } from './configurator.js';
import { initStory } from './story.js';
import { themeFor, gradientCSS, paintGradient } from './themes.js';
import { initSizes, createCart } from './cart.js';

const $ = (s) => document.querySelector(s);
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const coarse = window.matchMedia('(pointer: coarse)').matches;
const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
const isPhone = coarse && Math.min(screen.width, screen.height) < 820;
const motion = () => !reducedMotion.matches;
document.documentElement.dataset.device = isPhone ? 'phone' : 'desktop';

const root = $('.configurator');
const stage = $('.stage');
const bgBase = $('.bg-base');
const bgWipe = $('.bg-wipe');
const headlineWrap = $('.headline-wrap');
const headline = $('#headline');
const loader = $('.loader');
const loaderRing = $('.loader-ring-value');
const loaderPct = $('.loader-pct');
const chip = $('#variant-chip');
const hint = $('.hint');
const swatchGroup = $('.swatches');
const saveBtn = $('#save-image');
const bagBtn = $('#add-to-bag');
const resetBtn = $('#reset-view');
const bagBtn2 = $('#add-to-bag-2');
const saveBtn2 = $('#save-image-2');
const header = $('.site-header');
const pairGrid = $('.pair-grid');
const isNarrow = () => stage.clientWidth / stage.clientHeight < 1 || window.innerWidth <= 720;

// Phones: the story panels live below the pinned stage (in the story track), not on top of the shoe.
const panels = $('.story-panels');
const phoneMQ = window.matchMedia('(max-width: 720px)');
function placePanels() {
  const host = phoneMQ.matches ? $('.story-track') : stage;
  if (panels.parentElement !== host) {
    if (host === stage) stage.insertBefore(panels, $('.loader'));
    else host.appendChild(panels);
  }
}
placePanels();
phoneMQ.addEventListener('change', () => {
  placePanels();
  window.dispatchEvent(new Event('resize'));
});
const leaders = [...document.querySelectorAll('.leaders line')];
const hotspotEls = [...document.querySelectorAll('.hotspot')].map((el) => ({
  el,
  dot: el.querySelector('.hs-dot'),
  label: el.querySelector('.hs-label'),
  visible: true,
  w: 0,
  h: 0,
}));

hint.textContent = coarse ? 'Drag to rotate · Pinch to zoom' : 'Drag to rotate · Scroll to explore';

// ------------------------------------------------------------ headline: split letters for the staggered rise
let marker;
{
  let i = 0;
  const lines = headline.querySelectorAll('.hl-line');
  lines.forEach((line, li) => {
    const text = line.textContent.trim();
    line.textContent = '';
    for (const ch of text) {
      const s = document.createElement('span');
      s.className = 'ch';
      s.textContent = ch;
      s.style.setProperty('--i', String(i++));
      line.appendChild(s);
    }
    if (li === lines.length - 1) {
      marker = document.createElement('i');
      marker.className = 'baseline-marker';
      line.appendChild(marker);
    }
  });
  headline.classList.add('is-split');
}

/** Place the headline so the shoe overlaps only the lower third of the (last line's) letters. */
function layoutHeadline() {
  if (!cfg || !cfg.topPoint) return;
  // Measure the shoe edge only under the last line's letters (e.g. "01" on phones).
  const sr = stage.getBoundingClientRect();
  const lr = marker.parentElement.getBoundingClientRect();
  const anchor = cfg.headlineAnchorY(lr.left - sr.left, lr.right - sr.left);
  const fs = parseFloat(getComputedStyle(headline).fontSize);
  const capHeight = 0.727 * fs; // Inter Tight cap height
  const desiredBaseline = anchor + capHeight * 0.3; // shoe body covers the lower ~30% of the letters
  const baselineInWrap = marker.getBoundingClientRect().top - headlineWrap.getBoundingClientRect().top;
  const top = Math.max(stage.clientWidth < 720 ? 52 : 36, desiredBaseline - baselineInWrap);
  headlineWrap.style.top = `${Math.round(top)}px`;
}

// ------------------------------------------------------------ hotspots (DOM overlay driven by the 3D projection)
/** Tops of the floating hero cards (stage px): labels stay above the card on their side. */
let cardTops = { left: Infinity, right: Infinity };
function measureCards() {
  cardTops = { left: $('.card-swatches').offsetTop, right: $('.card-buy').offsetTop };
}

function updateHotspots() {
  const hs = cfg?.hotspots;
  if (!hs) return;
  const W = stage.clientWidth;
  const H = stage.clientHeight;
  const narrow = W < 720;
  const c = cfg.centerScreen;
  const rightLimit = W - (narrow ? 10 : 84); // keep clear of the view buttons on desktop
  hs.forEach((h, i) => {
    const e = hotspotEls[i];
    const { x, y, a } = h.screen;
    const vis = a > 0.02;
    if (vis !== e.visible) {
      e.visible = vis;
      e.el.classList.toggle('is-hidden', !vis);
      e.dot.tabIndex = vis ? 0 : -1;
    }
    e.el.style.opacity = a.toFixed(3);
    leaders[i].style.opacity = (a * 0.85).toFixed(3);
    if (!vis) return;
    if (!e.w) {
      e.w = e.label.offsetWidth;
      e.h = e.label.offsetHeight;
    }
    let dx = x - c.x;
    let dy = y - c.y;
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;
    const side = dx >= 0 ? 1 : -1;
    const dist = narrow ? 34 : 64;
    const ax = x + side * dist + dx * 10;
    const ay = y + dy * dist * 0.7 - (narrow ? 14 : 22);
    let lx = side > 0 ? ax : ax - e.w;
    // Desktop/tablet: push the label clear of the shoe's silhouette (callout style).
    const r = cfg.shoeRect;
    if (!narrow && r) {
      lx = side > 0 ? Math.max(lx, r.right - 30) : Math.min(lx, r.left + 30 - e.w);
    }
    lx = Math.min(Math.max(10, lx), rightLimit - e.w);
    // Desktop: keep labels above the floating card on their side.
    const bottomLimit = narrow ? H - 10 : (lx + e.w / 2 < W / 2 ? cardTops.left : cardTops.right) - 12;
    const ly = Math.min(Math.max(10, ay - e.h / 2), bottomLimit - e.h);
    e.dot.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    e.label.style.transform = `translate3d(${lx}px, ${ly}px, 0)`;
    const line = leaders[i];
    const ex = side > 0 ? lx : lx + e.w;
    line.setAttribute('x1', x.toFixed(1));
    line.setAttribute('y1', y.toFixed(1));
    line.setAttribute('x2', ex.toFixed(1));
    line.setAttribute('y2', (ly + e.h / 2).toFixed(1));
  });
}

hotspotEls.forEach((e, i) => {
  const go = () => {
    firstInteraction();
    cfg.focusHotspot(i);
  };
  e.dot.addEventListener('click', go);
  e.label.addEventListener('click', go);
});

// ------------------------------------------------------------ parallax on the headline (opposite direction)
let lastPx = '';
function onParallax(x, y) {
  if (!finePointer) return;
  const v = `${(-x * 14).toFixed(1)}px ${(-y * 8).toFixed(1)}px`;
  if (v !== lastPx) {
    headlineWrap.style.translate = v;
    lastPx = v;
  }
}

// ------------------------------------------------------------ configurator
let interacted = false;
function firstInteraction() {
  if (interacted) return;
  interacted = true;
  hint.classList.add('is-hidden');
}

let cfg = null;
cfg = new Configurator($('.canvas-host'), {
  isPhone,
  finePointer,
  coarse,
  reducedMotion: () => reducedMotion.matches,
  onInteract: firstInteraction,
  onRender: updateHotspots,
  onLayout: () => {
    measureCards();
    layoutHeadline();
    hotspotEls.forEach((e) => (e.w = 0));
  },
  onParallax,
});

if (import.meta.env.DEV) window.__cfg = cfg; // debugging aid (dev server only)

// ------------------------------------------------------------ theme / variants
let theme = null;
let story = null;
const closingVariant = $('#closing-variant');
let current = -1;
let busy = false;
let pending = null;
const titleCase = (s) => s.replace(/(^|[\s_-])(\w)/g, (_, a, b) => a + b.toUpperCase());

/** Background wipes radially outward from the pedestal. */
function wipeTo(next) {
  const css = gradientCSS(next);
  if (!motion()) {
    bgBase.style.backgroundImage = css;
    return Promise.resolve();
  }
  const o = cfg.discCenter();
  const W = stage.clientWidth;
  const H = stage.clientHeight;
  const R = Math.hypot(Math.max(o.x, W - o.x), Math.max(o.y, H - o.y)) + 24;
  bgWipe.style.transition = 'none';
  bgWipe.style.backgroundImage = css;
  bgWipe.style.clipPath = `circle(0px at ${o.x}px ${o.y}px)`;
  void bgWipe.offsetWidth;
  bgWipe.style.transition = 'clip-path 900ms cubic-bezier(0.6, 0, 0.25, 1)';
  bgWipe.style.clipPath = `circle(${R}px at ${o.x}px ${o.y}px)`;
  return new Promise((res) =>
    setTimeout(() => {
      bgBase.style.backgroundImage = css;
      bgWipe.style.transition = 'none';
      bgWipe.style.clipPath = 'circle(0px at 50% 50%)';
      res();
    }, 920)
  );
}

function markSwatch(i, { focus = false, pop = false } = {}) {
  const buttons = swatchGroup.querySelectorAll('.swatch');
  buttons.forEach((b, j) => {
    b.setAttribute('aria-checked', String(j === i));
    b.tabIndex = j === i ? 0 : -1;
  });
  const btn = buttons[i];
  if (focus) btn.focus();
  if (pop && motion()) {
    btn.classList.remove('pop');
    void btn.offsetWidth;
    btn.classList.add('pop');
  }
}

async function selectVariant(i, { instant = false, focus = false } = {}) {
  markSwatch(i, { focus, pop: !instant });
  if (busy) {
    pending = i;
    return;
  }
  if (i === current) return;
  current = i;
  const v = cfg.variants[i];
  const next = themeFor(v.name, v.color);
  theme = next;

  if (instant) {
    bgBase.style.backgroundImage = gradientCSS(next);
    root.dataset.tone = next.tone;
    chip.textContent = v.label;
    cfg.setDiscColor(next.disc, 0);
    cfg.setRimOpacity(next.rim);
    cfg.applyVariant(i);
    story?.setTheme(next);
    closingVariant.textContent = v.label;
    return;
  }

  busy = true;
  story?.setTheme(next);
  closingVariant.textContent = v.label;
  cfg.setDiscColor(next.disc, 900);
  const wipe = wipeTo(next);
  const spin = cfg.spinToVariant(i, () => {
    root.dataset.tone = next.tone;
    chip.textContent = v.label;
    cfg.setRimOpacity(next.rim);
  });
  await Promise.all([wipe, spin]);
  busy = false;
  if (pending !== null) {
    const n = pending;
    pending = null;
    if (n !== current) selectVariant(n);
  }
}

function buildSwatches() {
  swatchGroup.innerHTML = '';
  $('#variant-count').textContent = String(cfg.variants.length);
  cfg.variants.forEach((v, i) => {
    v.label = titleCase(v.name);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', 'false');
    b.setAttribute('aria-label', v.label);
    b.tabIndex = -1;
    b.style.setProperty('--swatch', v.color);
    b.innerHTML = `<span class="swatch-fill" aria-hidden="true"></span><span class="swatch-name" aria-hidden="true">${v.label}</span>`;
    b.addEventListener('click', () => selectVariant(i));
    b.addEventListener('animationend', () => b.classList.remove('pop'));
    swatchGroup.appendChild(b);
  });
  swatchGroup.addEventListener('keydown', (e) => {
    const n = cfg.variants.length;
    const sel = Number([...swatchGroup.children].findIndex((b) => b.getAttribute('aria-checked') === 'true'));
    const map = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    if (e.key in map) {
      e.preventDefault();
      selectVariant((sel + map[e.key] + n) % n, { focus: true });
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      selectVariant(e.key === 'Home' ? 0 : n - 1, { focus: true });
    }
  });
}

// ------------------------------------------------------------ views / actions
document.querySelectorAll('[data-view]').forEach((b) =>
  b.addEventListener('click', () => {
    firstInteraction();
    cfg.goTo(b.dataset.view);
  })
);
resetBtn.addEventListener('click', () => cfg.reset());

// ------------------------------------------------------------ demo bag (size → add to bag → mini cart)
let thumbs = [];
let modelReady = false;
const sizeMeta = $('#size-meta');
const closingSize = $('#closing-size');
const sizes = initSizes($('.sizes'), (size) => {
  sizeMeta.textContent = `EU ${size}`;
  closingSize.textContent = `EU ${size}`;
  updateBagButtons();
});
/** Add to bag stays disabled until a size is picked (and the model, i.e. the colourways, has loaded). */
function updateBagButtons() {
  const ok = modelReady && sizes.get() != null;
  bagBtn.disabled = bagBtn2.disabled = !ok;
}
const cart = createCart({ dialog: $('#cart'), bagButton: $('#bag-btn'), countEl: $('.bag-count'), motion });
function addToBag() {
  const i = current;
  const v = cfg.variants[i];
  cart.add({ variant: v.label, size: sizes.get(), thumb: thumbs[i], bg: gradientCSS(themeFor(v.name, v.color)) });
}
bagBtn.addEventListener('click', addToBag);
bagBtn2.addEventListener('click', addToBag);

async function saveImage(btn) {
  if (!theme) return;
  btn.disabled = true;
  try {
    const blob = await cfg.capture((ctx, w, h) => paintGradient(ctx, w, h, theme));
    const variant = cfg.variants[current].name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `stride-runner-01-${variant}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  } finally {
    btn.disabled = false;
  }
}
saveBtn.addEventListener('click', () => saveImage(saveBtn));
saveBtn2.addEventListener('click', () => saveImage(saveBtn2));

// ------------------------------------------------------------ header: glass pill once the page scrolls
const onScroll = () => header.classList.toggle('is-scrolled', window.scrollY > 8);
window.addEventListener('scroll', onScroll, { passive: true });
onScroll();

// ------------------------------------------------------------ colorways section
function scrollToTop() {
  return new Promise((resolve) => {
    if (window.scrollY < 2) return resolve();
    window.scrollTo({ top: 0, behavior: motion() ? 'smooth' : 'auto' });
    const t0 = performance.now();
    const check = () => {
      if (window.scrollY < 2 || performance.now() - t0 > 2500) resolve();
      else requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  });
}

function buildPairs() {
  pairGrid.innerHTML = '';
  cfg.variants.forEach((v, i) => {
    const th = themeFor(v.name, v.color);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pair-card';
    b.dataset.tone = th.tone;
    b.style.backgroundImage = gradientCSS(th);
    b.setAttribute('aria-label', `${v.label}, €149. Show this colorway on the stage`);
    b.innerHTML = `
      <img class="pair-img" src="${thumbs[i]}" alt="" width="640" height="420" />
      <span class="pair-meta" aria-hidden="true">
        <span class="pair-name">${v.label}</span>
        <span class="pair-price">€149</span>
      </span>
      <span class="pair-cta" aria-hidden="true">Put it on stage <span>→</span></span>`;
    b.addEventListener('click', async () => {
      await scrollToTop();
      firstInteraction();
      selectVariant(i);
    });
    pairGrid.appendChild(b);
  });
}

// ------------------------------------------------------------ boot
function setProgress(p) {
  if (p == null) {
    loader.classList.add('is-indeterminate');
    return;
  }
  const pct = Math.round(p * 100);
  loader.classList.toggle('has-progress', pct > 0);
  loaderRing.style.strokeDashoffset = String(100 - pct);
  loaderPct.textContent = `${pct}%`;
  loader.setAttribute('aria-valuenow', String(pct));
}

(async () => {
  const url = `${import.meta.env.BASE_URL}models/${isPhone ? 'shoe-mobile' : 'shoe-desktop'}.glb`;
  try {
    await cfg.load(url, setProgress);
  } catch (err) {
    console.error(err);
    loader.classList.add('is-error');
    loaderPct.textContent = '!';
    $('.loader-label').textContent = 'The 3D model could not be loaded. Please reload the page.';
    return;
  }
  setProgress(1);
  buildSwatches();
  $('#variant-count-hero').textContent = String(cfg.variants.length);
  thumbs = await cfg.renderThumbnails();
  buildPairs();
  if (cfg.variants.length) await selectVariant(0, { instant: true });
  await document.fonts.ready;
  measureCards();
  layoutHeadline();
  [saveBtn, resetBtn, saveBtn2].forEach((b) => (b.disabled = false));
  modelReady = true;
  updateBagButtons();
  story = initStory({ cfg, root, stage, motion, narrow: isNarrow });
  story.setTheme(theme);
  root.classList.add('is-ready');
  loader.setAttribute('aria-hidden', 'true');

  const reveal = () => root.classList.add('is-revealed');
  setTimeout(
    () =>
      cfg.playEntrance({
        onLand: () => setTimeout(reveal, 80),
        onDone: () => {
          root.classList.add('is-settled');
          story.refresh();
        },
      }),
    motion() ? 260 : 0
  );
})();
