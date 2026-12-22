// Every screen in the film is drawn here on a 2D canvas, as a pure function of a small state object.
import * as THREE from './vendor/three.module.min.js';

export const SANS = '"Overused Grotesk"', MONO = '"SF Mono", ui-monospace, Menlo, monospace';
export const C = { bg: '#131316', card: '#1b1b1f', card2: '#232328', bd: 'rgba(255,255,255,.085)', fg: '#f3f1ec', dim: '#8f8f96', faint: '#5b5b63',
  blue: '#0E2AF3', coral: '#FF6A45', lilac: '#B7A4FF', yellow: '#FFCF3A', ivory: '#F3EFE9', ink: '#111118', add: '#7fd6a4', del: '#ff9a92' };

export const rr = (c, x, y, w, h, r, fill, stroke, lw = 1.5) => { c.beginPath(); c.roundRect(x, y, w, h, r); if (fill) { c.fillStyle = fill; c.fill(); } if (stroke) { c.strokeStyle = stroke; c.lineWidth = lw; c.stroke(); } };
export const tx = (c, s, x, y, size, color = C.fg, { w = 500, mono = false, align = 'left', ls = '-0.01em' } = {}) => {
  c.font = `${w} ${size}px ${mono ? MONO : SANS}`; c.letterSpacing = mono ? '0px' : ls; c.fillStyle = color; c.textAlign = align; c.textBaseline = 'middle'; c.fillText(s, x, y); return c.measureText(s).width; };
export const line = (c, x1, y1, x2, y2, col = C.bd) => { c.strokeStyle = col; c.lineWidth = 1.5; c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2); c.stroke(); };
export const dot = (c, x, y, r, col) => { c.fillStyle = col; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill(); };

const logoImgs = {};
export async function loadLogos() {
  for (const [k, svg] of Object.entries(window.LOGOS)) {
    if (!['claude', 'codex', 'cursor', 'figma', 'grok', 'opencode'].includes(k)) continue;
    const vb = (svg.match(/viewBox="([^"]+)"/) || [, '0 0 24 24'])[1].split(/\s+/).map(Number);
    const src = svg.replace(/<svg([^>]*)>/, (m, a) => `<svg${a.replace(/\s(width|height)="[^"]*"/g, '')} width="256" height="${Math.round(256 * vb[3] / vb[2])}">`).replace(/currentColor/g, '#000');
    const im = new Image(); im.src = 'data:image/svg+xml;utf8,' + encodeURIComponent(src); await im.decode(); logoImgs[k] = im;
  }
}
export function logo(c, k, x, y, s, tint) {
  const im = logoImgs[k]; if (!im) return; const o = document.createElement('canvas'); o.width = o.height = 256; const g = o.getContext('2d');
  const a = im.width / im.height, w = a > 1 ? 256 : 256 * a, h = a > 1 ? 256 / a : 256; g.drawImage(im, (256 - w) / 2, (256 - h) / 2, w, h);
  if (tint) { g.globalCompositeOperation = 'source-in'; g.fillStyle = tint; g.fillRect(0, 0, 256, 256); }
  c.drawImage(o, x, y, s, s);
}
const P = { code: 'M8 6l-6 6 6 6M16 6l6 6-6 6', agents: 'M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z', dock: 'M4 6l6 6-6 6M12 18h8', git: 'M6 7.5v9M18 10.5c0 4-6 3-12 6M8.5 5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM8.5 19a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM20.5 8a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z',
  browser: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18', testing: 'M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4A2 2 0 0 0 19 18l-5-9V3M7.5 15h9', check: 'M5 12.5l4.5 4.5L19 7.5', up: 'M12 19V5M6 11l6-6 6 6', gear: 'M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1', back: 'M19 12H5M11 6l-6 6 6 6', fwd: 'M5 12h14M13 6l6 6-6 6', plus: 'M12 5v14M5 12h14', search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5L21 21', files: 'M8 7V4a1 1 0 0 1 1-1h7l4 4v9a1 1 0 0 1-1 1h-3M4 8a1 1 0 0 1 1-1h7l4 4v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z', blocks: 'M4 10h10v10H4zM15 4h5v5h-5zM4 4h6v6H4z', pencil: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3', play: 'M7 5l11 7-11 7z', term: 'M5 7l5 5-5 5M12 18h7', spark: 'M12 4l2 6 6 2-6 2-2 6-2-6-6-2 6-2z', clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2', tag: 'M4 4h8l8 8-8 8-8-8zM8 8h.01', box: 'M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8', reload: 'M20 6v5h-5M19.5 11a8 8 0 1 0-1 6', phone: 'M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 18h2', laptop: 'M5 6h14v9H5zM3 18h18', desk: 'M4 5h16v11H4zM9 20h6M12 16v4', fit: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5', alert: 'M12 4l9 16H3zM12 10v4M12 17h.01', info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 8v5M12 16h.01', down: 'M6 9l6 6 6-6', right: 'M9 6l6 6-6 6', frame: 'M8 3v18M16 3v18M3 8h18M3 16h18', sq: 'M5 5h14v14H5z', type: 'M5 7V5h14v2M12 5v14M9 19h6', bubble: 'M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z', save: 'M7 4h10v16l-5-4-5 4z', dark: 'M20 14A8 8 0 1 1 10 4a6.5 6.5 0 0 0 10 10z', folder: 'M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z' };
