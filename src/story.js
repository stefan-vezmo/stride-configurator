import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { storyTints } from './themes.js';

gsap.registerPlugin(ScrollTrigger);

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/**
 * Scroll progress p ∈ [0,1] → story position t ∈ [0,3] with "holds" at each stop,
 * so every step rests on screen for a while before the camera flies on.
 */
const KEYS = [
  [0, 0],
  [0.14, 1],
  [0.32, 1],
  [0.46, 2],
  [0.64, 2],
  [0.78, 3],
  [1, 3],
];
function storyT(p) {
  for (let i = 1; i < KEYS.length; i++) {
    const [p0, t0] = KEYS[i - 1];
    const [p1, t1] = KEYS[i];
    if (p <= p1) return t0 + (t1 - t0) * ((p - p0) / (p1 - p0));
  }
  return 3;
}

// Hotspot DOM order: 0 heel, 1 knit, 2 sole. Story order: 1 knit, 2 heel, 3 sole.
const STEP_HOTSPOT = { 1: 1, 2: 0, 3: 2 };
// Where the shoe sits horizontally at each stop (the background glow follows it).
const SHOE_X = [50, 33, 67, 33];

/**
 * @param {{ cfg: import('./configurator.js').Configurator, root: HTMLElement, stage: HTMLElement,
 *           motion: () => boolean, narrow: () => boolean }} o
 */
export function initStory({ cfg, root, stage, motion, narrow }) {
  // Panels may live outside the stage (phones: below it), so look them up page-wide.
  const panels = [...document.querySelectorAll('.story-panel')];
  const bar = stage.querySelector('.story-progress-bar');
  const hotspots = [...stage.querySelectorAll('.hotspot')];
  const bg = stage.querySelector('.bg-story');
  const proxy = { p: 0 };
  let tints = null;
  let glowStep = -1;
  let tintStep = -1;

  function setTint(i) {
    if (!tints || i === tintStep) return;
    tintStep = i;
    const [a, b, c] = tints[i];
    bg.style.setProperty('--s0', a);
    bg.style.setProperty('--s1', b);
    bg.style.setProperty('--s2', c);
  }

  function update() {
    const p = proxy.p;
    let t = storyT(p);
    // Reduced motion: no camera flight – jump between stops, panels just cross-fade.
    if (!motion() && t > 0) t = Math.max(1, Math.round(t));
    cfg.setStoryT(t);

    const heroOut = clamp(t / 0.5, 0, 1);
    root.style.setProperty('--hero-out', heroOut.toFixed(3));
    root.classList.toggle('in-story', t > 0.02);
    bar.style.transform = `scaleX(${p.toFixed(4)})`;

    panels.forEach((el, k) => {
      const d = t - (k + 1);
      const vis = clamp(1 - Math.abs(d) / 0.42, 0, 1);
      const e = easeInOut(vis);
      const dir = el.dataset.side === 'left' ? -1 : 1;
      el.style.opacity = e.toFixed(3);
      el.style.transform = narrow()
        ? `translate3d(0, ${(-d * 36).toFixed(1)}px, 0)`
        : `translate3d(${(dir * (1 - e) * 48).toFixed(1)}px, ${(-d * 40).toFixed(1)}px, 0)`;
      el.style.visibility = vis > 0.001 ? 'visible' : 'hidden';
    });

    // Glow on the matching hotspot while its step is on screen.
    const step = Math.round(t);
    const near = step >= 1 && Math.abs(t - step) < 0.34 ? step : 0;
    if (near !== glowStep) {
      glowStep = near;
      hotspots.forEach((h) => h.classList.remove('is-glow'));
      if (near) hotspots[STEP_HOTSPOT[near]].classList.add('is-glow');
    }

    // Background: tinted layer fades in and its glow follows the shoe.
    bg.style.opacity = clamp(t, 0, 1).toFixed(3);
    if (t > 0) setTint(clamp(Math.round(t), 1, 3) - 1);
    const i = Math.min(Math.floor(t), 2);
    const f = easeInOut(clamp(t - i, 0, 1));
    const sx = narrow() ? 50 : SHOE_X[i] + (SHOE_X[i + 1] - SHOE_X[i]) * f;
    bg.style.setProperty('--sx', `${sx.toFixed(1)}%`);
  }

  const tween = gsap.to(proxy, {
    p: 1,
    ease: 'none',
    onUpdate: update,
    scrollTrigger: {
      trigger: '.story-track',
      // Desktop: the story starts with the very first scroll (the hero is pinned).
      // Phones: it starts once the hero cards have scrolled past under the pinned stage.
      start: () => (narrow() ? 'top 78%' : 1),
      end: 'bottom bottom',
      scrub: motion() ? 0.6 : true,
      invalidateOnRefresh: true,
    },
  });

  return {
    /** Colourway changed: recompute the story tints. */
    setTheme(theme) {
      tints = storyTints(theme);
      tintStep = -1;
      if (proxy.p > 0) update();
      else setTint(0);
    },
    refresh: () => ScrollTrigger.refresh(),
    kill: () => tween.kill(),
  };
}
