// Simple 3D models of world-famous landmarks for the 3D view, built from
// basic shapes with three.js and drawn in a MapLibre custom layer.  The
// models are made here (not downloaded), so there is nothing to license.
//
// Each model is built in metres with x east, y north and z up, then placed
// at its real position and turned to its real bearing.

const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';
const MIN_ZOOM = 12.5;

let T = null; // the three.js module, loaded on first use

// ---- Shape helpers --------------------------------------------------------

const mats = new Map();
function mat(color, extra = {}) {
  const key = color + JSON.stringify(extra);
  if (!mats.has(key)) mats.set(key, new T.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.05, flatShading: true, ...extra }));
  return mats.get(key);
}
function mesh(geom, material, group) {
  const m = new T.Mesh(geom, material);
  if (group) group.add(m);
  return m;
}

// A slab whose rectangular cross-section changes from bottom to top:
// centre (x0, y0) half-sizes (ax0, ay0) at z0, to (x1, y1) (ax1, ay1) at z1.
function frustum(x0, y0, z0, ax0, ay0, x1, y1, z1, ax1, ay1) {
  const v = [
    [x0 - ax0, y0 - ay0, z0], [x0 + ax0, y0 - ay0, z0], [x0 + ax0, y0 + ay0, z0], [x0 - ax0, y0 + ay0, z0],
    [x1 - ax1, y1 - ay1, z1], [x1 + ax1, y1 - ay1, z1], [x1 + ax1, y1 + ay1, z1], [x1 - ax1, y1 + ay1, z1],
  ];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  const pos = [];
  for (const t of f) for (const i of t) pos.push(...v[i]);
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}
const box = (cx, cy, z0, ax, ay, h) => frustum(cx, cy, z0, ax, ay, cx, cy, z0 + h, ax, ay);
// Solid of revolution about the z axis from [radius, z] pairs.
function lathe(profile, segs = 32) {
  const g = new T.LatheGeometry(profile.map(([r, z]) => new T.Vector2(r, z)), segs);
  g.rotateX(Math.PI / 2);
  return g;
}
function cylinder(rBottom, rTop, z0, z1, segs = 24, x = 0, y = 0) {
  const g = new T.CylinderGeometry(rTop, rBottom, z1 - z0, segs);
  g.rotateX(Math.PI / 2);
  g.translate(x, y, (z0 + z1) / 2);
  return g;
}
// Square pyramid with its sides facing the axes.
function pyramid(half, z0, h) {
  const g = new T.CylinderGeometry(0, half * Math.SQRT2, h, 4);
  g.rotateY(Math.PI / 4);
  g.rotateX(Math.PI / 2);
  g.translate(0, 0, z0 + h / 2);
  return g;
}
// A strut between two points with a square cross-section.
function strut(a, b, r, material, group) {
  const d = new T.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const g = new T.CylinderGeometry(r, r, d.length(), 4);
  const m = mesh(g, material, group);
  m.position.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
  m.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), d.normalize());
  return m;
}
// Half a ring standing upright in the x-z plane (an arch), centred on x = 0.
function arch(radius, tube, y, rotZ, material, group, zScale = 1) {
  const g = new T.TorusGeometry(radius, tube, 5, 24, Math.PI);
  g.rotateX(Math.PI / 2);
  g.scale(1, 1, zScale);
  const m = mesh(g, material, group);
  m.position.y = y;
  const wrap = new T.Group();
  wrap.add(m);
  wrap.rotation.z = rotZ;
  group.add(wrap);
}

// ---- Landmarks --------------------------------------------------------------

