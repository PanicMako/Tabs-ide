// "One typo." A Tabs trailer. Every frame is a pure function of time: render(t, samples).
// Each frame averages many sub-frames with a jittered sun, sky, lens, pixel and shutter, which gives
// soft contact shadows, ambient occlusion, miniature depth of field and real motion blur in plain WebGL.
import * as THREE from './vendor/three.module.min.js';
import { TOOLSET, drawForm, HEB, SER } from './tools.js';
import { HOOKS, buildHook } from './hooks.js';
import { SVGLoader } from './vendor/SVGLoader.js';
import { C, SANS, Screen, loadLogos, drawWindow, drawShell, drawTab, drawPlus, drawCapsule, layTools, TW, TH, FL, STRIP, SHELL, UIH, drawTree, drawEditor, drawChat, drawTerm, drawBrowser, drawGit, drawDock2, drawFigma, drawLogoFace, drawOver, drawRemote, drawT3, drawPhone, LANES, MONO, tx, rr, line, dot, h2, icon, logo } from './screens.js';

// ?hook=1..5 swaps the first 29.5 s for another opening (hooks.js). J is where the shared film starts.
const HK = HOOKS[new URLSearchParams(location.search).get('hook')] || null, J = 29.5;
export const DURATION = HK ? HK.D + 77 - J : 77;
// Three clocks. Z is film time. The 16 s tool tour runs on Z; everything after it runs on T, 16 s behind.
const TOUR = 16, ZH = 29.2, clockZ = (Z) => (Z < ZH ? Z : Z < ZH + TOUR ? ZH : Z - TOUR);
// Overmind and T3 Code are a 12.5 s insert: the scenes around it keep their own clock (t), the insert runs on film time (T).
const INS = 12.5, HOLD = 35.3, clock = (T) => (T < HOLD ? T : T < HOLD + INS ? HOLD : T - INS);
const W = 1920, H = 1080, V3 = (x, y, z) => new THREE.Vector3(x, y, z), rad = Math.PI / 180;
const sat = (x) => Math.min(1, Math.max(0, x)), mix = (a, b, p) => a + (b - a) * p;
const io = (p) => (p < 0.5 ? 8 * p ** 4 : 1 - 8 * (1 - p) ** 4), io3 = (p) => (p < 0.5 ? 4 * p ** 3 : 1 - 4 * (1 - p) ** 3), out = (p) => 1 - (1 - p) ** 4, inn = (p) => p ** 3, sine = (p) => 0.5 - 0.5 * Math.cos(Math.PI * p), lin = (p) => p;
const outBack = (p) => 1 + 2.1 * (p - 1) ** 3 + 1.1 * (p - 1) ** 2;
const sg = (t, a, b, e = io) => e(sat((t - a) / (b - a)));
const settle = (dt, amp = 0.16, k = 9, w = 20) => (dt < 0 ? 0 : amp * Math.min(1, dt / 0.045) * Math.exp(-k * dt) * Math.cos(w * dt));   // landing squash

/* ── renderer, lights, materials ── */
const canvas = document.getElementById('c');
const R = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
R.setPixelRatio(1); R.setSize(W, H, false); R.shadowMap.enabled = true; R.shadowMap.type = THREE.PCFSoftShadowMap; R.toneMapping = THREE.NoToneMapping; R.autoClear = false; R.getContext().getExtension('EXT_float_blend');
const scene = new THREE.Scene(), cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 400);
const lin3 = (hex) => new THREE.Color(hex);
const U = { bgA: { value: lin3('#EFE9DD') }, bgB: { value: lin3('#EFE9DD') }, wc: { value: new THREE.Vector2(W / 2, H / 2) }, wr: { value: 0 }, fd: { value: -4.3 } };
const BGF = `uniform vec3 bgA; uniform vec3 bgB; uniform vec2 wc; uniform float wr; uniform float fd;
  vec3 bgc(){ float d = distance(gl_FragCoord.xy, wc); return mix(bgA, bgB, 1. - smoothstep(wr-1.5, wr+1.5, d)); }`;
function fogged(m, radial) {
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, U);
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWp;').replace('#include <project_vertex>', '#include <project_vertex>\nvWp = (modelMatrix * vec4(transformed, 1.)).xyz;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vWp;\n' + BGF).replace('#include <opaque_fragment>', '#include <opaque_fragment>\n' + (radial ? 'gl_FragColor.rgb = mix(gl_FragColor.rgb, bgc(), smoothstep(9., 27., length(vWp.xz*vec2(.8,1.))));' : 'gl_FragColor.rgb = mix(bgc(), gl_FragColor.rgb, smoothstep(fd, -.12, vWp.y));'));
  }; m.customProgramCacheKey = () => (radial ? 'r' : 'f'); return m;
}
const mats = {};
const clay = (hex, rough = 0.62) => (mats[hex + rough] ??= fogged(new THREE.MeshStandardMaterial({ color: hex, roughness: rough, metalness: 0 })));
const bgQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms: U, depthTest: false, depthWrite: false, vertexShader: 'void main(){gl_Position=vec4(position.xy,1.,1.);}', fragmentShader: BGF + 'void main(){gl_FragColor=vec4(bgc(),1.);}' }));
bgQuad.frustumCulled = false; bgQuad.renderOrder = -10; scene.add(bgQuad);
const mkLight = (i, size) => { const l = new THREE.DirectionalLight('#fff', i); l.castShadow = true; l.shadow.mapSize.set(size, size); l.shadow.bias = -0.0004; l.shadow.normalBias = 0.035; l.shadow.camera.near = 1; l.shadow.camera.far = 260; scene.add(l, l.target); return l; };
const sun = mkLight(2.55, 2048), sky = mkLight(3.9, 1024); sun.color.set('#fff3e2'); sky.color.set('#eef2ff'); sky.shadow.radius = 5; sun.shadow.radius = 2;
const amb = new THREE.HemisphereLight('#ffffff', '#ffffff', 0.72); scene.add(amb);

/* ── geometry helpers ── */
const rrShape = (w, h, r, ox = -w / 2, oy = 0) => { const s = new THREE.Shape(); r = Math.min(r, w / 2 - 1e-3, h / 2 - 1e-3); s.moveTo(ox + r, oy); s.lineTo(ox + w - r, oy); s.absarc(ox + w - r, oy + r, r, -Math.PI / 2, 0); s.lineTo(ox + w, oy + h - r); s.absarc(ox + w - r, oy + h - r, r, 0, Math.PI / 2); s.lineTo(ox + r, oy + h); s.absarc(ox + r, oy + h - r, r, Math.PI / 2, Math.PI); s.lineTo(ox, oy + r); s.absarc(ox + r, oy + r, r, Math.PI, Math.PI * 1.5); return s; };
const mesh = (g, m, par) => { const o = new THREE.Mesh(g, m); o.castShadow = o.receiveShadow = true; par?.add(o); return o; };
const grp = (par) => { const g = new THREE.Group(); (par || scene).add(g); return g; };
function rbox(w, h, d, r, b = 0.05) { const s = rrShape(w - 2 * b, h - 2 * b, Math.max(r - b, 0.02), -w / 2 + b, b); const g = new THREE.ExtrudeGeometry(s, { depth: d - 2 * b, bevelEnabled: true, bevelSize: b, bevelThickness: b, bevelSegments: 5, curveSegments: 16 }); g.translate(0, 0, b - d); return g; } // bottom-centre origin, front face at z=0
const screens = [];
function slab(w, h, d, r, scr, par, body = '#26262c') {
  const g = grp(par); g.body = mesh(rbox(w, h, d, r, 0.045), clay(body), g);
  if (scr) {
    const sh = rrShape(w - 0.03, h - 0.03, r, -w / 2 + 0.015, 0.015), geo = new THREE.ShapeGeometry(sh, 16), p = geo.attributes.position, uv = geo.attributes.uv; for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / w + 0.5, p.getY(i) / h);
    const m = fogged(new THREE.MeshLambertMaterial({ map: scr.tex, emissiveMap: scr.tex, emissive: '#fff', emissiveIntensity: 0.9 })); m.color.setScalar(0.12); g.front = mesh(geo, m, g); g.front.position.z = 0.004; g.front.castShadow = false; g.scr = scr; screens.push(m);
  } return g;
}
const px = (x, y, w, h) => ({ w: w / 100, h: h / 100, x: (x + w / 2 - 800) / 100, y: (UIH - y - h) / 100 });