export const icon = (c, k, x, y, s, col, lw = 2) => { c.save(); c.translate(x, y); c.scale(s / 24, s / 24); c.strokeStyle = col; c.lineWidth = lw; c.lineCap = c.lineJoin = 'round'; c.stroke(new Path2D(P[k])); c.restore(); };

export class Screen {
  constructor(w, h, scale, draw) {
    this.w = w; this.h = h; this.s = scale; this.draw = draw; this.cv = document.createElement('canvas'); this.cv.width = Math.round(w * scale); this.cv.height = Math.round(h * scale);
    this.c = this.cv.getContext('2d'); this.tex = new THREE.CanvasTexture(this.cv); this.tex.colorSpace = THREE.SRGBColorSpace; this.tex.anisotropy = 16; this.tex.generateMipmaps = true; this.tex.minFilter = THREE.LinearMipmapLinearFilter; this.key = null;
  }
  set(state = {}) { const k = JSON.stringify(state); if (k === this.key) return; this.key = k; const c = this.c; c.setTransform(this.s, 0, 0, this.s, 0, 0); c.clearRect(0, 0, this.w, this.h); this.draw(c, state); this.tex.needsUpdate = true; }
}

/* ── window chrome: the real strip, tab shape, toolbar capsule and tool marks ── */
const MK = {
  code: (c) => { c.lineWidth = 1.7; c.stroke(new Path2D('M3 20v-9a9 9 0 0 1 18 0v9c0 1.3-1.4 2-2.5 1.3L16 20l-2.6 1.5a2.8 2.8 0 0 1-2.8 0L8 20l-2.5 1.3C4.4 22 3 21.3 3 20Z')); c.stroke(new Path2D('m9 9-3 3 3 3M15 9l3 3-3 3')); },
  agents: (c) => { c.lineWidth = 1.7; c.stroke(new Path2D('M20.5 11.3c0 4.4-3.7 7.7-8.5 7.7h-1.4l-3.4 2 .4-3.1C4.8 16.6 3 14.2 3 11.3 3 6.9 6.8 3.5 11.7 3.5s8.8 3.4 8.8 7.8Z')); for (const x of [9, 14.5]) { c.beginPath(); c.ellipse(x, 10.7, 1.25, 1.8, 0, 0, 7); c.fill(); } },
  dock: (c) => { c.fill(new Path2D('M6.8 8a5.2 5.2 0 0 1 10.4 0Z')); c.fill(new Path2D('M1.5 9.5c0-4 21-4 21 0 0 1.5-4.5 2.8-6.3 2.8-1-1.4-7.4-1.4-8.4 0-1.8 0-6.3-1.3-6.3-2.8ZM3 9.2c4.6-2.3 13.4-2.3 18 0-4.9-1.1-13.1-1.1-18 0Z'), 'evenodd'); c.beginPath(); c.ellipse(12, 13, 3.5, 1.3, 0, 0, 7); c.fill(); c.lineWidth = 1.5; c.stroke(new Path2D('m9 15.3-3 4.9m9-4.9 3 4.9')); c.beginPath(); c.ellipse(12, 20.2, 6, 1.8, 0, 0, 7); c.stroke(); },
  git: (c) => { c.lineWidth = 1.9; c.stroke(new Path2D('M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4M9 18c-4.51 2-5-2-7-2')); for (const x of [9, 15]) { c.beginPath(); c.ellipse(x, 9, 0.9, 1.3, 0, 0, 7); c.fill(); } },
  browser: (c) => { c.translate(24, 0); c.scale(-1, 1); for (const d of ['M4.6 8.3C7 2.6 12.4 1.4 16.7 4.2c3.8 2.5 4.4 6.4 3.5 10.3-4 1.5-13.1-1.9-15.6-6.2Z', 'M5.5 4.7C1.5 5.1.3 8.5 3.4 11.8c5.1 5.7 15.1 9.9 18.6 5.9 1.2-1.6.3-4-.4-5.3-.1 4.1-1 4.7-4 4.2-6.3-.8-12.8-4.2-13.9-7.3-.4-1.1.5-3.1 1.8-4.6Z', 'M3.5 13.2c1.1 5.6 7.7 9.8 14 5.8-5.3-.1-10.6-2.5-14-5.8Z']) c.fill(new Path2D(d)); },
  cli: (c) => { c.lineWidth = 1.8; c.beginPath(); c.roundRect(3, 3.5, 18, 17, 4.5); c.stroke(); c.stroke(new Path2D('m7.5 9 3 3-3 3M13 15.2h3.5')); },
  globe: (c) => { c.lineWidth = 1.7; c.beginPath(); c.arc(12, 12, 9, 0, 7); c.moveTo(3, 12); c.lineTo(21, 12); c.stroke(); c.beginPath(); c.ellipse(12, 12, 4, 9, 0, 0, 7); c.stroke(); },
};
export const mark = (c, k, x, y, s, col) => { if (k === 'figma') return logo(c, 'figma', x, y, s); c.save(); c.translate(x, y); c.scale(s / 24, s / 24); c.strokeStyle = c.fillStyle = col; c.lineCap = c.lineJoin = 'round'; MK[k](c); c.restore(); };
export const STRIP = 62, SHELL = 70, UIH = 994;
export const drawWindow = (c) => { c.fillStyle = C.bg; c.fillRect(0, 0, 1600, UIH); c.fillStyle = '#0d0d0f'; c.fillRect(0, 0, 1600, STRIP); };
export const drawShell = (c) => { c.fillStyle = '#1c1d23'; c.fillRect(0, 0, 1600, SHELL); icon(c, 'gear', 1478, 25, 20, 'rgba(255,255,255,.65)'); tx(c, 'Settings', 1506, 36, 18, 'rgba(255,255,255,.65)', { w: 600 }); };
export const TW = 252, TH = 52, FL = 12;    // a tab is TW wide between its flares
export const tabPath = (c, w = TW, h = TH) => { const r = 15; c.beginPath(); c.moveTo(0, h); c.quadraticCurveTo(FL, h, FL, h - FL); c.lineTo(FL, r); c.quadraticCurveTo(FL, 0, FL + r, 0); c.lineTo(FL + w - r, 0); c.quadraticCurveTo(FL + w, 0, FL + w, r); c.lineTo(FL + w, h - FL); c.quadraticCurveTo(FL + w, h, 2 * FL + w, h); };
const hexmix = (a, b, p) => { const f = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); const x = f(a), y = f(b); return `rgb(${x.map((v, i) => Math.round(v + (y[i] - v) * p)).join()})`; };
export const drawTab = (name, acc, on, glyph) => (c, { a = 0 }) => {
  c.fillStyle = hexmix('#0d0d0f', '#24262e', a); c.fillRect(0, 0, TW + 2 * FL, TH); c.save(); c.translate(0, 1.5); tabPath(c); c.restore(); c.strokeStyle = `rgba(255,255,255,${0.36 * a})`; c.lineWidth = 3; c.stroke();
  rr(c, FL + 18, 16, 22, 22, 7, acc); tx(c, glyph, FL + 29, 27.5, 15, on, { w: 700, align: 'center' });
  tx(c, name, FL + 50, 27, 21, `rgba(255,255,255,${0.66 + 0.34 * a})`, { w: 600, ls: '-0.02em' }); const x = FL + TW - 26; c.strokeStyle = `rgba(255,255,255,${0.42 + 0.25 * a})`; c.lineWidth = 2; c.lineCap = 'round'; c.beginPath(); c.moveTo(x - 6, 21); c.lineTo(x + 6, 33); c.moveTo(x + 6, 21); c.lineTo(x - 6, 33); c.stroke();
};
export const drawPlus = (c) => { c.fillStyle = '#0d0d0f'; c.fillRect(0, 0, 48, 48); c.strokeStyle = 'rgba(255,255,255,.85)'; c.lineWidth = 2.6; c.lineCap = 'round'; c.beginPath(); c.moveTo(24, 14); c.lineTo(24, 34); c.moveTo(14, 24); c.lineTo(34, 24); c.stroke(); };
export const layTools = (tools) => { const m = document.createElement('canvas').getContext('2d'); m.font = `600 19px ${SANS}`; let x = 6; const o = tools.map(([id, label]) => { const w = Math.round(m.measureText(label).width + 64); const r = { id, label, x, w }; x += w + 6; return r; }); return { items: o, w: x }; };
export const drawCapsule = (lay, g0, g1) => (c, { x = -1, w = 0 }) => {
  c.fillStyle = '#000'; c.fillRect(0, 0, lay.w, 50); rr(c, 1.2, 1.2, lay.w - 2.4, 47.6, 23.8, null, 'rgba(255,255,255,.17)', 2.2);
  if (w > 0) { const g = c.createLinearGradient(0, 6, 0, 44); g.addColorStop(0, g0); g.addColorStop(1, g1); rr(c, x, 6, w, 38, 19, g); }
  for (const i of lay.items) { const mid = i.x + i.w / 2, on = w > 0 && mid > x && mid < x + w, col = on ? '#0b0c12' : 'rgba(255,255,255,.68)'; mark(c, i.id === 'docs' ? 'globe' : i.id, i.x + 16, 14, 22, col); tx(c, i.label, i.x + 46, 25.5, 19, col, { w: 600 }); }
};