// Lattice towers (Eiffel Tower, Tokyo Tower): four curved legs, platforms,
// arches at the base and a tapering shaft.
function latticeTower(o) {
  const g = new T.Group();
  const legMat = mat(o.color);
  for (const [sx, sy] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
    for (let k = 0; k + 1 < o.legs.length; k++) {
      const [z0, r0, w0] = o.legs[k], [z1, r1, w1] = o.legs[k + 1];
      mesh(frustum(sx * r0, sy * r0, z0, w0, w0, sx * r1, sy * r1, z1, w1, w1), legMat, g);
    }
  }
  for (const [z, outer, inner, h] of o.platforms) {
    if (inner <= 0) { mesh(box(0, 0, z, outer, outer, h), mat(o.deck || o.color), g); continue; }
    const w = (outer - inner) / 2, c = (outer + inner) / 2;
    mesh(box(0, c, z, outer, w, h), mat(o.deck || o.color), g);
    mesh(box(0, -c, z, outer, w, h), mat(o.deck || o.color), g);
    mesh(box(c, 0, z, w, inner, h), mat(o.deck || o.color), g);
    mesh(box(-c, 0, z, w, inner, h), mat(o.deck || o.color), g);
  }
  for (let k = 0; k + 1 < o.shaft.length; k++) {
    const [z0, a0] = o.shaft[k], [z1, a1] = o.shaft[k + 1];
    const c = o.bands && k % 2 === 1 ? o.bands : o.color;
    mesh(frustum(0, 0, z0, a0, a0, 0, 0, z1, a1, a1), mat(c), g);
  }
  // Cross-bracing on each face of the legs gives a hint of lattice.
  const [zA, rA] = o.legs[0], [zB, rB] = o.legs[1];
  for (let s = 0; s < 4; s++) {
    const ang = (s * Math.PI) / 2;
    const rot = (p) => [p[0] * Math.cos(ang) - p[1] * Math.sin(ang), p[0] * Math.sin(ang) + p[1] * Math.cos(ang), p[2]];
    strut(rot([rA, rA, zA]), rot([-rB, rB, zB]), o.legs[1][2] * 0.25, legMat, g);
    strut(rot([-rA, rA, zA]), rot([rB, rB, zB]), o.legs[1][2] * 0.25, legMat, g);
    arch(o.arch[0], o.arch[1], o.arch[2], ang, legMat, g, o.arch[3] || 1);
  }
  const top = o.shaft[o.shaft.length - 1][0];
  mesh(cylinder(o.spire[1], o.spire[1] * 0.4, top, o.spire[0], 8), mat(o.spireColor || o.color), g);
  return g;
}

const eiffel = () => latticeTower({
  color: '#7a5f45', deck: '#6a503a',
  legs: [[0, 55, 12], [57, 36, 9], [115, 19, 7]],
  platforms: [[55, 44, 24, 7], [113, 23, 0, 6]],
  shaft: [[119, 18], [180, 12], [240, 8], [276, 5.5], [285, 6]],
  arch: [36, 2.6, 47, 1.05],
  spire: [330, 1.8],
});

const tokyoTower = () => latticeTower({
  color: '#f76707', bands: '#f1f3f5', deck: '#e9ecef', spireColor: '#f1f3f5',
  legs: [[0, 42, 9], [60, 28, 7], [125, 13, 5]],
  platforms: [[125, 17, 0, 10], [223, 7.5, 0, 5]],
  shaft: [[135, 12], [165, 10.4], [195, 8.8], [223, 7], [250, 4], [253, 2]],
  arch: [27, 1.4, 34, 1.1],
  spire: [333, 1.2],
});

