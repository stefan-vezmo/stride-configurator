import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter-tight/700.css';
import '@fontsource/inter-tight/800.css';
import './style.css';

import { Configurator } from './configurator.js';
import { themeFor, gradientCSS, paintGradient } from './themes.js';

const $ = (s) => document.querySelector(s);
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const coarse = window.matchMedia('(pointer: coarse)').matches;
const isPhone = coarse && Math.min(screen.width, screen.height) < 820;

const root = $('.configurator');
const bgLayers = [...document.querySelectorAll('.bg-layer')];
const loader = $('.loader');
const loaderRing = $('.loader-ring-value');
const loaderPct = $('.loader-pct');
const chip = $('#variant-chip');
const hint = $('.hint');
const swatchGroup = $('.swatches');
const saveBtn = $('#save-image');
const resetBtn = $('#reset-view');

if (coarse) hint.textContent = 'Drag to rotate · Pinch to zoom';

let interacted = false;
function firstInteraction() {
  if (interacted) return;
  interacted = true;
  hint.classList.add('is-hidden');
}

const cfg = new Configurator($('.canvas-host'), {
  isMobile: isPhone,
  reducedMotion: () => reducedMotion.matches,
  onInteract: firstInteraction,
});

// ------------------------------------------------------------ theme / variants
let activeLayer = 0;
let theme = null;
let current = -1;

function applyTheme(next, instant) {
  theme = next;
  root.dataset.tone = next.tone;
  const css = gradientCSS(next);
  if (instant) {
    bgLayers[activeLayer].style.backgroundImage = css;
  } else {
    const incoming = bgLayers[1 - activeLayer];
    incoming.style.backgroundImage = css;
    incoming.classList.add('is-active');
    bgLayers[activeLayer].classList.remove('is-active');
    activeLayer = 1 - activeLayer;
  }
  cfg.setPedestalColor(next.pedestal, instant);
}

const titleCase = (s) => s.replace(/(^|[\s_-])(\w)/g, (_, a, b) => a + b.toUpperCase());

async function selectVariant(i, { instant = false, focus = false } = {}) {
  if (i === current) return;
  current = i;
  const v = cfg.variants[i];
  const buttons = swatchGroup.querySelectorAll('.swatch');
  buttons.forEach((b, j) => {
    const on = j === i;
    b.setAttribute('aria-checked', String(on));
    b.tabIndex = on ? 0 : -1;
  });
  const btn = buttons[i];
  if (focus) btn.focus();
  if (!instant && !reducedMotion.matches) {
    btn.classList.remove('pop');
    void btn.offsetWidth;
    btn.classList.add('pop');
  }
  chip.textContent = v.label;
  applyTheme(themeFor(v.name, v.color), instant);
  await cfg.applyVariant(i);
}

function buildSwatches() {
  swatchGroup.innerHTML = '';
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
    b.innerHTML = `<span class="swatch-fill" aria-hidden="true"></span><span class="tip" aria-hidden="true">${v.label}</span>`;
    b.addEventListener('click', () => selectVariant(i));
    b.addEventListener('animationend', () => b.classList.remove('pop'));
    swatchGroup.appendChild(b);
  });
  swatchGroup.addEventListener('keydown', (e) => {
    const n = cfg.variants.length;
    const map = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    if (e.key in map) {
      e.preventDefault();
      selectVariant((current + map[e.key] + n) % n, { focus: true });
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

resetBtn.addEventListener('click', () => cfg.goTo('hero'));

saveBtn.addEventListener('click', async () => {
  if (!theme) return;
  saveBtn.disabled = true;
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
    saveBtn.disabled = false;
  }
});

// ------------------------------------------------------------ boot
function setProgress(p) {
  if (p == null) {
    loader.classList.add('is-indeterminate');
    return;
  }
  const pct = Math.round(p * 100);
  loaderRing.style.strokeDashoffset = String(100 - pct);
  loaderPct.textContent = `${pct}%`;
  loader.setAttribute('aria-valuenow', String(pct));
}

(async () => {
  try {
    await cfg.load(`${import.meta.env.BASE_URL}models/MaterialsVariantsShoe.glb`, setProgress);
  } catch (err) {
    console.error(err);
    loader.classList.add('is-error');
    loaderPct.textContent = '!';
    $('.loader-label').textContent = 'The 3D model could not be loaded. Please reload the page.';
    return;
  }
  setProgress(1);
  buildSwatches();
  if (cfg.variants.length) await selectVariant(0, { instant: true });
  saveBtn.disabled = false;
  resetBtn.disabled = false;
  root.classList.add('is-ready');
  loader.setAttribute('aria-hidden', 'true');
  if (!interacted) cfg.playIntro();
})();