const winbar = (c, w, title, on = 1) => { if (on <= 0) return; c.globalAlpha = on; c.fillStyle = '#26262b'; c.fillRect(0, 0, w, 40); ['#ff6b60', '#ffc14a', '#43c86a'].forEach((k, i) => dot(c, 24 + i * 22, 20, 6.5, k)); tx(c, title, 104, 21, 17, '#b9b9be', { w: 600 }); c.globalAlpha = 1; };

/* ── explorer ── */
export const drawTree = (c) => {
  c.fillStyle = '#101216'; c.fillRect(0, 0, 244, 842); const g = c.createLinearGradient(0, 0, 0, 420); g.addColorStop(0, '#3b55a8'); g.addColorStop(0.35, '#4a6bd0'); g.addColorStop(1, '#14161c'); c.fillStyle = g; c.fillRect(0, 0, 50, 842);
  rr(c, 7, 54, 36, 38, 13, '#15171d'); ['files', 'search', 'git', 'blocks'].forEach((k, i) => icon(c, k, 15, 63 + i * 52, 20, i ? 'rgba(255,255,255,.72)' : '#fff', 1.9)); logo(c, 'claude', 15, 271, 20, 'rgba(255,255,255,.8)'); icon(c, 'gear', 15, 802, 20, 'rgba(255,255,255,.6)', 1.8);
  tx(c, 'Explorer', 66, 30, 17, C.fg, { w: 700 });
  [['▾ storefront', 0, 1], ['▾ src', 1], ['Hero.tsx', 2, 2], ['Button.tsx', 2], ['theme.css', 2], ['routes.ts', 2], ['▸ components', 1], ['▸ public', 1], ['▸ tests', 1], ['package.json', 1], ['README.md', 1]].forEach(([n, d, f], i) => { const y = 74 + i * 36; if (f === 2) rr(c, 58, y - 17, 178, 34, 14, 'rgba(120,150,255,.24)'); tx(c, n, 66 + d * 16, y, 16.5, f ? C.fg : '#b5b5ba', { w: f === 1 ? 700 : 500 }); });
  line(c, 62, 768, 232, 768); tx(c, '› Outline', 66, 792, 15, C.dim, { w: 600 }); tx(c, '› Timeline', 66, 818, 15, C.dim, { w: 600 });
};