function statueOfLiberty() {
  const g = new T.Group();
  // Star-shaped fort.
  const star = new T.Shape();
  for (let k = 0; k < 22; k++) {
    const a = (k * Math.PI) / 11, r = k % 2 ? 48 : 72;
    const p = [r * Math.sin(a), r * Math.cos(a)];
    if (k) star.lineTo(...p); else star.moveTo(...p);
  }
  mesh(new T.ExtrudeGeometry(star, { depth: 9, bevelEnabled: false }), mat('#b8ab95'), g);
  const stone = mat('#cfc6b4');
  mesh(frustum(0, 0, 9, 16, 16, 0, 0, 40, 12.5, 12.5), stone, g);
  mesh(box(0, 0, 40, 13.5, 13.5, 3), stone, g);
  mesh(frustum(0, 0, 43, 11, 11, 0, 0, 47, 9, 9), stone, g);
  const copper = mat('#6fb49b');
  mesh(lathe([[0, 47], [6, 47], [6.4, 50], [5.6, 58], [4.8, 66], [4, 72], [3.2, 76], [1.4, 78.4], [0, 78.6]], 14), copper, g);
  const head = mesh(new T.SphereGeometry(2.4, 12, 8), copper, g);
  head.position.set(0, 0.3, 80.6);
  for (let k = 0; k < 7; k++) {
    const a = ((k - 3) * Math.PI) / 9;
    strut([0, 0.3, 82], [3.6 * Math.sin(a), 0.3 - 1.2, 82 + 3.6 * Math.cos(a)], 0.35, copper, g);
  }
  strut([2.6, 0, 75.5], [3.8, 0.4, 88], 1.1, copper, g); // raised right arm
  mesh(cylinder(0.8, 1.4, 88, 90.5, 10, 3.8, 0.4), mat('#c9a227'), g);
  const flame = mesh(new T.ConeGeometry(1.1, 3, 10), mat('#f2b632', { emissive: '#d08c00', emissiveIntensity: 0.6 }), g);
  flame.rotation.x = Math.PI / 2;
  flame.position.set(3.8, 0.4, 92);
  mesh(box(-3.6, 1.2, 64, 0.8, 2.2, 6.5), copper, g); // tablet
  return g;
}

function elizabethTower() {
  const g = new T.Group();
  const sand = mat('#c9a86a');
  mesh(box(0, 0, 0, 6, 6, 55), sand, g);
  mesh(box(0, 0, 55, 6.6, 6.6, 13), sand, g);
  const face = mat('#f8f3e3', { emissive: '#4a3d20', emissiveIntensity: 0.25 });
  const ring = mat('#2b2b2b');
  for (let s = 0; s < 4; s++) {
    const a = (s * Math.PI) / 2;
    const c = mesh(new T.CircleGeometry(3.6, 24), face);
    const r = mesh(new T.TorusGeometry(3.6, 0.3, 4, 24), ring);
    for (const m of [c, r]) {
      m.rotation.set(Math.PI / 2, 0, 0);
      const w = new T.Group();
      m.position.set(0, -6.65, 61.5);
      w.add(m);
      w.rotation.z = a;
      g.add(w);
    }
  }
  mesh(box(0, 0, 68, 5.6, 5.6, 8), sand, g);
  const slate = mat('#3d4a52');
  mesh(pyramid(5.8, 76, 18), slate, g);
  mesh(cylinder(0.4, 0.15, 94, 98, 6), mat('#c9a227'), g);
  for (const [x, y] of [[6, 6], [-6, 6], [-6, -6], [6, -6]]) mesh(cylinder(0.9, 0.1, 68, 76, 4, x, y), sand, g);
  return g;
}

function washingtonMonument() {
  const g = new T.Group();
  const marble = mat('#ece6d9');
  mesh(frustum(0, 0, 0, 8.4, 8.4, 0, 0, 152, 5.25, 5.25), marble, g);
  mesh(pyramid(5.25, 152, 17), marble, g);
  return g;
}

function gatewayArch() {
  const g = new T.Group();
  const span = 96, H = 192;
  // Catenary z = H - a (cosh(x / a) - 1), with z(span) = 0.
  let lo = 10, hi = 500;
  for (let i = 0; i < 60; i++) { const a = (lo + hi) / 2; if (a * (Math.cosh(span / a) - 1) > H) lo = a; else hi = a; }
  const a = (lo + hi) / 2;
  const N = 80, pos = [];
  const ring = (i) => {
    const x = -span + (2 * span * i) / N;
    const z = H - a * (Math.cosh(x / a) - 1);
    const dz = -Math.sinh(x / a);
    const n = [-dz, 1].map((v) => v / Math.hypot(dz, 1)); // in-plane normal (x, z)
    const s = 5.2 + (16.5 - 5.2) * (1 - z / H), r = s / Math.sqrt(3);
    return [90, 210, 330].map((deg) => {
      const t = (deg * Math.PI) / 180;
      return [x + r * Math.cos(t) * n[0], r * Math.sin(t), z + r * Math.cos(t) * n[1]];
    });
  };
  let prev = ring(0);
  for (let i = 1; i <= N; i++) {
    const cur = ring(i);
    for (let k = 0; k < 3; k++) {
      const k2 = (k + 1) % 3;
      pos.push(...prev[k], ...cur[k], ...cur[k2], ...prev[k], ...cur[k2], ...prev[k2]);
    }
    prev = cur;
  }
  const geom = new T.BufferGeometry();
  geom.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geom.computeVertexNormals();
  mesh(geom, mat('#d3d8de', { metalness: 0.35, roughness: 0.35, side: T.DoubleSide }), g);
  return g;
}

