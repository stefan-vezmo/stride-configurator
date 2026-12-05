/**
 * Stage themes per material variant. Variant names come from the model (KHR_materials_variants);
 * known names get a hand-tuned look, unknown ones get a theme derived from their swatch colour.
 * stops: [centre, middle, edge] of the radial gradient.
 */
const THEMES = {
  midnight: { tone: 'dark', stops: ['#2A7AA0', '#144661', '#08192A'], disc: '#0A2B44', rim: 0.45 },
  beach: { tone: 'light', stops: ['#FCF6F0', '#F2E3D6', '#E2CBBA'], disc: '#8A6F5E', rim: 0.5 },
  street: { tone: 'light', stops: ['#F7F7F8', '#EEEEF0', '#E1E1E4'], disc: '#5E5F66', rim: 0.5 },
};

export function themeFor(name, color) {
  return THEMES[name.toLowerCase()] ?? deriveTheme(color);
}

export const GRADIENT = { rx: 0.78, ry: 0.9, cx: 0.5, cy: 0.42, mid: 0.48 };

export function gradientCSS({ stops }) {
  const g = GRADIENT;
  return `radial-gradient(ellipse ${g.rx * 100}% ${g.ry * 100}% at ${g.cx * 100}% ${g.cy * 100}%, ${stops[0]} 0%, ${stops[1]} ${g.mid * 100}%, ${stops[2]} 100%)`;
}

/** Paint the same gradient on a 2D canvas (used for "Save image"). */
export function paintGradient(ctx, w, h, { stops }) {
  const g = GRADIENT;
  const rx = g.rx * w;
  const ry = g.ry * h;
  ctx.save();
  ctx.fillStyle = stops[2];
  ctx.fillRect(0, 0, w, h);
  ctx.translate(g.cx * w, g.cy * h);
  ctx.scale(rx, ry);
  const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  grad.addColorStop(0, stops[0]);
  grad.addColorStop(g.mid, stops[1]);
  grad.addColorStop(1, stops[2]);
  ctx.fillStyle = grad;
  ctx.fillRect(-g.cx * w / rx, -g.cy * h / ry, w / rx, h / ry);
  ctx.restore();
}

function deriveTheme(hex) {
  const [h, s, l] = hexToHsl(hex);
  const dark = l < 0.5;
  if (dark) {
    return {
      tone: 'dark',
      stops: [hsl(h, s * 0.7, 0.4), hsl(h, s * 0.7, 0.24), hsl(h, s * 0.6, 0.1)],
      disc: hsl(h, s * 0.6, 0.14),
      rim: 0.5,
    };
  }
  return {
    tone: 'light',
    stops: [hsl(h, s * 0.4, 0.97), hsl(h, s * 0.35, 0.91), hsl(h, s * 0.3, 0.83)],
    disc: hsl(h, s * 0.3, 0.4),
    rim: 0.5,
  };
}

function hexToHsl(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

function hsl(h, s, l) {
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => Math.round((l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))) * 255);
  return `#${[f(0), f(8), f(4)].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
}

/** Mix two hex colours (t = 0 → a, 1 → b). */
export function mix(a, b, t) {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const ch = (p, sh) => (p >> sh) & 255;
  const c = (sh) => Math.round(ch(pa, sh) + (ch(pb, sh) - ch(pa, sh)) * t).toString(16).padStart(2, '0');
  return `#${c(16)}${c(8)}${c(0)}`;
}

/**
 * Story background tints per step (same colour family as the colourway):
 * 1 knit = brighter, 2 heel = deeper, 3 sole = warm/neutral middle.
 */
export function storyTints({ stops, tone }) {
  const towards = tone === 'dark' ? '#000000' : '#ffffff';
  const away = tone === 'dark' ? '#ffffff' : '#000000';
  return [
    [mix(stops[0], away, 0.08), stops[1], stops[2]],
    [stops[1], mix(stops[2], towards, 0.25), mix(stops[2], towards, 0.45)],
    [mix(stops[0], towards, 0.1), mix(stops[1], away, 0.05), mix(stops[2], towards, 0.2)],
  ];
}