/* ── editor ── */
const K = '#c9a6ff', S = '#9fdcb4', F = '#8fb8ff', T = '#ffb38a', W = '#dcdce0';
const seg = (c, parts, x, y, size) => { for (const [s, col] of parts) x += tx(c, s, x, y, size, col, { mono: true, w: 500 }); return x; };
export const drawEditor = (c, { fix = 0, chrome = 0, typo = 1 }) => {
  c.fillStyle = C.card; c.fillRect(0, 0, 874, 528);
  c.fillStyle = 'rgba(255,255,255,.055)'; c.fillRect(0, 0, 128, 44); line(c, 0, 44, 874, 44); tx(c, 'Hero.tsx', 22, 23, 16, C.fg, { w: 600 }); tx(c, 'Button.tsx', 150, 23, 16, C.dim, { w: 600 }); tx(c, 'theme.css', 262, 23, 16, C.dim, { w: 600 });
  const L = [[['export function ', K], ['Hero', F], ['() {', W]], [['  return', K], [' (', W]], [['    <', W], ['section', T], [' className=', W], ['"hero"', S], ['>', W]], [['      <', W], ['h1', T], ['>Ship it today.</', W], ['h1', T], ['>', W]], [['      <', W], ['Button', T], [' primary>', W], ['Dwonload', '#fff'], ['</', W], ['Button', T], ['>', W]], [['      <', W], ['Footnote', T], [' />', W]], [['    </', W], ['section', T], ['>', W]], [['  );', W]], [['}', W]]];
  const clean = fix > 2.5; if (clean) { L[4][3] = ['Download', '#fff']; fix = 0; typo = 0; } const lh = 45, y0 = 88, g = Math.min(1, fix * 1.0), ins = Math.max(0, fix - 1);           // fix 0→1 marks the old line, 1→2 inserts the new one
  L.forEach((p, i) => {
    let y = y0 + i * lh; if (i > 4) y += ins * lh;
    if (i === 4) { if (g > 0) { c.fillStyle = `rgba(255,110,100,${0.2 * g})`; c.fillRect(0, y - lh / 2, 874, lh); } }
    tx(c, String(i + 1), 52, y, 19, C.faint, { mono: true, align: 'right' }); c.textAlign = 'left'; seg(c, p, 76, y, 22);
    if (i === 4 && fix < 0.02 && typo) { const cw = 13.25, x = 76 + 23 * cw; c.strokeStyle = '#ff6b5e'; c.lineWidth = 3; c.beginPath(); for (let k = 0; k <= 8 * cw; k += 2) c.lineTo(x + k, y + 16 + 2.6 * Math.sin(k * 0.75)); c.stroke(); }
  });
  if (ins > 0) { const y = y0 + 5 * lh; c.globalAlpha = ins; c.fillStyle = 'rgba(110,220,150,.22)'; c.fillRect(0, y - lh / 2, 874, lh); tx(c, '+', 40, y, 21, C.add, { mono: true }); seg(c, [['      <', W], ['Button', T], [' primary>', W], ['Download', '#fff'], ['</', W], ['Button', T], ['>', W]], 76, y, 22); c.globalAlpha = 1; }
  winbar(c, 874, 'Editor', chrome);
};