function spaceNeedle() {
  const g = new T.Group();
  const white = mat('#f1f3f5');
  for (let k = 0; k < 3; k++) {
    const t = (k * 2 * Math.PI) / 3;
    for (const d of [-0.12, 0.12]) {
      const at = (r, z) => [r * Math.cos(t + d), r * Math.sin(t + d), z];
      strut(at(19, 0), at(4.5, 100), 0.8, white, g);
      strut(at(4.5, 100), at(11, 148), 0.8, white, g);
    }
  }
  mesh(cylinder(3.5, 3.5, 0, 150, 12), white, g);
  mesh(lathe([[0, 147], [12, 147], [29, 151.5], [29, 154.5], [22, 158], [15, 160], [0, 160]], 32), white, g);
  mesh(lathe([[15, 160], [4, 166], [0, 168]], 32), mat('#e0a526'), g);
  mesh(cylinder(0.7, 0.3, 168, 184, 6), white, g);
  return g;
}

function cnTower() {
  const g = new T.Group();
  const concrete = mat('#cfcac0');
  for (let k = 0; k < 3; k++) {
    const w = mesh(frustum(11, 0, 0, 11, 3.5, 3, 0, 330, 3, 3), concrete);
    const wrap = new T.Group();
    wrap.add(w);
    wrap.rotation.z = (k * 2 * Math.PI) / 3 + Math.PI / 2;
    g.add(wrap);
  }
  mesh(cylinder(8, 5, 0, 460, 16), concrete, g);
  mesh(lathe([[0, 335], [9, 335], [22, 340], [24, 346], [24, 352], [18, 358], [9, 362], [0, 362]], 32), mat('#8f99a3'), g);
  mesh(lathe([[0, 445], [6, 445], [9, 449], [6, 453], [0, 453]], 24), mat('#8f99a3'), g);
  mesh(cylinder(2.5, 0.5, 460, 553, 8), mat('#b7bec6'), g);
  return g;
}

function pisaTower() {
  const tilt = new T.Group();
  const marble = mat('#efebe2');
  mesh(cylinder(7.8, 7.8, 0, 50, 32), marble, tilt);
  for (let k = 0; k < 7; k++) mesh(cylinder(8.5, 8.5, 10.5 + k * 6.5, 11.3 + k * 6.5, 32), mat('#ddd6c8'), tilt);
  mesh(cylinder(5.4, 5.4, 50, 56.5, 24), marble, tilt);
  mesh(cylinder(5.9, 5.2, 56.5, 57.5, 24), mat('#ddd6c8'), tilt);
  tilt.rotation.x = (4 * Math.PI) / 180; // leans south
  const g = new T.Group();
  g.add(tilt);
  return g;
}

function pyramidOf(half, h) {
  return () => {
    const g = new T.Group();
    mesh(pyramid(half, 0, h), mat('#d8b679'), g);
    return g;
  };
}