/* ── text and logo as solid objects ── */
const [glyphs] = await Promise.all([fetch('assets/glyphs.json').then((r) => r.json()), loadLogos(), ...[['400', 'Roman'], ['500', 'Medium'], ['600', 'SemiBold'], ['700', 'Bold']].map(async ([w, n]) => { const f = new FontFace('Overused Grotesk', `url(assets/fonts/OverusedGrotesk-${n}.woff2)`, { weight: w }); document.fonts.add(await f.load()); }), ...[[HEB, 'Hebdomadal', 'normal'], [SER.replace(/"/g, ''), 'InstrumentSerif-Italic', 'normal']].map(async ([n, u]) => { const f = new FontFace(n, `url(assets/fonts/${u}.woff2)`); document.fonts.add(await f.load()); })]);
const glyphGeo = {};
function glyph(ch, cap, depth, bevel = 0.018) {
  const k = ch + cap + depth; if (glyphGeo[k]) return glyphGeo[k]; const s = cap / glyphs.cap, sp = new THREE.ShapePath();
  for (const c of glyphs.g[ch].c) { const v = c.slice(1).map((n) => n * s); if (c[0] === 'M') sp.moveTo(...v); else if (c[0] === 'L') sp.lineTo(...v); else if (c[0] === 'Q') sp.quadraticCurveTo(...v); else if (c[0] === 'C') sp.bezierCurveTo(...v); }
  return (glyphGeo[k] = new THREE.ExtrudeGeometry(sp.toShapes(true), { depth, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 3, curveSegments: 10 }));
}
const adv = (ch, cap) => glyphs.g[ch].w * cap / glyphs.cap * 0.985;
const svgShapes = (d) => new SVGLoader().parse(`<svg xmlns="http://www.w3.org/2000/svg"><path fill-rule="evenodd" d="${d}"/></svg>`).paths.flatMap((p) => SVGLoader.createShapes(p));
const flipGeo = (shapes, s, cx, by, depth, bevel) => { const g = new THREE.ExtrudeGeometry(shapes, { depth: depth / s, bevelEnabled: true, bevelSize: bevel / s, bevelThickness: bevel / s, bevelSegments: 5, curveSegments: 14, bevelOffset: -bevel / s }); g.translate(-cx, -by, 0); g.rotateX(Math.PI); g.scale(s, s, s); g.computeVertexNormals(); g.translate(0, 0, depth / 2); return g; };

/* ── the mascot: the Tabs mark, extruded ── */
const S = 0.0064;
const MARK = 'M 61 8 C 39 8 21 26 21 48 L 21 168 C 21 205 48 230 83 230 L 180 230 C 195 230 205 242 205 257 L 205 331 C 205 358 225 378 253 378 L 360 378 C 375 378 385 366 385 351 L 385 330 C 385 317 375 312 365 310 C 353 308 347 300 347 285 L 347 224 C 347 193 325 171 297 171 L 216 171 C 201 171 191 161 191 146 L 191 48 C 191 25 172 8 149 8 Z';
const FOOT = 'M 60 251 L 185 251 L 185 318 C 185 353 165 379 132 379 L 26 379 C 12 379 2 367 2 354 L 2 306 C 2 275 26 251 60 251 Z';
const makeMascot = (color) => {
  const g = grp(), sq = grp(g), m = clay(color, 0.5), D = 0.78; g.sq = sq; g.main = mesh(flipGeo(svgShapes(MARK), S, 195, 379, D, 0.07), m, sq); g.foot = mesh(flipGeo(svgShapes(FOOT), S, 195, 379, D, 0.07), m, sq);
  g.eyes = [76.5, 137.5].map((x) => { const e = grp(sq); mesh(rbox(23 * S, 56 * S, 0.06, 12 * S, 0.012), clay('#F6F2EB', 0.4), e).position.y = -28 * S; e.position.set((x - 195) * S, (379 - 136) * S, D / 2 + 0.10); e.base = e.position.x; return e; }); return g;
};
const hero = makeMascot(C.blue); const HEAD = V3((106 - 195) * S, 371 * S, 0);

/* ── the button ── */
const BW = 5.2, BH = 1.5, btn = grp(), btnIn = grp(btn); { const b = mesh(rbox(BW, BH, 0.56, BH / 2, 0.11), clay(C.coral, 0.42), btnIn); b.position.set(0, -BH / 2, 0.28); }
const CAP = 0.56, lay = (word) => { let x = 0; const o = []; for (const ch of word) { o.push(x); x += adv(ch, CAP); } return o.map((v) => v - x / 2); };
const LT = 'Dwonload', la = lay('Dwonload'), lb = lay('Download'), order = [0, 2, 1, 3, 4, 5, 6, 7];
const letters = [...LT].map((ch) => mesh(glyph(ch, CAP, 0.13), clay('#FFF8EF', 0.45), btnIn));
const squig = (() => { const x0 = la[1] + 0.03, x1 = la[3] - 0.04, pts = []; for (let i = 0; i <= 60; i++) { const p = i / 60; pts.push(V3(mix(x0, x1, p), 0.05 * Math.sin(p * Math.PI * 2 * 5.5), 0)); } return mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 160, 0.033, 8), clay(C.ink, 0.5), btnIn); })();

/* ── little agents ── */
const mkAgent = (name, bg, fg) => { const g = grp(), sq = grp(g), s = new Screen(200, 200, 1, drawLogoFace(name, bg, fg)); s.set(); const b = slab(1.25, 1.2, 1.15, 0.34, s, sq, bg); b.position.set(0, 0.2, 0.575); b.front.material.emissiveIntensity = 0.12; b.front.material.color.setScalar(0.9); b.front.keep = true; screens.pop(); for (const x of [-0.3, 0.3]) { const f = mesh(rbox(0.3, 0.32, 0.42, 0.12, 0.05), clay(bg), sq); f.position.set(x, 0, 0.3); } g.sq = sq; return g; };
const AG = { claude: () => mkAgent('claude', '#D97757', '#FFF6EC'), codex: () => mkAgent('codex', '#F6F2EB', '#111118'), cursor: () => mkAgent('cursor', '#2b2b33', '#ffffff'), grok: () => mkAgent('grok', '#F6F2EB', '#111118'), opencode: () => mkAgent('opencode', '#2b2b33', '#ffffff') };
const A0 = [AG.claude(), AG.codex(), AG.cursor()], A1 = [AG.codex()], A2 = [AG.cursor()], LEAD = AG.claude(), CREW = LANES.map(([l]) => AG[l]()), RT = AG.codex(), PH = AG.claude();

/* ── pointer ── */
const pointer = (() => { const g = grp(), s = new THREE.Shape(); [[0, 0], [0, -1.5], [0.36, -1.17], [0.6, -1.72], [0.86, -1.6], [0.62, -1.07], [1.08, -1.04]].forEach(([x, y], i) => (i ? s.lineTo(x, y) : s.moveTo(x, y))); const mk = (dep, b, m, z) => { const q = mesh(new THREE.ExtrudeGeometry(s, { depth: dep, bevelEnabled: true, bevelSize: b, bevelThickness: 0.05, bevelSegments: 4, bevelOffset: 0 }), m, g); q.position.z = z; }; mk(0.14, 0.11, clay('#FFFDF8', 0.4), 0); mk(0.14, 0.015, clay(C.ink, 0.5), 0.09); return g; })();

/* ── one window. Projects are tabs in its strip; each has a stage that comes up when its tab is clicked ── */
const TOOLS = [['code', 'Code'], ['agents', 'Agents'], ['dock', 'Dock'], ['git', 'Git'], ['browser', 'Browser']];
const ROOM = [
  { name: 'storefront', gl: 'S', acc: '#4C6BFF', on: '#fff', grad: ['#C6D1FF', '#6F8CFF'], active: 'code', tools: TOOLS },
  { name: 'passes-api', gl: 'P', acc: C.coral, on: '#fff', grad: ['#FFC4AE', '#FF7F5C'], active: 'dock', tools: [...TOOLS, ['docs', 'API docs']] },
  { name: 'studio', gl: 'S', acc: C.lilac, on: C.ink, grad: ['#E4DBFF', '#AF99FF'], active: 'figma', tools: [...TOOLS, ['figma', 'Figma']] },
  { name: 'shop-v2', gl: 'V', acc: C.yellow, on: C.ink, grad: ['#FFE9A3', '#FFC62E'], active: 'agents', tools: TOOLS }];
const FLOOR = '#F3EEE4', PIL = 15, win = grp(), wp = {}, wparts = [], WZ = -3.4;
const addP = (list, o, x, y, z, yaw = 0, fz = 0) => { const p = { o, x, y, z, yaw, fz }; list.push(p); return p; };
{ const ws = new Screen(1600, UIH, 1.5, drawWindow); ws.set(); wp.win = addP(wparts, slab(16, UIH / 100, 0.5, 0.24, ws, win, '#1d1d22'), 0, 0, WZ);
  const ss = new Screen(1600, SHELL, 2, drawShell); ss.set(); const q = px(0, STRIP, 1600, SHELL); wp.shell = addP(wparts, slab(q.w, q.h, 0.26, 0.03, ss, win, '#1b1c21'), q.x, q.y, WZ + 0.2, 0, 0.012);
  const pc = new Screen(48, 48, 2, drawPlus); pc.set(); const g = px(0, 8, 48, 48); wp.plus = addP(wparts, slab(g.w, g.h, 0.1, 0.12, pc, win, '#0d0d0f'), 0, g.y, WZ + 0.05, 0, 0.012); }
const tabShape = (() => { const s = new THREE.Shape(), k = 0.01, w = TW, h = TH, r = 15, X = (v) => (v - w / 2 - FL) * k, Y = (v) => (h - v) * k; s.moveTo(X(0), Y(h)); s.lineTo(X(2 * FL + w), Y(h)); s.quadraticCurveTo(X(FL + w), Y(h), X(FL + w), Y(h - FL)); s.lineTo(X(FL + w), Y(r)); s.quadraticCurveTo(X(FL + w), Y(0), X(FL + w - r), Y(0)); s.lineTo(X(FL + r), Y(0)); s.quadraticCurveTo(X(FL), Y(0), X(FL), Y(r)); s.lineTo(X(FL), Y(h - FL)); s.quadraticCurveTo(X(FL), Y(h), X(0), Y(h)); return s; })();
ROOM.forEach((r, k) => {
  r.g = grp(); r.parts = []; const sc = new Screen(TW + 2 * FL, TH, 3, drawTab(r.name, r.acc, r.on, r.gl)); sc.set({ a: 0 });
  const o = grp(win), geo = new THREE.ShapeGeometry(tabShape, 12), p = geo.attributes.position, uv = geo.attributes.uv; for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / ((TW + 2 * FL) / 100) + 0.5, p.getY(i) / (TH / 100));
  o.body = mesh(new THREE.ExtrudeGeometry(tabShape, { depth: 0.3, bevelEnabled: false, curveSegments: 12 }), fogged(new THREE.MeshStandardMaterial({ color: '#0d0d0f', roughness: 0.6 })), o); o.body.position.z = -0.301;
  const m = fogged(new THREE.MeshLambertMaterial({ map: sc.tex, emissiveMap: sc.tex, emissive: '#fff' })); m.color.setScalar(0.12); const f = mesh(geo, m, o); f.castShadow = false; f.position.z = 0.003; screens.push(m);
  r.tab = addP(wparts, o, (18 + FL + TW / 2 + k * (TW + 10) - 800) / 100, (UIH - STRIP) / 100, WZ + 0.05, 0, 0.012); r.tab.sc = sc;
  r.lay = layTools(r.tools); const cs = new Screen(r.lay.w, 50, 2.4, drawCapsule(r.lay, ...r.grad)); const q = px(18, STRIP + 10, r.lay.w, 50); r.cap = addP(wparts, slab(q.w, q.h, 0.2, 0.249, cs, win, '#0a0a0b'), q.x, q.y, WZ + 0.38, 0, 0.02); r.cs = cs; r.tool = (id) => { const i = r.lay.items.find((v) => v.id === id); return [(18 + i.x + i.w / 2 - 800) / 100, q.y + 0.25]; }; r.slot = (id) => { const i = r.lay.items.find((v) => v.id === id); return i ? { x: i.x, w: i.w } : { x: 0, w: 0 }; };
});
const put = (r, rect, z, scr, { yaw = 0, fz = 0.01, d = 0.3, rad: rd = 0.18 } = {}) => { const q = px(...rect), g = slab(q.w, q.h, d, rd, scr, r.g); const p = { o: g, x: q.x, y: q.y, z, yaw, fz, s: 1, sc: scr }; r.parts.push(p); return p; };
const R0 = ROOM[0], sc = { tree: new Screen(244, 842, 2, drawTree), edit: new Screen(874, 528, 2.4, drawEditor), term: new Screen(874, 304, 2.4, drawTerm), chat: new Screen(442, 842, 2.4, drawChat), brow: new Screen(1580, 842, 2, drawBrowser), git: new Screen(1580, 842, 2, drawGit) };
const p0 = { tree: put(R0, [10, 142, 244, 842], -2.9, sc.tree), edit: put(R0, [264, 142, 874, 528], -2.75, sc.edit), term: put(R0, [264, 680, 874, 304], -1.7, sc.term), chat: put(R0, [1148, 142, 442, 842], -1.5, sc.chat, { yaw: -16 }), brow: put(R0, [10, 142, 1580, 842], 1.5, sc.brow, { d: 0.35 }), git: put(R0, [10, 142, 1580, 842], 2.2, sc.git, { d: 0.35 }) }; sc.tree.set();
const s1 = new Screen(1580, 842, 1.6, drawDock2), s2 = new Screen(1580, 842, 1.6, drawFigma), s3 = new Screen(1580, 842, 1.8, drawOver), s4 = new Screen(1580, 842, 1.8, drawRemote); s2.set();
put(ROOM[1], [10, 142, 1580, 842], -2.6, s1); put(ROOM[2], [10, 142, 1580, 842], -2.6, s2); const pOver = put(ROOM[3], [10, 142, 1580, 842], -2.6, s3), pRem = put(ROOM[3], [10, 142, 1580, 842], -2.6, s4);
const toys = grp(ROOM[2].g); { const ball = mesh(new THREE.SphereGeometry(1.15, 48, 32), clay(C.blue, 0.4), toys); ball.position.set(4.6, 1.15, 3.2); const cy = mesh(new THREE.CylinderGeometry(0.85, 0.85, 1.5, 48), clay(C.yellow, 0.5), toys); cy.position.set(1.7, 0.75, 5.0); const bx = mesh(rbox(1.7, 1.7, 1.7, 0.2, 0.08), clay(C.coral, 0.5), toys); bx.position.set(-1.4, 0, 3.4); bx.rotation.y = 0.5; toys.items = [ball, cy, bx]; }
const tix = grp(ROOM[1].g); [['#F6F2EB', -3.6, 4.9, 0.35], [C.coral, -2.0, 3.9, 0.2], [C.ink, 0.2, 4.6, 0.45]].forEach(([k, x, z, ry]) => { const g = grp(tix); g.position.set(x, 0, z); g.rotation.y = -ry; mesh(rbox(1.5, 2.1, 0.22, 0.2, 0.05), clay(k), g); mesh(rbox(1.0, 0.14, 0.05, 0.07, 0.015), clay(k === C.ink ? C.coral : C.ink), g).position.set(0, 1.55, 0.04); mesh(rbox(0.6, 0.6, 0.05, 0.1, 0.015), clay(k === C.ink ? '#F6F2EB' : C.ink), g).position.set(0, 0.4, 0.04); }); toys.k = 1;

// five floor tiles: first five separate pillars, later one floor
const er = [0.82, 0.57], ef = [0.57, -0.82], TILE = { E: [-8.7, 0.8, -4.15, 1.2], C: [0.8, 8.7, -4.15, 1.2], T: [-8.7, -2.6, 1.2, 7.45], B: [-2.6, 3.2, 1.2, 7.45], G: [3.2, 8.7, 1.2, 7.45] }, seq = ['E', 'C', 'T', 'B', 'G'];
const DEP = [0, 2.6, -2.2, 2.4, -1.2], HGT = [0, 1.3, -0.7, 1.0, 0.1], tiles = {};
seq.forEach((k, i) => { const [x0, x1, z0, z1] = TILE[k], w = x1 - x0, h = z1 - z0, o = grp(); const m = mesh(new THREE.ExtrudeGeometry(rrShape(w - 0.03, h - 0.03, 0.35, -w / 2 + 0.015, -h / 2 + 0.015), { depth: PIL, bevelEnabled: true, bevelSize: 0.07, bevelThickness: 0.07, bevelSegments: 4, bevelOffset: -0.07 }), clay(FLOOR), o); m.rotation.x = Math.PI / 2; m.position.y = -0.07; const c = V3((x0 + x1) / 2, 0, (z0 + z1) / 2); const u = (i - 2) * 11.2; tiles[k] = { o, c, w, h, e: V3(er[0] * u + ef[0] * DEP[i], HGT[i], er[1] * u + ef[1] * DEP[i]) }; });
const MERGE = { E: [10, 10.75], T: [10.05, 11.0], C: [10.15, 11.25], B: [10.2, 11.5], G: [10.3, 11.75] };
const tilePos = (k, t) => { const q = tiles[k], p = sg(t, ...MERGE[k], (x) => (x < 0.12 ? -0.02 * Math.sin(x / 0.12 * Math.PI) : inn((x - 0.12) / 0.88) * 0.55 + io3((x - 0.12) / 0.88) * 0.45)); return q.e.clone().lerp(q.c, p); };
const WIN0 = { edit: ['E', 0.8, 0.9], chat: ['C', 0.62, 0.9], term: ['T', 0.64, 0.9], brow: ['B', 0.345, 0.8], git: ['G', 0.33, 0.8] };

/* ── the tool tour: each tool is a stack of panels that drops from the toolbar like a blind, then lifts apart ── */
const HY = (UIH - 142) / 100, ZT = [['code', -9, 31.5], ['agents', 31.5, 33.5], ['dock', 33.5, 35.5], ['git', 35.5, 37.5], ['browser', 37.5, 41], ['figma', 41, 43.5], ['cli', 43.5, 45], ['code', 45, 999]];
const tour = Object.fromEntries(Object.entries(TOOLSET).map(([id, list]) => { const g = grp(R0.g); g.position.set(0, HY, 0); g.parts = list.map(([rect, lift, draw, tag], i) => { const q = px(...rect), sc = new Screen(rect[2], rect[3], i ? 2.2 : 1.8, draw); sc.set({ a: 0, n: 0 }); const o = slab(q.w, q.h, 0.14, i ? Math.min(0.36, q.h / 2 - 0.01) : 0.1, sc, g, '#0c0d10'); return { o, sc, lift, tag, x: q.x, y: q.y - HY, i }; }); return [id, g]; }));
const forms = [0, 1].map((k) => { const sc = new Screen(760, 500, 2.2, drawForm(k)); sc.set(); const o = slab(7.6, 5, 0.22, 0.4, sc, null, '#16171c'); o.sc = sc; return o; });
const ZF = [{ in: 39.35, a: [39.7, 39.95], b: [40.0, 40.4], press: 40.5, fly: 40.56, land: 40.9, id: 'figma' }, { in: 42.0, a: [42.35, 42.6], b: [42.66, 42.86], press: 43.0, fly: 43.05, land: 43.36, id: 'cli' }];
R0.lay = layTools([...TOOLS, ['figma', 'Figma'], ['cli', 'claude']]);
const mkCap = (n, w) => { const lay = { items: R0.lay.items.slice(0, n), w }, sc = new Screen(w, 50, 2.4, drawCapsule(lay, ...ROOM[0].grad)); sc.set({}); const q = px(18, STRIP + 10, w, 50), o = slab(q.w, q.h, 0.2, 0.249, sc, win, '#0a0a0b'); return { o, sc, x: q.x }; };
const capW = [5, 6, 7].map((n) => { const i = R0.lay.items[n - 1]; return i.x + i.w + 6; }), GROW = 9, caps = [0, 1].map((k) => ({ grow: Array.from({ length: GROW }, (_, j) => mkCap(5 + k, mix(capW[k], capW[k + 1], io3((j + 1) / GROW)))), full: mkCap(6 + k, capW[k + 1]) }));

/* ── Overmind on the stage: pads joined to the lead by coloured lines, bricks, and the shop they become ── */
const ovm = grp(), PAD = [[-5.0, 0.9], [-4.3, 3.9], [-1.7, 6.2], [2.7, 6.3], [5.7, 4.2], [6.5, 1.1]], HUB = [0.6, 3.1], BRK = 0.98;
const pads = PAD.map(([x, z], i) => { const g = grp(ovm); mesh(rbox(2.9, 0.26, 1.7, 0.12, 0.05), clay(LANES[i][2]), g).position.set(0, 0, 0.85); g.position.set(x, 0, z); return g; });
const lines = PAD.map(([x, z], i) => { const dx = x - HUB[0], dz = z - HUB[1], L = Math.hypot(dx, dz), g = grp(ovm); g.position.set(HUB[0], 0, HUB[1]); g.rotation.y = Math.atan2(-dz, dx); const b = mesh(new THREE.BoxGeometry(L, 0.07, 0.2), clay(LANES[i][2]), g); b.position.set(L / 2, 0.035, 0); return g; });
const bricks = LANES.flatMap(([, , col], i) => [0, 1, 2].map((j) => { const m = mesh(rbox(BRK, 0.62, BRK, 0.09, 0.045), clay(col), ovm); return { m, i, j, from: V3(PAD[i][0] + 0.72, 0.26 + j * 0.62, PAD[i][1] + BRK / 2), to: V3(HUB[0] + (i % 3 - 1) * 1.0, j * 0.62, HUB[1] + (i < 3 ? 0 : 1) * 1.0 + 0.0), k: j * 6 + i }; }));
const shop = grp(ovm); { for (let i = 0; i < 7; i++) { const a = mesh(rbox(0.5, 0.16, 1.5, 0.06, 0.03), clay(i % 2 ? '#F6F2EB' : C.coral), shop); a.position.set((i - 3) * 0.5, -0.06, 2.72); a.rotation.x = 0.36; } mesh(rbox(3.5, 0.24, 2.2, 0.1, 0.05), clay(C.ink), shop).position.set(0, 0.02, 2.05); const sg_ = grp(shop); mesh(rbox(2.0, 1.15, 0.3, 0.3, 0.06), clay(C.blue), sg_); let x = -0.62; for (const ch of 'v2') { const g = mesh(glyph(ch, 0.62, 0.1), clay('#FFF8EF', 0.45), sg_); g.position.set(x, 0.29, 0.01); x += adv(ch, 0.62) + 0.02; } sg_.position.set(0, 0.24, 1.9); const door = mesh(rbox(0.86, 1.25, 0.12, 0.2, 0.03), clay('#F6F2EB'), shop); door.position.set(0, -1.86, 2.06); }
/* ── the T3 Code machine and the phone, on pillars of their own, and the stepping stones that reach them ── */
const pillar = (w, h, par) => { const m = mesh(new THREE.ExtrudeGeometry(rrShape(w, h, 0.4, -w / 2, -h / 2), { depth: PIL, bevelEnabled: true, bevelSize: 0.07, bevelThickness: 0.07, bevelSegments: 4, bevelOffset: -0.07 }), clay(FLOOR), par); m.rotation.x = Math.PI / 2; m.position.y = -0.07; return m; };
const pc = grp(), ph = grp(), sT3 = new Screen(660, 460, 2.4, drawT3), sPh = new Screen(250, 510, 4, drawPhone); const PCP = V3(19.0, 0, -0.9), PHP = V3(14.9, 0, 9.4);
{ pillar(9.4, 6.4, pc); const s = slab(6.6, 4.6, 0.34, 0.22, sT3, pc, '#D9D5CC'); s.position.set(-0.7, 0.55, -1.3); mesh(rbox(1.6, 0.6, 1.2, 0.12, 0.05), clay('#D9D5CC'), pc).position.set(-0.7, 0, -1.0); const t = mesh(rbox(1.3, 3.1, 2.5, 0.2, 0.07), clay('#2b2b33'), pc); t.position.set(3.55, 0, -0.1); const led = mesh(rbox(0.7, 0.1, 0.05, 0.05, 0.01), clay('#4FC6A6'), pc); led.position.set(3.55, 2.6, -0.06); }
{ pillar(5.2, 4.8, ph); const s = slab(2.6, 5.3, 0.3, 0.42, sPh, ph, '#1d1d22'); s.position.set(-0.55, 0.12, -0.6); s.rotation.y = -8 * rad; }
const STONES = [[10.0, 1.0, 44.0], [11.75, 0.6, 44.25], [13.4, 0.2, 44.5], [10.0, 6.4, 46.0], [11.25, 8.2, 46.25, 1.1]].map(([x, z, T, w = 1.3]) => { const g = grp(); const m = mesh(new THREE.ExtrudeGeometry(rrShape(w, 1.6, 0.25, -w / 2, -0.8), { depth: 0.5, bevelEnabled: true, bevelSize: 0.05, bevelThickness: 0.05, bevelSegments: 4, bevelOffset: -0.05 }), clay(C.coral), g); m.rotation.x = Math.PI / 2; m.position.y = -0.05; g.position.set(x, 0, z); g.T = T; return g; });

/* ── the end card set ── */
const endSet = grp(); const endFloor = mesh(new THREE.PlaneGeometry(160, 160), fogged(new THREE.MeshStandardMaterial({ color: '#F3EDE1', roughness: 0.9 }), true), endSet); endFloor.rotation.x = -Math.PI / 2; endFloor.castShadow = false;
const TS = 0.0325, TABS = 'M 0 1 H 94 V 17 H 60 V 80 H 38 V 17 H 0 Z|M 82 80 L 118.5 1 H 150 L 185 80 H 160 L 152 62 H 112 L 103 80 Z M 120 48 H 144 L 132.5 19 Z|M 192 1 H 248 C 274 1 284 11 284 24 C 284 35 279 41 269 44 C 283 46 289 55 289 65 C 289 78 279 80 252 80 H 192 Z M 212 17 V 34 H 249 C 258 34 261 31 261 26 C 261 20 256 17 249 17 Z M 212 47 V 65 H 251 C 261 65 265 62 265 56 C 265 50 261 47 251 47 Z|M 384 26 H 362 V 22 C 362 17 356 15 346 15 H 328 C 314 15 310 18 310 23 C 310 29 317 31 330 33 L 355 37 C 379 40 386 48 386 62 C 386 76 373 81 349 81 H 324 C 300 81 290 75 290 57 H 313 C 313 64 318 66 330 66 H 348 C 362 66 365 63 365 58 C 365 52 358 50 345 48 L 320 44 C 298 41 291 34 291 23 C 291 7 304 0 330 0 H 350 C 372 0 384 6 384 21 Z'.split('|');
const word = TABS.map((d) => mesh(flipGeo(svgShapes(d), TS, 0, 80.6, 1.0, 0.06), clay(C.ink, 0.5), endSet)); word.forEach((m) => { m.position.x = -3.7; });

/* ── motion helpers ── */
function hopper(t, L) {   // landings: {t, p, a: air time, h: height, yaw}
  let i = 0; while (i + 1 < L.length && t >= L[i + 1].t - L[i + 1].a) i++;
  const c = L[i], pr = L[i - 1]; let pos, sy = 1, yaw = c.yaw ?? 0, air = 0;
  if (pr && t < c.t) { const p = (t - (c.t - c.a)) / c.a; pos = V3(...pr.p).lerp(V3(...c.p), sine(p) * 0.35 + p * 0.65); pos.y += 4 * c.h * p * (1 - p); sy = 1 + 0.13 * Math.sin(p * Math.PI); yaw = mix(pr.yaw ?? 0, yaw, io3(p)); air = p; }
  else { pos = V3(...c.p); if (i > 0) sy = 1 - settle(t - c.t, 0.2, 8.5, 17); }
  const n = L[i + 1]; if (n && t < n.t - n.a) { const q = sat((t - (n.t - n.a - 0.2)) / 0.2); sy *= 1 - 0.17 * Math.sin(q * Math.PI); }
  return { pos, sy, yaw, air, vy: air ? 1 - 2 * air : 0 };
}
const moves = (t, base, list) => { const o = { ...base }, cur = { ...base }; for (const [a, b, to, e] of list) { const p = sg(t, a, b, e || io3); for (const k in to) { const v = typeof to[k] === 'function' ? to[k](t) : to[k]; o[k] += (v - cur[k]) * p; cur[k] = v; } } return o; };
const pose = (o, h, s = 1) => { o.position.copy(h.pos); o.rotation.y = h.yaw * rad; const v = 1 / Math.sqrt(h.sy); o.sq.scale.set(v, h.sy, v); o.scale.setScalar(s); };
const at = (k, x = 0, z = 0, y = 0) => { const e = tiles[k].e; return [e.x + x, e.y + y, e.z + z]; };

/* ── camera ── */
const camTo = (v, y = 0) => ({ x: v[0], y: v[1] + y, z: v[2] });
const camBase = { ...camTo(at('E', 0.1, 2.0), 1.12), yaw: -13, pitch: 9, size: 5.1, ap: 0.024 };
const camMoves = [
  [1.9, 3.25, { ...camTo(at('E', 1.2, 0), 0.8), yaw: -35, pitch: 29, size: 13.5, ap: 0.018 }],
  [3.35, 4.2, camTo(at('C'), 0.9)], [4.4, 5.15, camTo(at('T'), 0.9)], [5.15, 5.9, camTo(at('B'), 0.9)], [5.9, 6.75, { ...camTo(at('G', 1.2, 0), 0.2), size: 14.5 }],
  [6.95, 7.9, { y: -1.2 }, sine], [7.9, 8.9, { ...camTo(at('G', 0.6, 0.6), 0.7), size: 9.5 }], [8.9, 10.0, { size: 9 }, lin],
  [9.85, 11.7, { x: -3.4, y: 2.45, z: -1.3, size: 22.4, pitch: 31, yaw: -38 }], [11.6, 15.9, { yaw: -31, size: 20.6, pitch: 27 }, sine],
  [15.6, 16.9, { x: -1.8, y: 2.75, z: -0.2, size: 19.2, yaw: -27, pitch: 23 }], [16.9, 19, { yaw: -24, size: 18.4 }, sine],
  [18.95, 20.0, { x: -1.55, y: 2.75, z: 1.9, size: 10.8, yaw: -19, pitch: 17 }], [20, 21.8, { size: 10.1, yaw: -16 }, sine],
  [21.55, 22.45, { x: -1.5, y: 1.05, z: -1.2, size: 8.2, yaw: -30, pitch: 21 }], [22.45, 23.8, { size: 7.8, yaw: -27 }, sine],
  [23.65, 24.55, { x: -2.4, y: 3.2, z: 0.6, size: 19, yaw: -27, pitch: 21 }], [25.05, 26.1, { x: -3.5, y: 2.55, z: 1.6, size: 12.8, yaw: -20, pitch: 15 }], [26.4, 27.3, { x: -2.4, y: 3.1, z: 0.6, size: 19, yaw: -25, pitch: 20 }],
  [29.2, 30.0, { x: -3.55, y: 9.75, z: -3, size: 5.4, yaw: -15, pitch: 9, ap: 0.02 }], [30.0, 31.0, { x: -2.6, size: 5.9, yaw: -11 }, sine],
  [31.12, 32.3, { x: -2.7, y: 2.8, z: -1, size: 20.6, yaw: -30, pitch: 25, ap: 0.016 }], [32.3, 36.0, { yaw: -23, size: 19.4, pitch: 23 }, lin],
  [36.05, 37.95, { x: 0, y: 4.86, z: 0, size: 14.5, yaw: 0, pitch: 0, ap: 0 }, io],
  [42.0, 43.5, { x: 0.05, y: 0.35, z: 0.8, size: 16.6, yaw: -17, pitch: 19, ap: 0.003 }], [43.3, 48.5, { yaw: -11, size: 16.0, pitch: 17.5 }, sine],
];

/* ── worlds: colour floods out from a point ── */
const WORLD = [[-9, '#EFE9DD'], [12.0, C.blue, [0.40, 0.70], 0.8], [31.5, C.coral, [0.42, 0.62], 0.75], [33.0, C.lilac, [0.46, 0.84], 0.75], [34.5, C.yellow, [0.52, 0.86], 0.75], [36.0, '#EFE9DD', [0.3, 0.8], 0.9], [38.75, C.coral, [0.32, 0.86], 0.6], [39.75, C.lilac, [0.44, 0.86], 0.6], [40.75, '#EFE9DD', [0.2, 0.86], 0.6]].flatMap((w) => (w[0] >= 36 ? (w[0] === 36 ? [[42.5, '#8FE0C8', [0.5, 0.6], 0.85]] : []).concat([[w[0] + INS, ...w.slice(1)]]) : [w])).map((w) => (w[0] >= ZH ? [w[0] + TOUR, ...w.slice(1)] : w)); WORLD.push([29.55, '#BFCDFF', [0.5, 0.55], 0.8], [45.0, C.blue, [0.22, 0.8], 0.75]); WORLD.sort((a, b) => a[0] - b[0]); if (HK) WORLD.splice(0, WORLD.findIndex((w) => w[0] >= J), [-9, HK.world.at(-1)[1]]);

/* ── keys: who presses what, when ── */
const CUR = { brow: R0.tool('browser'), git: R0.tool('git') };
const heroPath = [
  { t: 0, p: at('E', 0.3, 0.9), yaw: -16 }, { t: 4.0, p: at('C', 0.1, 1.1), a: 0.62, h: 3.4, yaw: -26 }, { t: 5.0, p: at('T', 0, 1.1), a: 0.55, h: 2.6, yaw: -26 }, { t: 5.75, p: at('B', 0, 1.1), a: 0.5, h: 2.8, yaw: -26 }, { t: 6.5, p: at('G', 0, 1.2), a: 0.5, h: 2.6, yaw: -26 }];
const gLocal = V3(...at('G', 0, 1.2)).sub(tiles.G.e);
const heroRoom = [{ t: 0, p: [tiles.G.c.x + gLocal.x, 0, tiles.G.c.z + gLocal.z], yaw: -26 }, { t: 13.5, p: [1.2, 0, 5.0], a: 0.5, h: 1.6, yaw: -24 }, { t: 14.25, p: [-3.6, 0, 4.7], a: 0.5, h: 1.6, yaw: -20 }, { t: 17.0, p: [-3.6, 0, 4.7], a: 0.36, h: 0.45, yaw: -4 }, { t: 21.0, p: [-3.6, 0, 4.7], a: 0.4, h: 0.9, yaw: -6 }, { t: 23.75, p: [-3.6, 0, 4.7], a: 0.36, h: 0.6, yaw: -20 }, { t: 25.0, p: [-0.5, 0, 5.7], a: 0.46, h: 1.3, yaw: -52 }, { t: 26.0, p: [-0.5, 0, 5.7], a: 0.38, h: 0.8, yaw: -52 }, { t: 28.75, p: [-0.5, 0, 5.7], a: 0.4, h: 1.1, yaw: -24 }];
const heroTop = [{ t: 0, p: [-7.25, 0, 3.4], yaw: -30 }, { t: 37.75, p: [5.6, 9.94, 0.1], a: 0.95, h: 5.5, yaw: 0 }];

/* ── update the whole world for time t ── */
const clr = {}; const setPart = (p, f, o = {}) => { p.o.position.set(p.x, p.y, mix(p.z, p.fz, f)); p.o.rotation.y = p.yaw * rad * (1 - f); p.o.scale.setScalar(1); p.o.visible = true; };
const ACT = [[-9, 31.5, 0], [31.5, 33, 1], [33, 34.5, 2], [34.5, 36, 3], [36, 38.75, 0], [38.75, 39.75, 1], [39.75, 40.75, 2], [40.75, 999, 0]], TABON = new THREE.Color('#1b1c22'), actAt = (t) => ACT.find((v) => t >= v[0] && t < v[1])[2];
const CAMX = [[34.6, 36.0, { x: 1.2, y: -0.15, z: 0.4, size: -0.3, yaw: 1, pitch: 2 }], [36.0, 41.4, { yaw: 8, size: -1.4, x: 1.6 }, sine], [42.35, 43.75, { x: 10.6, y: -0.8, z: 3.4, size: 2.6, yaw: -1, pitch: 3, ap: -0.011 }], [43.75, 47.6, { yaw: 3.5, size: 1.5 }, sine], [47.55, 48.85, { x: 0, y: 0, z: 0, size: 0, yaw: 0, pitch: 0, ap: 0 }]];
let camState; const DARK = new THREE.Color('#1d1d22');
const camTour = [[29.6, 37, { yaw: 2 }, sine], [37, 45, { yaw: 17 }, sine], [39.2, 40.0, { size: 13.8 }], [40.6, 41.4, { size: 14.3 }], [42.0, 42.6, { size: 13.8 }], [43.1, 43.8, { size: 14.3 }]];
function update(Z) {
  const T = clockZ(Z), t = clock(T), tf = (HK ? 1 : sg(Z, 28.95, 30.05, io)) * (1 - sg(Z, 45.1, 45.95, io)), onTour = Z > 29 && Z < 46;
  const flat = Math.max(sg(t, 36.4, 37.95, io), tf), exploded = t < 12;
  camState = moves(t, camBase, camMoves); { const o = moves(T, { x: 0, y: 0, z: 0, size: 0, yaw: 0, pitch: 0, ap: 0 }, CAMX); for (const k in o) camState[k] += o[k]; }
  if (onTour || Z > 28.5 && Z < 46.2) { const c = moves(Z, { x: 0, y: 4.9, z: 0, size: 14.3, yaw: -20, pitch: 6.5, ap: 0.001 }, camTour), w = (HK ? 1 : sg(Z, 28.6, 30.0)) * (1 - sg(Z, 45.1, 45.9)); for (const k in c) camState[k] = mix(camState[k], c[k], w); }
  camState.x += 0.0; if (t < 2.4) { camState.yaw += 1.4 * Math.sin(t * 0.9); }
  /* rooms */
  const fall = sg(t, 41.6, 42.35, inn) * 24, act = actAt(t), inRoom = t < 37.2;
  win.visible = t < 42.4; win.position.y = -fall; wparts.forEach((p) => setPart(p, flat));
  ROOM.forEach((r, k) => {
    let y = -11; for (const [a, b, kk] of ACT) { if (kk !== k || t < a) continue; if (inRoom) { const e = a < 0 ? 1 : outBackSoft(sat((t - a - 0.14) / 0.45)), x = b > 99 ? 0 : inn(sat((t - b) / 0.26)); if (t < b + 0.26) y = -11 * (1 - e) - 11 * x; } else if (t < b) y = 0; }
    r.off = y - fall; r.g.visible = y > -10.9 && t < 42.4; const c0 = ACT.find((v) => v[2] === k && t >= v[0] && t < v[1]), pop = !inRoom && c0 && c0[0] > 37 ? 0.975 + 0.025 * out(sat((t - c0[0]) / 0.28)) : 1;
    r.g.position.set(0, r.off + (1 - pop) * 4.2, 0); r.g.scale.setScalar(pop); r.parts.forEach((p) => setPart(p, flat));
    /* its tab in the strip */
    const born = k ? 29.5 + k * 0.5 : -1, g = sg(t, born, born + 0.3, out); r.born = g; let on = 0; for (const [a, b, kk] of ACT) if (kk === k) on += sg(t, a - 0.02, a + 0.16, out) * (1 - sg(t, b - 0.02, b + 0.12, out)); on = sat(on);
    r.tab.o.visible = g > 0.01; r.tab.o.scale.x = Math.max(0.01, g); r.tab.o.position.x = r.tab.x - (1 - g) * TW / 200; r.tab.o.position.z += (1 - flat) * 0.36 * on + flat * 0.01 * on; r.tab.sc.set({ a: +on.toFixed(2) }); r.tab.o.body.material.color.set('#0d0d0f').lerp(TABON, on);
    /* its toolbar */
    const [a, b] = ACT.find((v) => v[2] === k && t >= v[0] && t < v[1] + 0.12) || [0, 0, -1], live = b > 0, turn = live ? (a < 0 ? 0 : -(1 - sg(t, a + 0.1, a + 0.3, out)) * 90) + (b < 99 ? sg(t, b, b + 0.1, inn) * 90 : 0) : 90; r.cap.o.visible = live && Math.abs(turn) < 89; r.cap.o.rotation.x = turn * rad; r.cap.o.position.y += 0.25 * (1 - Math.cos(turn * rad)); r.cap.o.position.z += 0.0;
  });
  { let n = 0; for (const r of ROOM) n += r.born; wp.plus.o.position.x = (18 + FL + n * (TW + 10) + 40 - 800) / 100; for (const T of [30.0, 30.5, 31.0]) wp.plus.o.scale.multiplyScalar(1 - 0.16 * Math.exp(-(((t - T) / 0.07) ** 2))); }
  /* room 0: windows start on their own pillars */
  for (const k of seq) { const q = tiles[k]; q.o.position.copy(tilePos(k, t)); q.o.position.y -= flat * 15 + (t > 37.9 ? 99 : 0); q.o.visible = t < 38; }
  for (const id in WIN0) { const [k, s, off] = WIN0[id], p = p0[id], q = tiles[k], [a, b] = MERGE[k], m = sg(t, a + 0.35, b + 0.55, io3); if (m >= 1) continue; const tp = tilePos(k, t); p.o.position.set(mix(tp.x, p.x, m), mix(tp.y, p.y, m) + Math.sin(m * Math.PI) * 1.2, mix(tp.z - q.h / 2 + off, p.z, m)); p.o.scale.setScalar(mix(s, 1, m)); p.o.rotation.y = mix(0, p.yaw * rad, m); }
  const hide = sg(t, 11.0, 11.7, io3); if (t < 11.7) { for (const id of ['brow', 'git']) { p0[id].o.position.y = mix(tilePos(WIN0[id][0], t).y, -9.5, hide); p0[id].o.position.x = tilePos(WIN0[id][0], t).x; p0[id].o.position.z = tilePos(WIN0[id][0], t).z - tiles[WIN0[id][0]].h / 2 + WIN0[id][2]; p0[id].o.scale.setScalar(WIN0[id][1]); } }
  else { const bu = sg(t, 24.4, 25.1, outBackSoft) - sg(t, 26.85, 27.4, inn), gu = sg(t, 27.0, 27.65, outBackSoft) - sg(t, 28.65, 29.15, inn); p0.brow.o.position.y = p0.brow.y - (1 - bu) * 9.4; p0.git.o.position.y = p0.git.y - (1 - gu) * 9.4; p0.brow.o.visible = bu > 0.001; p0.git.o.visible = gu > 0.001; }
  const wr = sg(t, 10.9, 11.7, out); if (t < 12) { win.position.y = -10.4 * (1 - wr); p0.tree.o.position.y = p0.tree.y - 10 * (1 - sg(t, 11.1, 11.8, out)); win.visible = p0.tree.o.visible = t > 10.85; const cq = sg(t, 11.35, 11.8, out); R0.cap.o.scale.setScalar(Math.max(cq, 0.001)); wp.plus.o.visible = t > 12; }
  const td = sg(t, 11.45, 12.0, (p) => p * p); if (t < 14) { R0.tab.o.visible = t > 11.4; R0.tab.o.position.y = R0.tab.y + 9 * (1 - td) - win.position.y; if (t > 11.75) R0.tab.o.position.y = R0.tab.y + 9 * (1 - td); if (t > 12) R0.tab.o.scale.y = 1 - settle(t - 12, 0.4, 9, 22); }
  if (t > 12 && t < 13) { const k = settle(t - 12, 0.12, 8, 24); R0.g.position.y -= k; win.position.y -= k; for (const s of seq) tiles[s].o.position.y -= k; }
  /* screens */
  const chrome = 1 - sg(t, 11, 11.8);
  sc.edit.set({ fix: +(sg(t, 20.25, 20.45, out) + sg(t, 20.6, 20.9, out) + (t > 32 ? 1 : 0)).toFixed(2), chrome: +chrome.toFixed(2) });
  sc.term.set({ n: +(t < 12 ? 5 : t < 22 ? 1 : 1 + 4 * sat((t - 22.3) / 0.9)).toFixed(1), chrome: +chrome.toFixed(2) });
  sc.chat.set({ type: +(t < 12 ? 1 : sg(t, 16.05, 16.75, lin)).toFixed(2), say: +(t < 12 ? 1 : sg(t, 17.2, 18.1, lin)).toFixed(2), chips: +(t < 12 ? 2 : sg(t, 19.7, 19.9) + sg(t, 20.8, 21) + sg(t, 23.4, 23.6)).toFixed(2), chrome: +chrome.toFixed(2) });
  sc.brow.set({ chrome: +chrome.toFixed(2) }); sc.git.set({ chrome: +chrome.toFixed(2), msg: +(t < 12 ? 1 : sg(t, 27.4, 27.95, lin)).toFixed(2), done: t > 28.25 ? 1 : 0 });
  s1.set({ n: Math.floor(6 + Math.max(0, t - 29) * 3.5) }); s3.set({ type: +sg(T, 34.95, 35.85, lin).toFixed(3), f: +sg(T, 36.05, 36.7, io3).toFixed(3), p: +sg(T, 36.9, 39.5, lin).toFixed(3), m: +sg(T, 39.6, 40.7, io3).toFixed(3), tw: T > 34.6 && T < 43.2 ? +(Math.floor(T * 30) / 30).toFixed(3) : 0 });
  s4.set({ p: +sg(T, 44.6, 45.5, lin).toFixed(3), b: +sg(T, 45.4, 46.6, lin).toFixed(3) }); sT3.set({ live: T > 44.55 ? 1 : 0 }); sPh.set({ p: +sg(T, 46.4, 47.1, lin).toFixed(3) });
  { const a = sg(T, 42.45, 42.8, inn), b = outBackSoft(sat((T - 42.62) / 0.5)); pOver.o.position.y = pOver.y - 11 * a; pOver.o.visible = a < 1; pRem.o.position.y = pRem.y - 11 * (1 - b); pRem.o.visible = T > 42.6; }
  const SEL = [[-1, 'code'], [16, 'agents'], [19.3, 'code'], [22, 'dock'], [24.38, 'browser'], [27, 'git'], [29.0, 'code']]; { let i = SEL.length - 1; while (t < SEL[i][0]) i--; let n = R0.slot(SEL[i][1]), o = R0.slot(SEL[Math.max(0, i - 1)][1]), p = sg(t, SEL[i][0], SEL[i][0] + 0.26, io3); if (Z >= 31.5) { let j = ZT.length - 1; while (Z < ZT[j][1]) j--; n = R0.slot(ZT[j][0]); o = R0.slot(ZT[Math.max(0, j - 1)][0]); p = sg(Z, ZT[j][1], ZT[j][1] + 0.26, io3); }
    const sel = { x: +mix(o.x, n.x, p).toFixed(1), w: +mix(o.w, n.w, p).toFixed(1) }; R0.cs.set(sel); let press = 0; for (const ts of ZT) press = Math.max(press, Math.exp(-(((Z - ts[1]) / 0.07) ** 2)));
    let cur = null; ZF.forEach((f, k) => { if (Z >= f.fly + 0.04) cur = Z < f.land ? caps[k].grow[Math.min(GROW - 1, Math.floor((Z - f.fly - 0.04) / (f.land - f.fly - 0.04) * GROW))] : caps[k].full; }); for (const g of caps) for (const c of [...g.grow, g.full]) c.o.visible = false;
    if (cur) { const c = R0.cap.o, f = ZF.filter((v) => Z >= v.land).pop(), k = f ? settle(Z - f.land, 0.22, 9, 24) : 0; cur.sc.set(sel); cur.o.visible = c.visible; cur.o.position.set(cur.x, c.position.y, c.position.z); cur.o.rotation.copy(c.rotation); cur.o.scale.set(1, (1 - k) * (1 - 0.07 * press), 1); cur.o.position.y += 0.0175 * press; c.visible = false; } else if (onTour) { R0.cap.o.scale.y = 1 - 0.07 * press; R0.cap.o.position.y += 0.0175 * press; } } ROOM.slice(1).forEach((r) => r.cs.set(r.slot(r.active)));
  for (const ts of [24.38, 27.0]) R0.cap.o.position.z -= 0.12 * Math.exp(-(((t - ts) / 0.07) ** 2));
  for (const m of screens) { m.emissiveIntensity = mix(0.9, 1, flat); m.color.setScalar(mix(0.12, 0.0, flat)); }

  /* the tour */
  const blind = (a, b) => { const e = sat((Z - a - 0.13) / 0.52), dn = Math.abs(1 - outBackSoft(e)) * 90, up = 90 * inn(sat((Z - b) / 0.17)); return { on: Z > a + 0.13 && Z < b + 0.17, ang: -Math.max(dn, up) * rad }; };
  for (const [id, a, b] of ZT) { if (id === 'code') continue; const g = tour[id], q = blind(a, b); g.visible = q.on; if (!q.on) continue; g.rotation.x = q.ang; g.position.z = 0.03;
    const st = id === 'agents' ? { a: +sg(Z, 32.25, 33.05, lin).toFixed(2) } : id === 'dock' ? { n: +Math.max(0, (Z - 33.95) * 7.5).toFixed(1) } : id === 'git' ? { a: Z > 36.75 ? 1 : 0 } : id === 'browser' ? { a: Z > 38.5 ? 1 : 0 } : id === 'figma' ? { a: +sg(Z, 41.4, 42.4).toFixed(3) } : { a: +sg(Z, 43.75, 44.95, lin).toFixed(3) };
    for (const p of g.parts) { let lift = p.lift * outBackSoft(sat((Z - a - 0.42 - p.i * 0.07) / 0.42)) * (1 - sg(Z, b - 0.1, b + 0.06)), s = 1; if (p.tag === 'phone') { const k = outBackSoft(sat((Z - 38.5) / 0.4)); s = Math.max(k, 0.01); p.o.visible = Z > 38.5; } p.o.position.set(p.x, p.y + (1 - s) * p.o.scr.h / 200, p.i * 0.012 + lift); p.o.scale.setScalar(s); p.sc.set(p.i === 0 && (id === 'agents' || id === 'dock') ? {} : st); } }
  if (Z > 28.9 && Z < 46) { const q = Z < 45 ? { on: Z < 31.67, ang: -90 * inn(sat((Z - 31.5) / 0.17)) * rad } : blind(45, 999); for (const id of ['tree', 'edit', 'term', 'chat']) { const o = p0[id].o, dy = o.position.y - HY, lift = { tree: 0.2, edit: 0.35, term: 0.75, chat: 1.05 }[id] * (sg(Z, 29.7, 30.5) - sg(Z, 31.38, 31.56) ), z = o.position.z + lift; o.visible = q.on; if (q.ang) { o.position.y = HY + dy * Math.cos(q.ang) - z * Math.sin(q.ang); o.position.z = dy * Math.sin(q.ang) + z * Math.cos(q.ang); o.rotation.x = q.ang; } else { o.position.z = z; o.rotation.x = 0; } } }
  forms.forEach((o, k) => { const f = ZF[k]; o.visible = Z > f.in && Z < f.land; if (!o.visible) return; const e = outBackSoft(sat((Z - f.in) / 0.42)), p = sat((Z - f.fly) / (f.land - f.fly)), q = io3(p), i = R0.lay.items.find((v) => v.id === f.id), tx_ = (18 + i.x + i.w / 2 - 800) / 100, s = mix(mix(0.5, 1.12, e), 0.09, q); o.position.set(mix(0, tx_, q), mix(mix(-6, 1.45, e), 8.9, q) + Math.sin(p * Math.PI) * 0.7, mix(3.0, 0.8, q)); o.scale.setScalar(s); o.rotation.set((1 - e) * 0.9, 0, -0.35 * Math.sin(p * Math.PI)); o.sc.set({ a: +sg(Z, ...f.a, lin).toFixed(2), b: +sg(Z, ...f.b, lin).toFixed(2), pr: Z > f.press - 0.02 ? 1 : 0 }); });

  /* mascot */
  let h, hs = 1, lean = 0, look = 0; hero.visible = true;
  if (t < 12.9) { h = hopper(t, heroPath); if (t > 9.9) { const g = tilePos('G', t); h = { pos: g.clone().add(gLocal), sy: 1 - settle(t - 11.75, 0.12) - settle(t - 12.5, 0.2), yaw: -26, vy: 0 }; } if (t > 7) { lean = -0.2 * (sg(t, 7.1, 7.6) - sg(t, 8.15, 8.6)); h.yaw += 26 * (sg(t, 8.65, 8.95) - 2 * sg(t, 9.2, 9.5) + sg(t, 9.75, 10.0)); h.yaw += 14 * (sg(t, 7.1, 7.5) - sg(t, 8.2, 8.6)); } }
  else if (t < 34) { h = hopper(t, heroRoom); if (t > 31) h.pos.y += R0.off; if (t > 28.3 && t < 30) lean = 0; }
  else if (t < 36.25) { h = { pos: V3(-7.35, t < 35.2 ? ROOM[3].off : 0, 1.2), sy: 1 + 0.035 * Math.sin(T * 3.2) * (1 - sg(T, 40.4, 40.95)), yaw: -12 }; if (T > 40.4) { const j = hopper(T, [{ t: 0, p: [-7.35, 0, 1.2], yaw: -12 }, { t: 41.55, p: [-7.25, 0, 3.4], a: 0.42, h: 1.5, yaw: -40 }, { t: 45.5, p: [-7.25, 0, 3.4], a: 0.38, h: 0.7, yaw: -36 }, { t: 47.1, p: [-7.25, 0, 3.4], a: 0.38, h: 0.7, yaw: -30 }]); h.pos = j.pos; h.yaw = j.yaw; if (T > 41) h.sy = j.sy; } }
  else if (t < 41.85) { h = hopper(t, heroTop); hs = mix(1, 0.78, sg(t, 36.8, 37.75)); if (t > 41.6) h.sy = 1 + 0.12 * sg(t, 41.6, 41.85, out); h.yaw += 24 * (sg(t, 38.5, 38.7) - sg(t, 41.2, 41.45)) * -1; }
  else { const p = sat((t - 41.85) / 0.65), y = mix(9.94, 0, p * p); hs = mix(0.78, 1.72, io3(p)); h = { pos: V3(mix(5.6, -6.35, sine(p)), y + Math.sin(p * Math.PI) * 1.2, mix(0.1, 0.5, p)), sy: p < 1 ? 1.12 : 1 - settle(t - 42.5, 0.24, 7.5, 16), yaw: 0 }; if (t > 45.4) { const j = hopper(t, [{ t: 0, p: [-6.35, 0, 0.5] }, { t: 46.25, p: [-6.35, 0, 0.5], a: 0.5, h: 1.5 }]); h.pos = j.pos; h.sy = j.sy; h.vy = j.vy; } }
  if (Z > 28.95 && Z < 46) { const U0 = [-0.5, 0, 5.7], UP = [5.6, 9.94, 0.1], hp = (tt, hh = 0.55) => ({ t: tt, p: UP, a: 0.34, h: hh, yaw: 0 }); h = hopper(Z, [...(HK ? [{ t: 0, p: UP, yaw: 0 }] : [{ t: 0, p: U0, yaw: -24 }, { t: 30.0, p: UP, a: 0.95, h: 5.5, yaw: 0 }]), ...[31.9, 33.9, 35.9, 37.9, 41.0, 41.4, 43.9].map((v) => hp(v, v === 41.0 ? 0.42 : 0.3)), { t: 45.9, p: U0, a: 0.7, h: 2.5, yaw: -24 }]); hs = mix(1, 0.66, HK ? 1 : sg(Z, 29.1, 30.0)) + 0.34 * sg(Z, 45.2, 45.9); h.yaw -= 26 * (sg(Z, 39.5, 39.75) - sg(Z, 41.0, 41.3) + sg(Z, 42.2, 42.4) - sg(Z, 43.4, 43.6)); }
  pose(hero, h, hs); hero.rotation.z = lean; hero.rotation.x = 0; hero.foot.position.y = -0.0 + (h.vy ? -0.16 * h.vy : 0) * 0.9; hero.foot.rotation.z = h.vy ? -0.12 * h.vy : 0;
  const peek = t < 2.4 ? sg(t, 0.55, 0.95, outBack) : 1; if (t < 2.6) hero.position.y += 0.42 * peek * (1 - sg(t, 2.2, 2.5)) - (1 - peek) * 1.7;
  const blinks = [1.35, 2.9, 8.75, 9.15, 9.55, 13.9, 16.4, 18.3, 21.4, 25.0, 29.3, 38.3, 40.1, 43.4, 45.2, 46.9]; let bl = 1; for (const b of blinks) bl = Math.min(bl, 1 - 0.93 * Math.exp(-(((t - b) / 0.055) ** 2))); if (t > 34 && T < 41.03) bl = 0.12; else if (T > 41 && T < 48) { for (const b of [42.2, 44.4, 46.3]) bl = Math.min(bl, 1 - 0.93 * Math.exp(-(((T - b) / 0.055) ** 2))); }
  if (onTour) { bl = 1; for (const b of [30.6, 33.0, 35.2, 38.2, 40.2, 42.8, 44.6]) bl = Math.min(bl, 1 - 0.93 * Math.exp(-(((Z - b) / 0.055) ** 2))); }
  const wide = 1 + 0.18 * (sg(t, 7.15, 7.35) - sg(t, 8.5, 8.7)) + 0.25 * (sg(T, 41.0, 41.08) - sg(T, 41.9, 42.1)); const lx = 0.05 * (t < 2.4 ? Math.sin(t * 3) : 0) + 0.06 * (sg(t, 8.65, 8.85) - 2 * sg(t, 9.2, 9.4) + sg(t, 9.75, 9.95)); hero.eyes.forEach((e) => { e.scale.set(wide, bl * wide, 1); e.position.x = e.base + lx; }); 

  /* button */
  const headPos = () => { const q = HEAD.clone(); q.y *= h.sy; q.multiplyScalar(hs).applyAxisAngle(V3(0, 1, 0), h.yaw * rad); return q.add(h.pos).add(V3(0, 0.40, 0)); };
  let b = { p: null, s: 0.52, ry: 0, rz: 0, rx: 0, sy: 1, v: true }; const start = V3(...at('E', 0.05, 2.25, 0.78));
  const arc = (a, c, p, hh) => { const v = a.clone().lerp(c, sine(p) * 0.5 + p * 0.5); v.y += 4 * hh * p * (1 - p); return v; };
  if (t < 2.55) { b.p = start; b.s = 1; b.rz = 0.012 * Math.sin(t * 2.2); b.p.y += 0; }
  else if (t < 3.15) { const p = (t - 2.55) / 0.6; b.p = arc(start, headPos(), p, 1.6); b.s = mix(1, 0.52, sine(p)); b.ry = mix(0, -26 * rad, p); }
  else if (t < 6.85) { b.p = headPos(); b.ry = h.yaw * rad; b.rz = 0.1 * Math.sin(t * 7) * (h.vy ? 1 : 0.35); b.p.y += h.vy ? Math.max(0, -h.vy) * 0.22 : 0.22 * Math.max(0, ...[4.0, 5.0, 5.75, 6.5].map((L) => (t >= L ? Math.exp(-(t - L) / 0.045) : 0))); if (t > 6.5) b.rz -= 0.2 * sg(t, 6.5, 6.85, inn); }
  else if (t < 8.4) { const p = t - 6.85, a = headPos(); a.y = h.pos.y + 371 * S + 0.4; b.p = V3(a.x + er[0] * (2.6 * p + 1.9 * p * p), a.y + 1.6 * p - 11.5 * p * p, a.z + er[1] * (2.6 * p + 1.9 * p * p) + 0.5 * p); b.ry = -26 * rad; b.rz = -0.2 - 1.4 * p - 2.2 * p * p; }
  else if (t < 11.5) { b.v = false; b.p = V3(0, -40, 0); }
  else if (t < 12.5) { const p = t - 11.5, e = headPos(); b.p = arc(V3(3.2, -1.2, 4.6), e, p, 6.6); b.rz = -Math.PI * 2 * io3(p); b.ry = -26 * rad; }
  else if (t < 15.5) { b.p = headPos(); b.ry = h.yaw * rad; b.sy = 1 - settle(t - 12.5, 0.2); b.rz = 0.05 * Math.sin(t * 6) * Math.exp(-(t - 12.5)); }
  const floorB = V3(0.7, 0.75 * 0.84, 4.5), dock = V3(-5.7, 1.905, 1.5 + 0.2), side = V3(4.0, 0.75 * 0.84, 5.9);
  if (t >= 15.5 && t < 24.85) { if (t < 16) { const p = (t - 15.5) / 0.5; b.p = arc(headPos(), floorB, p, 1.3); b.s = mix(0.52, 0.84, p); b.ry = mix(-20, -10, p) * rad; } else { b.p = floorB.clone(); b.s = 0.84; b.ry = -10 * rad; b.sy = 1 - settle(t - 16, 0.2) - settle(t - 19.75, 0.16) - settle(t - 20.25, 0.22) - settle(t - 20.75, 0.12); b.p.y *= b.sy; } }
  else if (t >= 24.85 && t < 26.9) { const p = sat((t - 24.85) / 0.65); b.p = arc(floorB, dock, io3(p), 2.3); b.s = mix(0.84, 0.577, io3(p)); b.ry = mix(-10 * rad, 0, p); b.sy = 1 - settle(t - 25.5, 0.16); }
  else if (t >= 26.9 && t < 28.3) { const p = sat((t - 26.9) / 0.6); b.p = arc(dock, side, io3(p), 2.4); b.s = mix(0.577, 0.84, p); b.ry = mix(0, -18 * rad, p); b.sy = 1 - settle(t - 27.5, 0.18) - 0.3 * sg(t, 28.05, 28.3, sine); b.p.y = p < 1 ? b.p.y : side.y * b.sy; }
  else if (t >= 28.3 && t < 43.6) { const p = t - 28.3; b.p = side.clone(); b.p.y += 8 * p + 60 * p * p; b.s = 0.84; b.sy = 1 + 0.25 * sat(p * 4); b.ry = (-18 + 540 * p) * rad; b.v = p < 0.9; }
  else if (t >= 43.6) { const p = sat((t - 43.6) / 0.65); b.p = V3(-1.35, mix(17, 0.75 * 1.12, p * p), 6.7); b.s = 1.12; b.ry = mix(-60, 0, out(p)) * rad; const press = Math.exp(-(((t - 45.55) / 0.1) ** 2)); b.sy = 1 - settle(t - 44.25, 0.26, 8, 18); b.p.y *= p >= 1 ? b.sy : 1; b.p.z -= 0.2 * press; b.s -= 0.05 * press; }
  btn.visible = b.v; btn.position.copy(b.p); btn.rotation.set(b.rx, b.ry, b.rz); btn.scale.set(b.s / Math.sqrt(b.sy), b.s * b.sy, b.s);
  const sw = sg(t, 20.25, 20.75, sine), hop = Math.sin(sat((t - 20.25) / 0.5) * Math.PI);
  letters.forEach((m, i) => { const tgt = lb[order[i]]; m.position.set(mix(la[i], tgt, sw), -CAP / 2 + 0.02, 0.29); if (i === 1) { m.position.y += 1.15 * hop; m.position.z += 0.5 * hop; m.rotation.z = -0.5 * Math.sin(sw * Math.PI * 2) * 0.5; } if (i === 2) { m.position.y += 0.6 * hop; m.position.z += 0.95 * hop; m.rotation.z = Math.PI * 2 * sw; } });
  // the 'o' spins about its own middle
  { const m = letters[2], a = m.rotation.z, cx = adv('o', CAP) / 2, cy = CAP * 0.37; m.position.x += cx - (cx * Math.cos(a) - cy * Math.sin(a)); m.position.y += cy - (cx * Math.sin(a) + cy * Math.cos(a)); }
  const sq = 1 - sg(t, 20.2, 20.5, inn); squig.visible = sq > 0.001; squig.scale.set(1, 1, 1); squig.position.set(0, -CAP / 2 - 0.1 - (1 - sq) * 1.1, 0.3 + 1.2 * (1 - sq)); squig.rotation.z = (1 - sq) * 0.7; const sa = sg(t, 0.15, 0.7, out); squig.scale.x = Math.max(0.001, sa); squig.position.x = (la[1] + 0.03) * (1 - sa); if (sq < 0.5) squig.scale.multiplyScalar(sq * 2);

  /* agents */
  const spawn = (o, land, p, yaw, extra = []) => { const from = [5.7, 4.6, -1.2]; const H0 = hopper(t, [{ t: 0, p: from, yaw: -16 }, { t: land, p, a: 0.62, h: 1.5, yaw }, ...extra]); o.visible = t > land - 0.62 && t < 34; if (t > 31) H0.pos.y += R0.off; pose(o, H0, Math.max(0.001, sg(t, land - 0.62, land - 0.2, out) * (1 - sg(Z, 29.0, 29.45, inn)))); if (Z > 29.45) o.visible = false; if (H0.air) o.rotation.z = 0; };
  const top = [1.95, 1.5 * 0.84, 4.1];
  spawn(A0[0], 17.0, [3.9, 0, 5.4], -28, [{ t: 19.75, p: top, a: 0.6, h: 2.0, yaw: -14 }, { t: 20.25, p: top, a: 0.4, h: 1.1, yaw: -14 }, { t: 21.25, p: [3.9, 0, 4.7], a: 0.45, h: 1.2, yaw: -26 }, { t: 23.75, p: [3.9, 0, 4.7], a: 0.36, h: 0.8, yaw: -26 }, { t: 26.0, p: [3.4, 0, 5.8], a: 0.4, h: 0.7, yaw: -30 }, { t: 26.75, p: [2.3, 0, 3.5], a: 0.4, h: 0.9, yaw: -26 }]);
  spawn(A0[1], 17.5, [6.2, 0, 3.6], -26, [{ t: 21.0, p: [6.2, 0, 3.6], a: 0.34, h: 0.7, yaw: -26 }, { t: 23.87, p: [6.2, 0, 3.6], a: 0.34, h: 0.7, yaw: -26 }, { t: 24.4, p: [7.3, 0, 3.6], a: 0.3, h: 0.5, yaw: -20 }]);
  spawn(A0[2], 18.0, [7.4, 0, 5.9], -34, [{ t: 21.12, p: [7.4, 0, 5.9], a: 0.34, h: 0.7, yaw: -34 }, { t: 24.0, p: [7.4, 0, 5.9], a: 0.34, h: 0.7, yaw: -34 }]);
  const busy = (o, k, x, z, ph, amp = 0.55, per = 0.5) => { o.visible = ROOM[k].g.visible && t > 31 && t < 37; const p = ((t + ph) / per) % 1, y = p < 0.62 ? 4 * amp * (p / 0.62) * (1 - p / 0.62) : 0, s = p < 0.62 ? 1.06 : 1 - 0.13 * Math.sin((p - 0.62) / 0.38 * Math.PI); pose(o, { pos: V3(x, y + ROOM[k].off, z), sy: s, yaw: -24 }, 1.1 * 1); };
  busy(A1[0], 1, 2.2, 4.4, 0); busy(A2[0], 2, -4.6, 4.6, 0.2, 0.4, 1);
  tix.visible = t < 37; tix.scale.setScalar(Math.max(0.001, 1 - sg(t, 36.3, 36.8, inn))); toys.visible = t < 37; toys.scale.setScalar(Math.max(0.001, 1 - sg(t, 36.3, 36.8, inn))); toys.items[0].position.x = 4.6 + 0.5 * Math.sin(t * 1.3);

  /* Overmind */
  const beat = (per, ph) => { const p = ((T + ph) / per) % 1; return p < 0.62 ? { y: 4 * (p / 0.62) * (1 - p / 0.62), s: 1.06 } : { y: 0, s: 1 - 0.13 * Math.sin((p - 0.62) / 0.38 * Math.PI) }; };
  const ovOn = T > 34.4 && T < 43.3, ovY = ROOM[3].off - 11 * sg(T, 42.45, 42.85, inn); ovm.visible = ovOn; ovm.position.y = ovY; LEAD.visible = ovOn; CREW.forEach((o) => (o.visible = ovOn));
  if (ovOn) {
    const L = hopper(T, [{ t: 0, p: [HUB[0], 0, HUB[1]], yaw: -16 }, { t: 35.9, p: [HUB[0], 0, HUB[1]], a: 0.42, h: 1.3, yaw: -16 }, { t: 39.35, p: [3.5, 0, 0.6], a: 0.5, h: 1.5, yaw: -26 }, { t: 41.45, p: [3.5, 0, 0.6], a: 0.42, h: 1.2, yaw: -20 }]); L.pos.y += ovY; pose(LEAD, L, 1.3);
    pads.forEach((g, i) => { const q = outBackSoft(sat((T - 36.5 - i * 0.1) / 0.35)) * (1 - sg(T, 41.9, 42.2, inn)); g.visible = q > 0.01; g.scale.setScalar(Math.max(q, 0.01)); const l = sg(T, 36.0 + i * 0.1, 36.5 + i * 0.1, io3) * (1 - sg(T, 40.6, 41.0, inn)); lines[i].visible = l > 0.01; lines[i].scale.x = Math.max(l, 0.01); });
    CREW.forEach((o, i) => { const a = 36.95 + i * 0.1, x = PAD[i][0] - 0.62, z = PAD[i][1]; let H1; if (T < a + 0.1) H1 = hopper(T, [{ t: 0, p: [HUB[0], 0.4, HUB[1]], yaw: -20 }, { t: a, p: [x, 0.26, z], a: 0.5, h: 2.2, yaw: -22 }]); else { const q = beat(0.5, -i * 0.0833), am = 0.62 * (1 - sg(T, 39.2, 39.6)) + 0.8 * sg(T, 40.95, 41.15) * (1 - sg(T, 41.75, 42.15)); H1 = { pos: V3(x, 0.26 + q.y * am * sat((T - a - 0.1) * 5), z), sy: 1 + (q.s - 1) * sat(am / 0.6), yaw: -22 }; } H1.pos.y += ovY; pose(o, H1, sg(T, a - 0.5, a - 0.2, out) * 0.95); });
    for (const b of bricks) { const born = 37.55 + b.j * 0.55 + b.i * 0.0833, p0_ = sat((T - born) / 0.24), T1 = 39.6 + b.k * 0.05, q = sat((T - T1) / 0.5), m = b.m; m.visible = p0_ > 0; const v = b.from.clone(); v.y += 1.6 * (1 - p0_ * p0_); if (q > 0) { v.lerpVectors(b.from, V3(b.to.x, b.to.y, b.to.z + BRK / 2), io3(q)); v.y += 4 * 2.6 * q * (1 - q); } m.position.copy(v); m.rotation.y = q > 0 && q < 1 ? io3(q) * Math.PI : 0; if (q > 0 && q < 1) { const a = m.rotation.y, off = BRK / 2; m.position.x += -off * Math.sin(a); m.position.z += off * Math.cos(a) - off; } const sq1 = 1 - settle(T - (q > 0 ? T1 + 0.5 : born + 0.24), 0.2, 10, 22); m.scale.set(p0_ > 0 ? 1 / Math.sqrt(sq1) : 1, sq1, 1 / Math.sqrt(sq1)); }
    const d = sat((T - 40.62) / 0.38), sq = 1 - settle(T - 41, 0.28, 8, 19); shop.visible = d > 0; shop.position.set(HUB[0], 1.86 + 9 * (1 - d * d), HUB[1] - 0.5); shop.scale.set(1 / Math.sqrt(sq), sq, 1 / Math.sqrt(sq));
  }
  /* T3 Code */
  const t3On = T > 42.5 && T < 49; pc.visible = ph.visible = RT.visible = PH.visible = t3On; const up3 = (a, z) => -24 * (1 - sg(T, a, a + 0.95, out)) - 24 * sg(T, z, z + 0.7, inn);
  if (t3On) {
    pc.position.copy(PCP).setY(up3(42.7, 47.85)); ph.position.copy(PHP).setY(up3(43.0, 47.75));
    const R1 = hopper(T, [{ t: 0, p: [16.4, 0, 1.2], yaw: -24 }, { t: 45.0, p: [11.75, 0, 0.9], a: 0.42, h: 1.5, yaw: -40 }, { t: 45.5, p: [6.6, 0, 1.6], a: 0.42, h: 1.8, yaw: -34 }, { t: 47.0, p: [6.6, 0, 1.6], a: 0.36, h: 0.8, yaw: -20 }]); if (T < 44.5) R1.pos.y += pc.position.y; pose(RT, R1, 1.15); RT.visible = T < 48.5; if (T > 47.9) RT.scale.multiplyScalar(1 - sg(T, 47.9, 48.3, inn));
    const R2 = hopper(T, [{ t: 0, p: [4.2, 0, 5.2], yaw: -18 }, { t: 44.0, p: [4.2, 0, 5.2], a: 0.36, h: 0.7, yaw: -18 }, { t: 46.5, p: [10.0, 0, 6.7], a: 0.44, h: 1.6, yaw: 20 }, { t: 47.0, p: [16.3, 0, 10.2], a: 0.44, h: 1.9, yaw: -20 }]); if (T > 47.6) R2.pos.y += ph.position.y; pose(PH, R2, 1.15 * sg(T, 42.8, 43.2, out));
  }
  STONES.forEach((g) => { const p = outBackSoft(sat((T - g.T + 0.2) / 0.3)), z = sg(T, 47.6, 48.0, inn); g.visible = T > g.T - 0.2 && T < 48; g.scale.setScalar(Math.max(0.01, p * (1 - z))); g.position.y = -0.5 * settle(T - g.T - 0.02, 0.3, 9, 20); });

  /* pointer */
  const PZ = 2.6; pointer.visible = (t > 23.7 && t < 28.95) || (t > 29.2 && t < 41.6 && !(T > 35.5 && T < 47.75)) || t > 44.7; let c; const tp4 = (k) => ({ x: ROOM[k].tab.x + 0.25, y: 9.62, z: 4.4 });
  const tp = (k) => ({ x: ROOM[k].tab.x + 0.25, y: 9.62, z: -2.6 }), pl = (n) => ({ x: (18 + FL + n * (TW + 10) + 40 - 800) / 100 + 0.04, y: 9.6, z: -2.9 });
  if (t < 29.1) c = moves(t, { x: 9, y: 1.5, z: 5 }, [[23.75, 24.3, { x: CUR.brow[0], y: CUR.brow[1], z: -2.75 }], [25.25, 25.85, { x: -4.75, y: 1.75, z: 2.2 }], [26.4, 26.95, { x: CUR.git[0], y: CUR.git[1], z: -2.75 }], [27.35, 27.9, { x: -1.7, y: 1.25, z: 2.55 }], [28.4, 28.95, { x: 13, y: 1.5, z: 8 }]]);
  else if (t < 42) c = moves(t, { x: 9.5, y: 7.4, z: -2.4 }, [[29.3, 29.95, pl(1)], [30.12, 30.42, pl(2)], [30.6, 30.92, pl(3)], [31.1, 31.45, tp(1)], [32.4, 32.95, tp(2)], [33.9, 34.45, tp(3)], [35.4, 35.95, tp(0)], [36.3, 37.6, { x: 2.5, y: 6.2, z: 4.4 }], [38.05, 38.65, tp4(1)], [39.15, 39.65, tp4(2)], [40.15, 40.65, tp4(0)], [41.1, 41.6, { x: 2, y: -6 }]]);
  else c = moves(t, { x: 10, y: -1.5, z: 7 }, [[44.75, 45.45, { x: 0.45, y: 1.2, z: 7.4 }], [45.8, 46.5, { x: 2.5, y: 1.45, z: 7.4 }]]);
  if (Z > 29.2 && Z < 45.4) { const P = (id) => { const q = R0.tool(id); return { x: q[0] + 0.12, y: q[1] - 0.04, z: 0.75 }; }, off = { x: 14, y: 2, z: 4.4 }, sv = { x: 3.1, y: 1.95, z: 4.6 };
    c = moves(Z, off, [[30.7, 31.4, P('agents')], [32.0, 32.5, { x: 5.9, y: 2.2, z: 3.6 }], [32.75, 32.9, { x: 5.8, y: 2.3 }], [32.95, 33.42, P('dock')], [33.8, 34.4, { x: 4.4, y: 3.4 }], [34.95, 35.42, P('git')], [36.05, 36.65, { x: 6.45, y: 5.85 }], [36.95, 37.42, P('browser')], [37.85, 38.4, { x: 7.3, y: 6.35 }], [39.7, 40.4, sv], [40.6, 40.94, P('figma')], [41.5, 42.2, { x: 3.6, y: 4.2 }], [42.5, 42.94, sv], [43.08, 43.44, P('cli')], [43.8, 44.3, { x: 2, y: 5.2 }], [44.5, 44.92, P('code')], [45.08, 45.4, { x: -12, y: 8 }]]); pointer.visible = Z > 30.5; }
  let pr = 0; for (const k of [31.5, 33.5, 35.5, 36.75, 37.5, 38.5, 40.5, 41, 43, 43.5, 45]) pr = Math.max(pr, Math.exp(-(((Z - k) / 0.075) ** 2)) * (Z < 45.4 && Z > 30 ? 1 : 0)); for (const k of [24.38, 27.0, 28.0, 30.0, 30.5, 31.0, 31.5, 33.0, 34.5, 36.0, 38.75, 39.75, 40.75, 45.55]) pr = Math.max(pr, Math.exp(-(((t - k) / 0.075) ** 2))); pointer.position.set(c.x, c.y, c.z - 0.28 * pr + (t > 44 ? 0.2 : 0.12)); pointer.scale.setScalar((Z > 29.2 && Z < 45.4 ? 0.52 : t > 29.1 && t < 42 ? mix(0.5, 0.72, sg(t, 31.2, 32)) : t > 44 ? 0.72 : 0.95) * (1 - 0.12 * pr)); 

  /* end card */
  endSet.visible = t > 42.35; word.forEach((m, i) => { const T = 42.75 + i * 0.25, p = sat((t - T + 0.42) / 0.42), q = 1 - settle(t - T, 0.22, 8.5, 18); m.visible = p > 0; m.position.y = p < 1 ? 13 * (1 - p * p) : 0; m.scale.set(1 / Math.sqrt(q), q, 1); const w0 = 45.85 + i * 0.09, wq = sat((t - w0) / 0.4); if (wq > 0) { m.position.y += 2.6 * wq * (1 - wq); const z = wq >= 1 ? 1 - settle(t - w0 - 0.4, 0.13, 9, 18) : 1 + 0.06 * Math.sin(wq * Math.PI); m.scale.set(1 / Math.sqrt(z), z, 1); } });

  U.fd.value = mix(-4.3, -26, sg(t, 18.9, 19.6) - sg(t, 23.6, 24.3));
  /* world colour */
  paint(WORLD, Z);
}
function paint(L, z) {
  let i = L.length - 1; while (z < L[i][0]) i--; const wn = L[i], wo = L[Math.max(0, i - 1)]; U.bgA.value.set(wo[1]); U.bgB.value.set(wn[1]); U.wr.value = i ? 2300 * sg(z, wn[0], wn[0] + wn[3], (p) => p * p * (3 - 2 * p)) - 2 : 9999; if (i) U.wc.value.set(wn[2][0] * W, wn[2][1] * H);
  const near = clr.c ??= new THREE.Color(); near.copy(U.bgA.value).lerp(U.bgB.value, sat(U.wr.value / 1500)); amb.groundColor.copy(near); amb.color.set('#ffffff').lerp(near, 0.25);
}
function outBackSoft(p) { return 1 + 1.7 * (p - 1) ** 3 + 0.7 * (p - 1) ** 2; }

/* ── captions: one voice, bottom left ── */
const ov = document.createElement('canvas'); ov.width = W; ov.height = H; const oc = ov.getContext('2d'); const ovTex = new THREE.CanvasTexture(ov); ovTex.colorSpace = THREE.NoColorSpace; ovTex.minFilter = ovTex.magFilter = THREE.LinearFilter; ovTex.generateMipmaps = false;
const INK = '#14141b', PAP = '#FFFBF3';
export const CAPS = [
  { t: 0.05, e: 2.2, s: 'One typo.', c: INK },
  { t: 3.0, e: 7.3, s: 'Editor. Agent. Terminal. Browser. Git.', c: INK, at: [3.05, 4.0, 5.0, 5.75, 6.5], size: 84 },
  { t: 8.1, e: 10.0, s: 'Wait. What was I doing?', c: INK, at: [8.1, 8.7, 8.76, 8.82, 8.88] },
  { t: 12.15, e: 15.6, s: 'Tabs closes the gaps.', c: PAP, sub: 'Editor, agents, terminal, browser and Git. One window.' },
  { t: 16.1, e: 18.95, s: 'Ask an agent.', c: PAP, sub: 'Claude, Codex, Cursor and more, on your own accounts.' },
  { t: 19.4, e: 21.65, s: 'It fixes the code.', c: INK, y: 1012 },
  { t: 21.95, e: 23.5, s: 'Runs the tests.', c: INK },
  { t: 24.5, e: 26.6, s: 'You see it live.', c: PAP },
  { t: 27.0, e: 28.9, s: 'And you ship it.', c: PAP },
  { Z: 29.95, E: 31.35, s: 'Code.', c: INK, right: 'A full editor, built on Code OSS.' },
  { Z: 31.75, E: 33.35, s: 'Agents.', c: INK, right: 'Pick a model. Give it a job.' },
  { Z: 33.75, E: 35.35, s: 'Dock.', c: INK, right: 'Every terminal, side by side.' },
  { Z: 35.75, E: 37.35, s: 'Git.', c: INK, right: 'Review, push, merge.' },
  { Z: 37.75, E: 39.25, s: 'Browser.', c: INK, right: 'Test any screen size.' },
  { Z: 39.55, E: 41.75, s: 'Add any website.', c: INK, right: 'It becomes a tool.' },
  { Z: 42.15, E: 44.85, s: 'Or any CLI.', c: INK, right: 'Claude, Codex, your own scripts.' },
  { t: 29.4, e: 30.2, s: 'That was one tab.', c: PAP, y: 236 }, { t: 30.4, e: 31.3, s: 'One for each project.', c: PAP, y: 236 },
  { t: 31.75, e: 32.95, s: 'Switch like browser tabs.', c: INK },
  { t: 33.2, e: 34.4, s: 'Its own tools. Its own agents.', c: INK },
  { T: 34.8, E: 36.75, s: 'Big job? Use Overmind.', c: INK, sub: 'One goal in. A lead agent plans it and builds a team.' },
  { T: 37.0, E: 39.3, s: 'Every agent gets its own branch.', c: INK },
  { T: 39.6, E: 42.2, s: 'Then it all merges back.', c: INK },
  { T: 43.0, E: 45.6, s: 'Works with T3 Code. Unofficially.', c: INK, sub: 'Open a machine running T3 Code from inside Tabs.' },
  { T: 45.95, E: 47.85, s: 'Or steer Tabs from your phone.', c: INK, sub: 'Pair it with T3 Code Mobile. Unofficial, too.' },
  { T: 43.6, E: 47.85, s: 'Unofficial and experimental.', c: INK, size: 40, y: 88, align: 'r' }, { T: 43.75, E: 47.85, s: 'Not affiliated with T3 Tools.', c: INK, size: 40, y: 136, align: 'r' },
  { t: 37.5, e: 38.65, s: 'And it looks like this.', c: INK, size: 76, y: 1010 },
  { t: 38.85, e: 41.45, s: 'Every project. One window.', c: INK, size: 76, y: 1010 },
  { t: 45.75, e: 99, s: 'buildwithtabs.com', c: INK, size: 74, y: 946, align: 'c', sub: 'Free and open source. Public beta for macOS, Windows and Linux.', subSize: 32 },
];
for (const c of CAPS) { if (c.T) { c.t = c.T; c.e = c.E; } else if (c.t >= 36) { c.t += INS; c.e += INS; } if (c.Z) { c.t = c.Z; c.e = c.E; c.size = 80; c.y = 1006; } else if (c.t >= ZH) { c.t += TOUR; c.e += TOUR; if (c.at) c.at = c.at.map((v) => v + TOUR); } }
let ovKey = '';
if (HK) CAPS.splice(0, CAPS.length, ...CAPS.filter((c) => c.t > J));
function captions(t, list = CAPS) {
  const live = list.filter((c) => t >= c.t - 0.02 && t < c.e + 0.35); const key = live.length ? live.map((c) => c.s).join() + t.toFixed(3) : ''; if (key === ovKey) return; ovKey = key; oc.clearRect(0, 0, W, H);
  for (const c of live) {
    const size = c.size || 96, y = c.y || (c.sub ? 936 : 984); oc.font = `700 ${size}px ${SANS}`; oc.letterSpacing = '-0.04em'; oc.textBaseline = 'alphabetic'; oc.textAlign = 'left'; const words = c.s.split(' '), sp = oc.measureText(' ').width; const tw = words.reduce((a, w) => a + oc.measureText(w).width, 0) + sp * (words.length - 1); let x = c.align === 'c' ? (W - tw) / 2 : c.align === 'r' ? W - 96 - tw : 96; const ex = sg(t, c.e, c.e + 0.3, inn);
    words.forEach((w, i) => { const t0 = c.at ? c.at[i] : c.t + i * 0.055, p = sg(t, t0, t0 + 0.55, out), ww = oc.measureText(w).width; if (p > 0) { oc.save(); oc.beginPath(); oc.rect(x - 20, y - size * 0.95, ww + 60, size * 1.25); oc.clip(); oc.globalAlpha = 1 - ex; oc.fillStyle = c.c; oc.fillText(w, x, y + (1 - p) * size * 1.15 - ex * size * 0.35); oc.restore(); } x += ww + sp; });
    if (c.right) { const p = sg(t, c.t + 0.3, c.t + 0.85, out); oc.font = `600 42px ${SANS}`; oc.letterSpacing = '-0.02em'; oc.globalAlpha = p * (1 - ex) * 0.92; oc.fillStyle = c.c; oc.textAlign = 'right'; oc.fillText(c.right, W - 96, y + (1 - p) * 16); oc.textAlign = 'left'; oc.globalAlpha = 1; }
    if (c.sub) { const ss = c.subSize || 34, p = sg(t, c.t + 0.45, c.t + 1.0, out); oc.font = `500 ${ss}px ${SANS}`; oc.letterSpacing = '-0.012em'; oc.globalAlpha = p * (1 - ex) * 0.86; oc.fillStyle = c.c; const sw = oc.measureText(c.sub).width; oc.fillText(c.sub, c.align === 'c' ? (W - sw) / 2 : 100, y + ss * 1.75 + (1 - p) * 14); oc.globalAlpha = 1; }
  } ovTex.needsUpdate = true;
}

/* ── an alternative opening: its own scene, then the same window ── */
const top = scene.children.filter((o) => !o.isLight && !o.target && o !== bgQuad && o.type !== 'Object3D');
const hk = HK && buildHook(new URLSearchParams(location.search).get('hook'), { THREE, V3, C, SANS, MONO, Screen, grp, mesh, rbox, slab, clay, glyph, adv, pillar, hopper, pose, moves, settle, sg, sat, mix, io, io3, out, inn, sine, lin, outBackSoft, rad, hero, AG, tx, rr, line, dot, h2, icon, logo, draws: { edit: drawEditor, chat: drawChat, term: drawTerm, brow: drawBrowser, git: drawGit } });
function frame(F) {
  if (!hk) return update(F); if (F >= hk.D) { hk.group.visible = false; hero.foot.position.x = 0; return update(F - hk.D + J); }
  update(J); const cam = { ...camState }; for (const o of top) o.visible = false;
  camState = hk.frame(F, { cam, window: (on, y) => { win.visible = R0.g.visible = on; win.position.y += y; R0.g.position.y += y; } }); U.fd.value = -4.3; paint(HK.world, F);
}

/* ── accumulation ── */
const rt = new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType, depthBuffer: true }), acc = new THREE.WebGLRenderTarget(W, H, { type: THREE.FloatType, depthBuffer: false });
const fsq = (frag, uniforms, blend) => { const s = new THREE.Scene(), m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms, vertexShader: 'varying vec2 v; void main(){v=uv;gl_Position=vec4(position.xy,0.,1.);}', fragmentShader: 'varying vec2 v;' + frag, depthTest: false, depthWrite: false, transparent: !!blend, blending: blend ? THREE.CustomBlending : THREE.NoBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation })); m.frustumCulled = false; s.add(m); s.m = m.material; return s; };
const add = fsq('uniform sampler2D a; uniform float w; void main(){ gl_FragColor = vec4(min(texture2D(a,v).rgb, vec3(4.))*w, w); }', { a: { value: rt.texture }, w: { value: 1 } }, true);
const fin = fsq(`uniform sampler2D a, o; uniform float t; float h(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
  void main(){ vec3 c = texture2D(a,v).rgb; vec3 k = vec3(.82); c = mix(c, k+(1.-k)*(1.-exp(-(c-k)/(1.-k))), step(k,c)); c = mix(c*12.92, 1.055*pow(max(c,vec3(0.)),vec3(1./2.4))-.055, step(vec3(.0031308),c));
  vec2 q = v-.5; c *= 1. - .085*smoothstep(.32,.98,length(q*vec2(1.25,1.))); vec4 x = texture2D(o,v); c = c*(1.-x.a) + x.rgb; c += (h(gl_FragCoord.xy + floor(t*60.)*7.13)-.5)*(2.4/255.); gl_FragColor = vec4(c,1.); }`, { a: { value: acc.texture }, o: { value: ovTex }, t: { value: 0 } });