/* ── agent chat ── */
export const drawChat = (c, { type = 0, say = 0, chips = 0, chrome = 0, idle = 0 }) => {
  c.fillStyle = C.card; c.fillRect(0, 0, 442, 842);
  c.fillStyle = 'rgba(255,255,255,.075)'; c.beginPath(); c.roundRect(98, 10, 150, 60, 14); c.fill(); c.fillStyle = C.card; c.fillRect(0, 58, 442, 20); tx(c, 'Chat', 34, 34, 17, C.dim, { w: 600 }); tx(c, 'Claude Code', 121, 34, 17, C.fg, { w: 700 }); tx(c, 'Codex', 276, 34, 17, C.dim, { w: 600 }); line(c, 0, 58, 442, 58);
  const msg = ['Fix the typo on the', 'Download button.'], full = msg.join('').length, n = Math.round(type * full);
  if (type > 0) { rr(c, 118, 84, 300, 84, 20, C.blue); tx(c, msg[0].slice(0, n), 138, 111, 22, '#fff', { w: 600 }); tx(c, msg[1].slice(0, Math.max(0, n - msg[0].length)), 138, 140, 22, '#fff', { w: 600 }); }
  if (say > 0) { rr(c, 24, 200, 36, 36, 11, '#D97757'); logo(c, 'claude', 31, 207, 22, '#fff'); tx(c, 'Claude', 72, 218, 18, C.dim, { w: 600 }); tx(c, 'Found it. Swapping two letters.'.slice(0, Math.round(say * 32)), 24, 264, 21, C.fg); }
  [['Read', 'Hero.tsx'], ['Edit', 'Hero.tsx'], ['Run', 'bun test']].forEach(([a, b], i) => { if (chips <= i) return; const y = 300 + i * 62; c.globalAlpha = Math.min(1, chips - i); rr(c, 24, y, 394, 50, 14, C.card2, C.bd); tx(c, a, 44, y + 26, 18, C.dim, { w: 600 }); tx(c, b, 102, y + 26, 18, C.fg, { mono: true }); icon(c, 'check', 380, y + 15, 22, C.add, 3); c.globalAlpha = 1; });
  rr(c, 18, 704, 406, 120, 22, C.card2, C.bd); tx(c, idle ? 'Ask for anything' : 'Ask for follow-up changes', 40, 738, 18, C.faint); rr(c, 32, 774, 132, 36, 12, 'rgba(255,255,255,.07)'); logo(c, 'claude', 42, 783, 18, '#D97757'); tx(c, 'Claude', 68, 792, 16, C.fg, { w: 600 }); dot(c, 394, 792, 19, C.blue); icon(c, 'up', 384, 782, 20, '#fff', 2.6);
  winbar(c, 442, 'Agent chat', chrome);
};

/* ── terminals ── */
const term = (c, x, y, w, h, title, rows, shown, size = 20, lh = 34) => {
  rr(c, x, y, w, h, 0, '#0e0e11'); c.fillStyle = C.card; c.fillRect(x, y, w, 42); line(c, x, y + 42, x + w, y + 42); tx(c, title, x + 20, y + 22, 16.5, '#c9c9cd', { w: 600 }); dot(c, x + w - 24, y + 21, 5, C.add);
  c.save(); c.beginPath(); c.rect(x, y + 42, w, h - 42); c.clip(); const max = Math.floor((h - 60) / lh), over = Math.max(0, shown - max);
  rows.forEach((r, i) => { if (shown <= i) return; c.globalAlpha = Math.min(1, (shown - i) * 2); seg(c, r, x + 20, y + 68 + (i - over) * lh, size); }); c.globalAlpha = 1; c.restore();
};
const D = C.faint, G = C.add, U = '#8fb8ff';
export const drawTerm = (c, { n = 1, chrome = 0 }) => { term(c, 0, 0, 874, 304, 'Terminal', [[['$ ', D], ['bun test', W]], [['✓ ', G], ['routes      ', W], ['12 passed', D]], [['✓ ', G], ['checkout    ', W], ['18 passed', D]], [['✓ ', G], ['hero/button ', W], ['12 passed', D]], [['  42 passed', G], ['  0 failed', D], ['   1.2s', D]]], n, 23, 42); winbar(c, 874, 'Terminal', chrome); };

/* ── browser: the site the button lives on ── */
export const drawBrowser = (c, { chrome = 0 }) => {
  c.fillStyle = C.card; c.fillRect(0, 0, 1580, 842); icon(c, 'back', 22, 18, 24, '#c9c9cd'); icon(c, 'fwd', 62, 18, 24, '#6d6d74'); rr(c, 108, 11, 1250, 38, 13, 'rgba(255,255,255,.06)'); tx(c, 'localhost:3000', 130, 31, 18, '#dcdce0', { mono: true }); tx(c, 'Capture', 1392, 31, 17, '#c9c9cd', { w: 600 }); tx(c, 'Tools', 1492, 31, 17, '#c9c9cd', { w: 600 });
  c.save(); c.beginPath(); c.roundRect(10, 60, 1560, 772, 14); c.clip(); c.fillStyle = '#FFF6E6'; c.fillRect(0, 60, 1580, 790);
  dot(c, 1240, 860, 420, C.blue); dot(c, 930, 960, 330, C.ink); dot(c, 1180, 300, 104, C.coral);
  tx(c, 'Storefront', 70, 116, 27, C.ink, { w: 700, ls: '-0.03em' }); ['Features', 'Docs', 'Pricing'].forEach((s, i) => tx(c, s, 1180 + i * 116, 116, 20, i ? C.ink : '#fff6', { w: 600 })); ['Features'].forEach((s) => tx(c, s, 1180, 116, 20, C.ink, { w: 600 }));
  tx(c, 'Ship it', 64, 300, 152, C.ink, { w: 700, ls: '-0.045em' }); tx(c, 'today.', 64, 440, 152, C.ink, { w: 700, ls: '-0.045em' });
  tx(c, 'The app you kept meaning to finish.', 72, 556, 27, '#3b3b44'); rr(c, 70, 618, 300, 87, 43.5, 'rgba(17,17,24,.09)'); c.restore();
  winbar(c, 1580, 'Browser', chrome);
};