// Textured outer wall for the Colosseum: three storeys of arches and an attic.
function colosseumTexture() {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 256;
  const x = c.getContext('2d');
  x.fillStyle = '#d9c7a4';
  x.fillRect(0, 0, 256, 256);
  x.fillStyle = '#5c4f3d';
  for (const [y0, h] of [[200, 50], [130, 50], [60, 50]]) {
    for (let i = 0; i < 4; i++) {
      const cx = 32 + i * 64;
      x.beginPath();
      x.moveTo(cx - 18, y0 + h);
      x.lineTo(cx - 18, y0 + 18);
      x.arc(cx, y0 + 18, 18, Math.PI, 0);
      x.lineTo(cx + 18, y0 + h);
      x.fill();
    }
  }
  for (let i = 0; i < 4; i++) x.fillRect(24 + i * 64, 18, 16, 14);
  x.fillStyle = '#c4b08c';
  for (const y of [56, 126, 196]) x.fillRect(0, y, 256, 4);
  const t = new T.CanvasTexture(c);
  t.wrapS = T.RepeatWrapping;
  t.colorSpace = T.SRGBColorSpace;
  return t;
}
function ellipseWall(rx, ry, thick, z0, z1, t0, t1, material, repeat, group) {
  const N = 96, pos = [], uv = [];
  const P = (t, k, z) => [(rx - k * thick) * Math.cos(t), (ry - k * thick) * Math.sin(t), z];
  for (let i = 0; i < N; i++) {
    const a = t0 + ((t1 - t0) * i) / N, b = t0 + ((t1 - t0) * (i + 1)) / N;
    const ua = (repeat * i) / N, ub = (repeat * (i + 1)) / N;
    const quads = [
      [P(a, 0, z0), P(b, 0, z0), P(b, 0, z1), P(a, 0, z1), [ua, 0, ub, 1]], // outer
      [P(b, 1, z0), P(a, 1, z0), P(a, 1, z1), P(b, 1, z1), [ub, 0, ua, 1]], // inner
      [P(a, 0, z1), P(b, 0, z1), P(b, 1, z1), P(a, 1, z1), [0, 0, 0, 0]], // top
    ];
    for (const [p, q, r, s, [u0, v0, u1, v1]] of quads) {
      pos.push(...p, ...q, ...r, ...p, ...r, ...s);
      uv.push(u0, v0, u1, v0, u1, v1, u0, v0, u1, v1, u0, v1);
    }
  }
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  mesh(g, material, group);
}
function colosseum() {
  const g = new T.Group();
  const tex = new T.MeshStandardMaterial({ map: colosseumTexture(), roughness: 0.9, side: T.DoubleSide });
  const plain = mat('#cdb994', { side: T.DoubleSide });
  ellipseWall(94, 78, 4, 0, 48, 0.12 * Math.PI, 1.08 * Math.PI, tex, 40, g); // the full-height outer wall that survives
  ellipseWall(89, 73, 3, 0, 36, 0, 2 * Math.PI, tex, 76, g); // second ring
  ellipseWall(86, 70, 30, 0, 20, 0, 2 * Math.PI, plain, 1, g); // seating
  const floor = mesh(new T.CircleGeometry(1, 48), mat('#c2a477'), g);
  floor.scale.set(56, 40, 1);
  floor.position.z = 0.5;
  return g;
}

function arcDeTriomphe() {
  const g = new T.Group();
  const s = new T.Shape();
  s.moveTo(-22.5, 0); s.lineTo(-7.3, 0); s.lineTo(-7.3, 21.9);
  s.absarc(0, 21.9, 7.3, Math.PI, 0, true);
  s.lineTo(7.3, 0); s.lineTo(22.5, 0); s.lineTo(22.5, 49.5); s.lineTo(-22.5, 49.5); s.lineTo(-22.5, 0);
  const geom = new T.ExtrudeGeometry(s, { depth: 22, bevelEnabled: false });
  geom.translate(0, 0, -11);
  geom.rotateX(Math.PI / 2);
  const stone = mat('#e2d6bd');
  mesh(geom, stone, g);
  mesh(box(0, 0, 40, 23.5, 11.8, 2.2), mat('#d4c7ab'), g);
  return g;
}