ovTex.premultiplyAlpha = true;
const fcam = new THREE.Camera(); const r2 = (i, a) => (0.5 + a * i) % 1; const G1 = 0.7548776662, G2 = 0.5698402910, G3 = 0.8191725134, G4 = 0.6710436067, G5 = 0.5497004779, G6 = 0.6180339887;
const SUN = V3(0.62, 1.12, 0.78).normalize();
export function render(t, N = 8, shutter = 0.5, fps = 60) {
  t = Math.min(Math.max(t, 0), DURATION - 1e-3); hk ? (t < hk.D ? captions(t, HK.caps) : captions(t - hk.D + J)) : captions(t); R.setRenderTarget(acc); R.setClearColor(0, 0); R.clear();
  for (let i = 0; i < N; i++) {
    frame(t + ((i + 0.5) / N - 0.5) * shutter / fps); const c = camState, tg = V3(c.x, c.y, c.z), hv = c.size / 2, hw = hv * W / H;
    const dir = V3(Math.sin(c.yaw * rad) * Math.cos(c.pitch * rad), Math.sin(c.pitch * rad), Math.cos(c.yaw * rad) * Math.cos(c.pitch * rad)), right = V3(Math.cos(c.yaw * rad), 0, -Math.sin(c.yaw * rad)), up = dir.clone().cross(right);
    const lr = Math.sqrt(r2(i, G6)) * c.ap * 150, la2 = r2(i, G2) * 6.2832; cam.position.copy(tg).addScaledVector(dir, 150).addScaledVector(right, lr * Math.cos(la2)).addScaledVector(up, lr * Math.sin(la2)); cam.up.copy(up); cam.lookAt(tg);
    const jx = (r2(i, G1) - 0.5) * 1.3, jy = (r2(i, G3) - 0.5) * 1.3; cam.left = -hw + jx * 2 * hw / W; cam.right = hw + jx * 2 * hw / W; cam.top = hv + jy * 2 * hv / H; cam.bottom = -hv + jy * 2 * hv / H; cam.near = 1; cam.far = 420; cam.updateProjectionMatrix();
    const ext = Math.min(Math.max(c.size * 1.15, 13), 62), place = (l, d) => { l.target.position.copy(tg); l.position.copy(tg).addScaledVector(d, 110); const s = l.shadow.camera; if (s.right !== ext) { s.left = s.bottom = -ext; s.right = s.top = ext; s.updateProjectionMatrix(); } l.target.updateMatrixWorld(); };
    const a = r2(i, G4) * 6.2832, q = Math.sqrt(r2(i, G5)) * 0.085; place(sun, SUN.clone().add(V3(Math.cos(a) * q, 0, Math.sin(a) * q)).normalize());
    const z = mix(0.06, 1, (i + 0.5) / N), b = i * 2.399963, rr2 = Math.sqrt(1 - z * z); place(sky, V3(Math.cos(b) * rr2, z, Math.sin(b) * rr2));
    R.setRenderTarget(rt); R.clear(); R.render(scene, cam); add.m.uniforms.w.value = 1 / N; R.setRenderTarget(acc); R.render(add, fcam);
  }
  fin.m.uniforms.t.value = t; R.setRenderTarget(null); R.render(fin, fcam);
}
export const readPixels = (buf) => { const g = R.getContext(); g.readPixels(0, 0, W, H, g.RGBA, g.UNSIGNED_BYTE, buf); return buf; };
render(0, 2);