/* ── git ── */
export const drawGit = (c, { done = 0, chrome = 0, msg = 1 }) => {
  c.fillStyle = C.bg; c.fillRect(0, 0, 1580, 842); c.fillStyle = C.card; c.fillRect(0, 0, 290, 842);
  tx(c, 'Source control', 26, 40, 17, C.dim, { w: 600 }); tx(c, 'storefront', 26, 70, 22, C.fg, { w: 700 }); ['Overview', 'Changes', 'Code review', 'Branches', 'History', 'Pull requests'].forEach((s, i) => { const y = 124 + i * 48; if (i === 1) rr(c, 14, y - 21, 262, 42, 14, 'rgba(255,255,255,.09)'); tx(c, s, 32, y, 19, i === 1 ? C.fg : '#b5b5ba', { w: i === 1 ? 600 : 500 }); });
  tx(c, 'Changes', 334, 78, 56, C.fg, { w: 700, ls: '-0.035em' }); tx(c, '1 file changed on main', 336, 126, 20, C.dim);
  rr(c, 334, 164, 430, 640, 20, C.card, C.bd); rr(c, 350, 182, 398, 54, 14, 'rgba(255,255,255,.07)'); tx(c, 'M', 372, 210, 19, '#ffd08a', { mono: true, w: 700 }); tx(c, 'src/Hero.tsx', 402, 210, 19, C.fg, { mono: true }); tx(c, '+1', 664, 210, 19, C.add, { mono: true }); tx(c, '−1', 704, 210, 19, C.del, { mono: true });
  rr(c, 350, 622, 398, 60, 16, 'rgba(255,255,255,.04)', C.bd); tx(c, 'Fix Download typo'.slice(0, Math.round(msg * 17)), 372, 653, 21, C.fg);
  rr(c, 350, 700, 398, 84, 42, done > 0.5 ? C.add : C.blue); tx(c, done > 0.5 ? 'Shipped' : 'Commit and push', 549, 743, 26, done > 0.5 ? '#0f1a13' : '#fff', { w: 700, align: 'center' });
  rr(c, 788, 164, 760, 640, 20, C.card, C.bd); tx(c, 'src/Hero.tsx', 816, 198, 19, C.dim, { mono: true });
  [['@@ -4,5 +4,5 @@', D], ['  <h1>Ship it today.</h1>', W], ['- <Button primary>Dwonload</Button>', '#ffc2bd', 'rgba(255,110,100,.16)'], ['+ <Button primary>Download</Button>', '#bdf0d2', 'rgba(110,220,150,.17)'], ['  <Footnote />', W], ['</section>', W]].forEach(([s, col, bg], i) => { const y = 262 + i * 60; if (bg) { c.fillStyle = bg; c.fillRect(789, y - 30, 758, 60); } tx(c, s, 816, y, 26, col, { mono: true }); });
  winbar(c, 1580, 'Git', chrome);
};

/* ── the other projects ── */
export const drawDock2 = (c, { n = 4 }) => {
  c.fillStyle = C.bg; c.fillRect(0, 0, 1580, 842);
  const A = [[['$ ', D], ['uvicorn app:main --reload', W]], [['INFO ', G], ['running on ', W], [':8000', U]], [['INFO ', G], ['startup complete', W]]], B = [[['$ ', D], ['python -m app.worker', W]], [['queue ', D], ['connected', W]]];
  const m = ['POST /tickets ', 'GET  /events/12 ', 'GET  /tickets/8841 ', 'POST /scan ', 'GET  /seats ']; for (let i = 0; i < 40; i++) { A.push([['INFO ', G], [m[i % 5], W], [i % 3 ? '200' : '201', G]]); B.push([['queue ', D], [['email.receipt ', 'pass.render ', 'seat.release '][i % 3], W], ['ok', G], [`  ${8 + (i * 37) % 90}ms`, D]]); }
  term(c, 0, 0, 784, 842, 'API', A, n, 27, 52); term(c, 796, 0, 784, 842, 'Worker', B, n - 1, 27, 52);
};
export const drawFigma = (c) => {
  c.fillStyle = '#26262b'; c.fillRect(0, 0, 1580, 842); c.fillStyle = C.card; c.fillRect(0, 0, 230, 842); logo(c, 'figma', 24, 24, 34); [70, 120, 90, 140, 80, 110, 130, 60, 100].forEach((w, i) => rr(c, 28 + (i % 3 ? 16 : 0), 96 + i * 38, w, 11, 6, i % 3 ? 'rgba(255,255,255,.12)' : 'rgba(255,255,255,.3)'));
  tx(c, 'Poster', 310, 62, 18, C.dim); c.fillStyle = C.ivory; c.fillRect(310, 82, 520, 690); c.strokeStyle = C.lilac; c.lineWidth = 4; c.strokeRect(310, 82, 520, 690); tx(c, 'Slow', 344, 170, 104, C.ink, { w: 700, ls: '-0.045em' }); tx(c, 'mornings.', 344, 266, 104, C.ink, { w: 700, ls: '-0.045em' });
  tx(c, 'Card', 910, 62, 18, C.dim); c.fillStyle = C.coral; c.fillRect(910, 82, 300, 300); tx(c, 'Palette', 910, 446, 18, C.dim); c.fillStyle = C.ivory; c.fillRect(910, 466, 610, 306); [C.lilac, C.blue, C.yellow, C.ink].forEach((k, i) => rr(c, 940 + i * 140, 496, 122, 246, 18, k));
};
export const drawTeam = (c, { p = 0 }) => {
  c.fillStyle = C.bg; c.fillRect(0, 0, 1580, 842);
  [['claude', '#D97757', '#fff', 'Write the tests'], ['codex', '#F3EFE9', '#111', 'Port the API to v2'], ['cursor', '#34343c', '#fff', 'Polish the empty states'], ['grok', '#F3EFE9', '#111', 'Fix the flaky build']].forEach(([l, bg, fg, s], i) => {
    const y = 26 + i * 200; rr(c, 30, y, 1520, 178, 26, C.card, C.bd); rr(c, 62, y + 41, 96, 96, 28, bg); logo(c, l, 84, y + 63, 52, fg); tx(c, s, 194, y + 66, 42, C.fg, { w: 700, ls: '-0.025em' });
    const v = Math.min(1, Math.max(0.03, p * [1.0, 0.8, 1.25, 0.65][i] + [0.3, 0.12, 0.2, 0.42][i])); rr(c, 196, y + 114, 1100, 16, 8, 'rgba(255,255,255,.09)'); rr(c, 196, y + 114, 1100 * v, 16, 8, v >= 1 ? C.add : C.yellow); tx(c, v >= 1 ? 'Done' : `${Math.round(v * 100)}%`, 1510, y + 122, 28, v >= 1 ? C.add : C.dim, { w: 600, align: 'right' });
  });
};
export const drawLogoFace = (name, bg, fg) => (c) => { c.fillStyle = bg; c.fillRect(0, 0, 200, 200); logo(c, name, 42, 42, 116, fg); };