function operaHouse() {
  const g = new T.Group();
  mesh(box(0, -8, 0, 34, 82, 7), mat('#c8a37e'), g);
  const shellMat = mat('#f8f9fa', { side: T.DoubleSide, flatShading: false, roughness: 0.35 });
  // Each shell is a slice of a sphere (as in Utzon's design): a curved
  // triangle standing on its base, leaning back.
  const shell = (x, y, R, open, facing) => {
    const geom = new T.SphereGeometry(R, 24, 12, -open / 2, open, 0, Math.PI / 2);
    const m = new T.Mesh(geom, shellMat);
    m.rotation.x = Math.PI / 2; // sphere pole to +z
    const w = new T.Group();
    w.add(m);
    w.scale.set(0.42, 1, 1.25);
    w.rotation.z = facing;
    w.position.set(x, y, 7);
    g.add(w);
  };
  // Concert hall (west) and Joan Sutherland Theatre (east): shells facing
  // north and south in pairs, then the restaurant's small shells.
  for (const [x, k] of [[-15, 1], [15, 0.88]]) {
    shell(x, 34, 34 * k, Math.PI / 3, -Math.PI / 2);
    shell(x, 14, 46 * k, Math.PI / 3, -Math.PI / 2);
    shell(x, -10, 40 * k, Math.PI / 3, Math.PI / 2);
    shell(x, -30, 26 * k, Math.PI / 3, Math.PI / 2);
  }
  shell(0, -66, 16, Math.PI / 3, Math.PI / 2);
  shell(0, -76, 11, Math.PI / 3, -Math.PI / 2);
  return g;
}

function tajMahal() {
  const g = new T.Group();
  const white = mat('#f8f9fa');
  const shade = mat('#dfe3e8');
  mesh(box(0, 0, 0, 48, 48, 7), white, g);
  const oct = new T.Shape();
  const a = 28.5, c = 9;
  [[-a + c, -a], [a - c, -a], [a, -a + c], [a, a - c], [a - c, a], [-a + c, a], [-a, a - c], [-a, -a + c]]
    .forEach((p, i) => (i ? oct.lineTo(...p) : oct.moveTo(...p)));
  const body = new T.ExtrudeGeometry(oct, { depth: 30, bevelEnabled: false });
  body.translate(0, 0, 7);
  mesh(body, white, g);
  for (let s = 0; s < 4; s++) {
    const w = new T.Group();
    const arc = new T.Shape();
    arc.moveTo(-8, 0); arc.lineTo(-8, 14); arc.quadraticCurveTo(0, 26, 8, 14); arc.lineTo(8, 0); arc.lineTo(-8, 0);
    const m = mesh(new T.ShapeGeometry(arc), shade);
    m.rotation.x = Math.PI / 2;
    m.position.set(0, -28.6, 8);
    w.add(m);
    w.rotation.z = (s * Math.PI) / 2;
    g.add(w);
  }
  mesh(cylinder(13, 13, 37, 45, 32), white, g);
  mesh(lathe([[0, 45], [13, 45], [15.5, 50], [16, 55], [14.5, 62], [11, 68], [6, 72], [2.5, 75], [0.8, 78], [0, 80]], 32), white, g);
  mesh(cylinder(0.4, 0.2, 80, 87, 6), mat('#c9a227'), g);
  const chhatri = (x, y, z, r, h) => {
    mesh(cylinder(r, r, z, z + h, 12, x, y), white, g);
    const d = mesh(lathe([[0, 0], [r * 1.1, 0], [r * 1.2, r * 0.6], [r * 0.6, r * 1.3], [0, r * 1.7]], 12), white, g);
    d.position.set(x, y, z + h);
  };
  for (const [x, y] of [[17, 17], [-17, 17], [-17, -17], [17, -17]]) chhatri(x, y, 37, 4, 5);
  for (const [x, y] of [[44, 44], [-44, 44], [-44, -44], [44, -44]]) {
    mesh(cylinder(2.8, 2.2, 7, 47, 12, x, y), white, g);
    for (const z of [18, 30, 42]) mesh(cylinder(3.6, 3.6, z, z + 0.8, 12, x, y), white, g);
    chhatri(x, y, 47, 2.6, 2.5);
  }
  return g;
}