/* ── Overmind: the prompt with its dotted light strip, and the run as a Git graph ── */
export const LANES = [['codex', 'Checkout', '#FF6A45'], ['cursor', 'Dashboard', '#B7A4FF'], ['grok', 'Search', '#4FC6A6'], ['opencode', 'Database', '#5B7BFF'], ['claude', 'Docs', '#FF9FCB'], ['codex', 'Tests', '#FFB02E']];
export const h2 = (x, y) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); };
export const drawOver = (c, { type = 0, f = 0, p = 0, m = 0, tw = 0 }) => {
  c.fillStyle = C.bg; c.fillRect(0, 0, 1580, 842); rr(c, 24, 22, 1532, 118, 34, '#1d1d23', 'rgba(255,255,255,.13)', 2);
  const s = '/overmind  Ship v2 of the shop', n = Math.round(type * s.length); c.font = `600 46px ${SANS}`; c.letterSpacing = '-0.02em'; c.textBaseline = 'middle'; c.textAlign = 'left'; const a = s.slice(0, Math.min(n, 9)), b = s.slice(9, n); c.fillStyle = '#B7A4FF'; c.fillText(a, 62, 83); const aw = c.measureText(a).width; c.fillStyle = C.fg; c.fillText(b, 62 + aw, 83);
  const on = Math.max(0, type - 0.3) / 0.7; for (let i = 0; i < 58; i++) for (let j = 0; j < 7; j++) { const x = 780 + i * 13, y = 45 + j * 12.2, u = i / 58, k = (0.18 + 0.82 * Math.pow(0.5 + 0.5 * Math.sin(u * 9 - tw * 5 + j * 0.35), 4) + (h2(i, j + Math.floor(tw * 6)) > 0.93 ? 0.6 : 0)) * on * Math.min(1, u * 4); c.fillStyle = `hsla(${(u * 300 + 250) % 360},95%,72%,${Math.min(1, k)})`; c.fillRect(x, y, 7, 7); }
  const X0 = 110, X1 = 330, X2 = 1240, X3 = 1450, Y0 = 504, ys = LANES.map((_, i) => 232 + i * 109); c.lineWidth = 9; c.lineCap = 'round';
  const curve = (x0, y0, x1, y1, q, col) => { if (q <= 0) return; c.strokeStyle = col; c.beginPath(); for (let i = 0; i <= 40 * q; i++) { const u = i / 40, e = u * u * (3 - 2 * u); c.lineTo(x0 + (x1 - x0) * u, y0 + (y1 - y0) * e); } c.stroke(); };
  if (type >= 1) LANES.forEach(([l, name, col], i) => {
    const y = ys[i], q = Math.min(1, Math.max(0, p * [1.15, 1.04, 1.35, 1.08, 1.25, 1][i])); curve(X0, Y0, X1, y, f, col); if (f < 1) return; c.strokeStyle = 'rgba(255,255,255,.08)'; c.beginPath(); c.moveTo(X1, y); c.lineTo(X2, y); c.stroke(); c.strokeStyle = col; c.beginPath(); c.moveTo(X1, y); c.lineTo(X1 + (X2 - X1) * q, y); c.stroke();
    for (let k = 1; k <= 4; k++) { const x = X1 + (X2 - X1) * k / 4.4; if (q > k / 4.4) { dot(c, x, y, 12, col); dot(c, x, y, 5, C.bg); } }
    tx(c, name, X1 + 66, y - 36, 34, C.fg, { w: 700, ls: '-0.02em' }); logo(c, l, X1 + 16, y - 54, 34, '#fff'); if (q >= 1) tx(c, 'Done', X2 - 8, y - 34, 28, C.add, { w: 600, align: 'right' }); curve(X2, y, X3, Y0, m, col);
  });
  if (type >= 1) { dot(c, X0, Y0, 44, '#D97757'); logo(c, 'claude', X0 - 25, Y0 - 25, 50, '#fff'); } if (m >= 1) { dot(c, X3 + 24, Y0, 50, C.add); icon(c, 'check', X3 - 6, Y0 - 30, 60, '#0f1a13', 3.4); }
};