function brandenburgGate() {
  const g = new T.Group();
  const stone = mat('#d8c9a3');
  const xs = [-28, -18.5, -6.5, 6.5, 18.5, 28];
  for (const x of xs) {
    for (const y of [-4.6, 4.6]) mesh(cylinder(0.95, 0.85, 0, 14, 12, x, y), stone, g);
    if (Math.abs(x) > 7) mesh(box(x, 0, 0, 0.8, 4, 14), stone, g);
  }
  mesh(box(0, 0, 14, 30.5, 6, 3.6), stone, g);
  mesh(box(0, 0, 17.6, 16, 5, 4.4), stone, g);
  mesh(box(0, 0, 22, 4, 2, 3.6), mat('#4d8a72'), g); // quadriga
  return g;
}

function burjKhalifa() {
  const g = new T.Group();
  const glass = mat('#a9b8c6', { metalness: 0.3, roughness: 0.35 });
  const tiers = 26;
  for (let w = 0; w < 3; w++) {
    const wing = new T.Group();
    for (let k = 0; k < tiers; k++) {
      // Each wing steps back at its own heights, spiralling up the tower.
      const z0 = k === 0 ? 0 : 24 * k + w * 8, z1 = 24 * (k + 1) + w * 8;
      const len = 34 * (1 - k / tiers) ** 0.9 + 4;
      mesh(box(len / 2, 0, z0, len / 2, 9, z1 - z0), glass, wing);
    }
    wing.rotation.z = (w * 2 * Math.PI) / 3 + Math.PI / 2;
    g.add(wing);
  }
  mesh(cylinder(12, 5, 0, 640, 12), glass, g);
  mesh(cylinder(5, 0.6, 640, 828, 8), mat('#c5ced6', { metalness: 0.4 }), g);
  return g;
}

// [name, lat, lon, bearing (degrees clockwise from north), builder, radius in
// metres within which OpenStreetMap's own extruded buildings are hidden]
const LANDMARKS = [
  ['Eiffel Tower', 48.85826, 2.29450, 43, eiffel, 75],
  ['Tokyo Tower', 35.65858, 139.74543, 0, tokyoTower, 50],
  ['Statue of Liberty', 40.68925, -74.04450, 145, statueOfLiberty, 60],
  ['Big Ben (Elizabeth Tower)', 51.50073, -0.12463, 17, elizabethTower, 9],
  ['Washington Monument', 38.88948, -77.03524, 0, washingtonMonument, 14],
  ['Gateway Arch', 38.62464, -90.18478, 98, gatewayArch, 100],
  ['Space Needle', 47.62051, -122.34931, 0, spaceNeedle, 32],
  ['CN Tower', 43.64257, -79.38706, 0, cnTower, 35],
  ['Leaning Tower of Pisa', 43.72300, 10.39659, 0, pisaTower, 10],
  ['Great Pyramid of Giza', 29.97923, 31.13420, 0, pyramidOf(115, 139), 120],
  ['Pyramid of Khafre', 29.97609, 31.13079, 0, pyramidOf(107.5, 136), 110],
  ['Pyramid of Menkaure', 29.97252, 31.12804, 0, pyramidOf(51.5, 65), 55],
  ['Colosseum', 41.89021, 12.49223, 72, colosseum, 95],
  ['Arc de Triomphe', 48.87380, 2.29504, 113, arcDeTriomphe, 28],
  ['Sydney Opera House', -33.85678, 151.21530, -22, operaHouse, 110],
  ['Taj Mahal', 27.17502, 78.04216, 0, tajMahal, 52],
  ['Brandenburg Gate', 52.51628, 13.37770, 90, brandenburgGate, 35],
  ['Burj Khalifa', 25.19720, 55.27440, 0, burjKhalifa, 45],
];

// Hide OpenStreetMap's extruded buildings where a model stands, by feature id.
function hideBuildingsUnderModels(glMap, layerIds) {
  const hidden = new Set();
  const base = Object.fromEntries(layerIds.filter((id) => glMap.getLayer(id)).map((id) => [id, glMap.getFilter(id)]));
  let timer = null;
  const scan = () => {
    if (glMap.getZoom() < MIN_ZOOM - 0.5) return;
    const before = hidden.size;
    const b = glMap.getBounds();
    for (const [, lat, lon, , , radius] of LANDMARKS) {
      if (!b.contains([lon, lat])) continue;
      const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 110540;
      for (const f of glMap.querySourceFeatures('openmaptiles', { sourceLayer: 'building' })) {
        if (f.id == null || hidden.has(f.id)) continue;
        const g = f.geometry;
        const ring = g.type === 'Polygon' ? g.coordinates[0] : g.type === 'MultiPolygon' ? g.coordinates[0][0] : null;
        if (!ring) continue;
        let x = 0, y = 0;
        for (const [px, py] of ring) { x += px; y += py; }
        x /= ring.length; y /= ring.length;
        if (Math.hypot((x - lon) * kx, (y - lat) * ky) <= radius) hidden.add(f.id);
      }
    }
    if (hidden.size === before) return;
    const not = ['!', ['in', ['id'], ['literal', [...hidden]]]];
    for (const [id, f] of Object.entries(base)) glMap.setFilter(id, f ? ['all', f, not] : not);
  };
  glMap.on('idle', () => { clearTimeout(timer); timer = setTimeout(scan, 50); });
}
export const LANDMARK_NAMES = LANDMARKS.map((l) => l[0]);

// Adds the models to a MapLibre map as one custom layer, drawn below the
// layer `beforeId` if given.  Resolves once three.js has loaded.
export async function addLandmarkModels(glMap, beforeId) {
  const maplibregl = window.maplibregl;
  if (!T) T = await import(THREE_URL);
  const models = LANDMARKS.map(([name, lat, lon, bearing, build]) => {
    const merc = maplibregl.MercatorCoordinate.fromLngLat([lon, lat], 0);
    const s = merc.meterInMercatorCoordinateUnits();
    const scene = new T.Scene();
    const obj = build();
    obj.rotation.z = (-bearing * Math.PI) / 180;
    scene.add(obj);
    scene.add(new T.HemisphereLight(0xffffff, 0x8a8170, 1.6));
    const sun = new T.DirectionalLight(0xffffff, 1.6);
    sun.position.set(-0.5, -0.8, 1.2);
    scene.add(sun);
    const place = new T.Matrix4().makeTranslation(merc.x, merc.y, merc.z).scale(new T.Vector3(s, -s, s));
    return { name, lat, lon, scene, place };
  });
  let renderer = null;
  const camera = new T.Camera();
  const layer = {
    id: 'landmark-models',
    type: 'custom',
    renderingMode: '3d',
    onAdd(map, gl) {
      renderer = new T.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
      renderer.autoClear = false;
    },
    render(gl, args) {
      if (!renderer || glMap.getZoom() < MIN_ZOOM) return;
      const matrix = (args && args.defaultProjectionData && args.defaultProjectionData.mainMatrix) || (args && args.modelViewProjectionMatrix) || args;
      const view = new T.Matrix4().fromArray(matrix);
      const b = glMap.getBounds();
      const pad = 0.02;
      for (const m of models) {
        if (m.lat < b.getSouth() - pad || m.lat > b.getNorth() + pad || m.lon < b.getWest() - pad || m.lon > b.getEast() + pad) continue;
        camera.projectionMatrix = view.clone().multiply(m.place);
        renderer.resetState();
        renderer.render(m.scene, camera);
      }
    },
  };
  if (glMap.getLayer('landmark-models')) glMap.removeLayer('landmark-models');
  glMap.addLayer(layer, beforeId && glMap.getLayer(beforeId) ? beforeId : undefined);
  hideBuildingsUnderModels(glMap, ['building-3d', 'building-3d-custom']);
  return models.length;
}