/* ── T3 Code, named in plain text only: its marks belong to T3 Tools ── */
const TH3 = [['Port the API to v2', '#5B7BFF'], ['Fix the flaky build', '#FFB02E'], ['Write release notes', '#4FC6A6']], TT = [['Fix Download typo', C.add], ['Ship v2 of the shop', C.lilac], ['Polish empty states', C.coral]];
const row = (c, x, y, w, h, s, col, fs, fg, bg, a = 1) => { if (a <= 0) return; c.globalAlpha = Math.min(1, a); rr(c, x, y, w, h, h * 0.28, bg); dot(c, x + h * 0.5, y + h / 2, fs * 0.24, col); tx(c, s, x + h * 0.86, y + h / 2 + 1, fs, fg, { w: 600, ls: '-0.02em' }); c.globalAlpha = 1; };
export const drawRemote = (c, { p = 0, b = 0 }) => {
  c.fillStyle = C.bg; c.fillRect(0, 0, 1580, 842); c.fillStyle = C.card; c.fillRect(0, 0, 720, 842);
  tx(c, 'This Mac', 40, 54, 38, C.dim, { w: 600 }); TT.forEach(([s, k], i) => row(c, 28, 90 + i * 96, 664, 84, s, k, 40, C.fg, i ? 'rgba(255,255,255,.04)' : 'rgba(255,255,255,.1)'));
  if (p > 0) { c.globalAlpha = Math.min(1, p * 3); tx(c, 'Studio PC', 40, 432, 38, C.dim, { w: 600 }); rr(c, 232, 404, 176, 54, 27, 'rgba(143,224,200,.18)'); tx(c, 'T3 Code', 320, 432, 32, '#8FE0C8', { w: 700, align: 'center' }); c.globalAlpha = 1; TH3.forEach(([s, k], i) => { const a = p * 4 - 1 - i; row(c, 28 + (1 - Math.min(1, Math.max(0, a))) * 60, 470 + i * 96, 664, 84, s, k, 40, C.fg, 'rgba(143,224,200,.1)', a); }); }
  rr(c, 1010, 60, 520, 96, 30, C.blue); tx(c, 'How is the port going?', 1040, 109, 40, '#fff', { w: 600 }); if (b > 0) { c.globalAlpha = Math.min(1, b * 2); rr(c, 770, 208, 66, 66, 20, '#F3EFE9'); logo(c, 'codex', 783, 221, 40, '#111'); tx(c, 'Codex on Studio PC', 856, 242, 34, C.dim, { w: 600 }); tx(c, 'Endpoints are moved. Tests are green.'.slice(0, Math.round(b * 38)), 770, 330, 42, C.fg); c.globalAlpha = 1; }
  rr(c, 770, 690, 760, 116, 34, C.card2, C.bd); tx(c, 'Ask for follow-up changes', 806, 748, 36, C.faint);
};
export const drawT3 = (c, { live = 0 }) => {
  c.fillStyle = '#FBFAF7'; c.fillRect(0, 0, 660, 460); c.fillStyle = '#EFECE5'; c.fillRect(0, 0, 660, 84); tx(c, 'T3 Code', 30, 44, 42, C.ink, { w: 700, ls: '-0.03em' }); tx(c, 'Studio PC', 560, 44, 27, '#77747c', { w: 600, align: 'right' }); dot(c, 612, 43, 11, live > 0.5 ? '#25B26B' : '#c9c5bd');
  TH3.forEach(([s, k], i) => row(c, 24, 106 + i * 112, 612, 96, s, k, 40, C.ink, i ? '#F1EEE7' : '#E5E1D8'));
};
export const drawPhone = (c, { p = 0 }) => {
  c.fillStyle = '#FBFAF7'; c.fillRect(0, 0, 250, 510); rr(c, 88, 14, 74, 18, 9, C.ink); tx(c, 'T3 Code Mobile', 125, 66, 25, C.ink, { w: 700, align: 'center', ls: '-0.03em' });
  if (p <= 0) { rr(c, 60, 160, 130, 130, 16, '#EAE6DD'); for (let i = 0; i < 9; i++) for (let j = 0; j < 9; j++) if (h2(i + 3, j + 5) > 0.5 || (i < 3 && j < 3) || (i > 5 && j < 3) || (i < 3 && j > 5)) { c.fillStyle = C.ink; c.fillRect(74 + i * 11.4, 174 + j * 11.4, 11, 11); } tx(c, 'Scan to pair', 125, 326, 21, '#77747c', { w: 600, align: 'center' }); return; }
  tx(c, 'Tabs on MacBook', 18, 116, 21, '#77747c', { w: 600 }); TT.forEach(([s, k], i) => row(c, 12, 138 + i * 66, 226, 56, s, k, 20.5, C.ink, i ? '#F1EEE7' : '#DCE2FF', p * 4 - i)); if (p >= 1) { rr(c, 12, 430, 226, 54, 27, C.blue); tx(c, 'Approve', 125, 458, 23, '#fff', { w: 700, align: 'center' }); }
};
