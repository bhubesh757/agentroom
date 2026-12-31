// Bhubesh's procedural office (originally components/office-scene.jsx), split out so the scene
// graph can be built and ticked without a WebGL renderer. The room is rebuilt only on a floor
// change; robots are added, moved and removed in place as the agent list changes.
import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { DOOR, SLOTS, floorLayout } from './layout.js';
import { assignSpots, diffRobots, effectFor, entryRoute, moveRoute, versionOf } from './lifecycle.js';
import { pathLength, pointAlong, spotKey } from './paths.js';

export const WALK_SPEED = 2.1; // scene units per second
const FADE_SPEED = 1.6;
const GROW_SPEED = 2.4;
const STATUS_EYE = { active: '#99f6d0', idle: '#ffc96f', away: '#99a0ae', blocked: '#ff8a8a', meeting: '#c2b3ff', fired: '#99a0ae' };

const mat = (color, roughness = 0.72, metalness = 0.06, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });

function turnTowards(cur, target, k) {
  let d = target - cur;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return cur + d * Math.min(1, k);
}

export function createOfficeWorld(floor, opts = {}) {
  const doc = opts.document ?? (typeof document !== 'undefined' ? document : null);
  const layout = floorLayout(floor);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#11141b');
  scene.fog = new THREE.Fog('#11141b', 23, 45);
  const materials = [];
  const geometries = [];
  const geoCache = new Map();
  const addMat = (m) => (materials.push(m), m);
  const addGeo = (g) => (geometries.push(g), g);
  const standard = (c, r = 0.72, metal = 0.06, extra = {}) => addMat(mat(c, r, metal, extra));
  const basic = (c, extra = {}) => addMat(new THREE.MeshBasicMaterial({ color: c, ...extra }));
  const cachedGeo = (key, make) => {
    if (!geoCache.has(key)) geoCache.set(key, addGeo(make()));
    return geoCache.get(key);
  };
  const geoBox = (w, h, d, r = 0) => cachedGeo(`b${w}|${h}|${d}|${r}`, () => (r ? new RoundedBoxGeometry(w, h, d, 3, r) : new THREE.BoxGeometry(w, h, d)));

  const hemi = new THREE.HemisphereLight('#d8d7ff', '#212631', 2.05);
  scene.add(hemi);
  const key = new THREE.DirectionalLight('#f2edff', 3.05);
  key.position.set(-5, 13, 7);
  key.castShadow = true;
  key.shadow.mapSize.set(1536, 1536);
  key.shadow.camera.left = -12; key.shadow.camera.right = 12; key.shadow.camera.top = 12; key.shadow.camera.bottom = -12; key.shadow.bias = -0.00025;
  scene.add(key);
  const violetLight = new THREE.PointLight('#8870ff', 54, 17, 2); violetLight.position.set(-6, 4, 1); scene.add(violetLight);
  const cyanLight = new THREE.PointLight('#61c9bb', 36, 14, 2); cyanLight.position.set(6, 3, -1); scene.add(cyanLight);
  const warmLight = new THREE.PointLight('#f2a66e', 18, 11, 2); warmLight.position.set(0, 3, 5); scene.add(warmLight);

  const content = new THREE.Group();
  scene.add(content);
  const pickTargets = [];
  const labels = [];

  function box(w, h, d, x, y, z, material, round = 0, parent = content, cast = true, receive = true) { const mesh = new THREE.Mesh(geoBox(w, h, d, round), material); mesh.position.set(x, y, z); mesh.castShadow = cast; mesh.receiveShadow = receive; parent.add(mesh); return mesh; }
  function cylinder(rt, rb, h, x, y, z, material, radial = 16, parent = content) { const mesh = new THREE.Mesh(cachedGeo(`c${rt}|${rb}|${h}|${radial}`, () => new THREE.CylinderGeometry(rt, rb, h, radial)), material); mesh.position.set(x, y, z); mesh.castShadow = true; mesh.receiveShadow = true; parent.add(mesh); return mesh; }
  function sphere(radius, x, y, z, material, parent = content, scale = [1, 1, 1]) { const mesh = new THREE.Mesh(cachedGeo(`s${radius}`, () => new THREE.SphereGeometry(radius, 18, 14)), material); mesh.position.set(x, y, z); mesh.scale.set(...scale); mesh.castShadow = true; parent.add(mesh); return mesh; }
  function label(className, html, x, y, z, parent = content) {
    if (!doc) return null;
    const el = doc.createElement('div');
    el.className = className;
    el.innerHTML = html;
    const obj = new CSS2DObject(el);
    obj.position.set(x, y, z);
    parent.add(obj);
    labels.push(obj);
    return { el, obj };
  }

  const show = (l, on) => { l.obj.visible = on; l.el.style.display = on ? '' : 'none'; };

  // ---------- his room shell ----------
  box(18.15, 0.5, 11.85, 0, -0.27, 0, standard('#262a34', 0.65, 0.36), 0.14, content, true, true);
  box(17.75, 0.18, 11.45, 0, 0.055, 0, standard('#20242d', 0.85, 0.03), 0.08, content, false, true);
  box(17.54, 0.12, 11.24, 0, 0.14, 0, standard('#20242d', 0.89, 0.02), 0.035, content, false, true);
  const zoneMatA = standard('#242832', 0.92, 0.01), zoneMatB = standard('#222730', 0.92, 0.01);
  box(8.2, 0.025, 4.7, -4.55, 0.214, -2.95, zoneMatA, 0.02, content, false, true);
  box(8.25, 0.025, 4.7, 4.5, 0.214, -2.95, zoneMatB, 0.02, content, false, true);
  box(8.2, 0.025, 4.7, -4.55, 0.214, 2.95, zoneMatB, 0.02, content, false, true);
  box(8.25, 0.025, 4.7, 4.5, 0.214, 2.95, zoneMatA, 0.02, content, false, true);
  const gridMat = basic('#5e6372', { transparent: true, opacity: 0.17 });
  const grid = new THREE.GridHelper(17.5, 28, '#676b79', '#494e5a'); grid.position.y = 0.225; grid.scale.z = 0.64; grid.material.dispose(); grid.material = gridMat; geometries.push(grid.geometry); content.add(grid);
  const edgeMat = standard('#4c485d', 0.42, 0.42, { emissive: '#332757', emissiveIntensity: 0.65 });
  box(17.3, 0.028, 0.035, 0, 0.24, -5.58, edgeMat, 0.012, content, false, false); box(17.3, 0.028, 0.035, 0, 0.24, 5.58, edgeMat, 0.012, content, false, false);
  box(0.035, 0.028, 11.12, -8.62, 0.24, 0, edgeMat, 0.012, content, false, false); box(0.035, 0.028, 11.12, 8.62, 0.24, 0, edgeMat, 0.012, content, false, false);

  const glass = standard('#54647b', 0.23, 0.22, { transparent: true, opacity: 0.34, emissive: '#1a283a', emissiveIntensity: 0.35 });
  const mullion = standard('#596170', 0.36, 0.55);
  for (let i = 0; i < 8; i++) { const x = -7.45 + i * 2.1; box(1.86, 2.8, 0.12, x, 1.67, -5.52, glass, 0.045, content, false, false); box(0.045, 2.95, 0.11, x + 0.98, 1.67, -5.43, mullion, 0.012, content, false, false); }
  box(17.3, 0.09, 0.18, 0, 3.12, -5.44, mullion, 0.035, content, false, false);
  box(17.3, 0.09, 0.18, 0, 0.32, -5.44, mullion, 0.035, content, false, false);
  const windowGlow = basic('#a8c9ee', { transparent: true, opacity: 0.28 });
  for (let i = 0; i < 6; i++) { const slat = box(0.018, 2.1, 0.02, -6.8 + i * 2.55, 1.66, -5.34, windowGlow, 0, content, false, false); slat.rotation.y = 0.09; }

  const partitionGlass = standard('#8192ac', 0.2, 0.26, { transparent: true, opacity: 0.18, emissive: '#303952', emissiveIntensity: 0.18 });
  const rail = standard('#566071', 0.38, 0.52);
  for (const p of layout.partitions) {
    if (p.x1 === p.x2) { const len = p.z2 - p.z1, z = (p.z1 + p.z2) / 2; box(0.075, 0.85, len, p.x1, 0.64, z, partitionGlass, 0.03, content, false, false); box(0.105, 0.055, len + 0.05, p.x1, 1.08, z, rail, 0.025, content, false, false); box(0.1, 0.06, len + 0.04, p.x1, 0.27, z, rail, 0.02, content, false, false); }
    else { const len = p.x2 - p.x1, x = (p.x1 + p.x2) / 2; box(len, 0.85, 0.075, x, 0.64, p.z1, partitionGlass, 0.03, content, false, false); box(len + 0.05, 0.055, 0.105, x, 1.08, p.z1, rail, 0.025, content, false, false); box(len + 0.04, 0.06, 0.1, x, 0.27, p.z1, rail, 0.02, content, false, false); }
  }
  const floorNames = { 1: ['MODEL LAB', 'EVALUATION BAY', 'SIGNAL ROOM'], 2: ['FOCUS PODS', 'BUILD STUDIO', 'REVIEW ROOM'], 3: ['FIELD NOTES', 'PROJECT ROOM', 'OPS HUB'], 4: ['EXECUTIVE SUITE', 'STRATEGY ROOM', 'BRIEFING BAY'] };
  const zonePositions = [[-5.1, -4.05], [4.6, -4.05], [-4.9, 5.25]];
  (floorNames[layout.id] ?? floorNames[1]).forEach((name, i) => label('room-sign', `<span>${String(i + 1).padStart(2, '0')}</span>${name}`, zonePositions[i][0], 0.37, zonePositions[i][1]));

  // ---------- desks: 6 slots, each with its own screen so typing can light it up ----------
  const deskTop = standard('#6e6260', 0.44, 0.18), deskEdge = standard('#a18d7a', 0.38, 0.46), deskLeg = standard('#434956', 0.44, 0.52);
  const execTop = standard('#4a3b36', 0.4, 0.22), execEdge = standard('#c2a27c', 0.34, 0.5);
  const chairMat = standard('#393e49', 0.52, 0.25), screenFrame = standard('#313947', 0.34, 0.46);
  const screenAccent = basic('#90aaff', { transparent: true, opacity: 0.76 }), screenMint = basic('#6ce3bb', { transparent: true, opacity: 0.72 });
  const desks = SLOTS.map((pos, slot) => {
    const ceo = layout.ceo && slot === 0;
    const g = new THREE.Group(); g.position.set(pos.x, 0, pos.z - 0.05); content.add(g);
    const w = ceo ? 2.15 : 1.85;
    box(w, 0.13, ceo ? 0.98 : 0.88, 0, 0.86, 0, ceo ? execTop : deskTop, 0.07, g); box(w + 0.03, 0.045, ceo ? 1.0 : 0.9, 0, 0.78, 0, ceo ? execEdge : deskEdge, 0.025, g, false);
    for (const dx of [-(w / 2 - 0.15), w / 2 - 0.15]) for (const dz of [-0.31, 0.31]) box(0.07, 0.72, 0.07, dx, 0.38, dz, deskLeg, 0.025, g);
    const screenMat = standard('#243954', 0.3, 0.34, { emissive: '#193b64', emissiveIntensity: 0.8 });
    box(0.72, 0.48, 0.07, 0, 1.22, -0.27, screenFrame, 0.045, g); box(0.635, 0.37, 0.018, 0, 1.225, -0.224, screenMat, 0.018, g, false);
    box(0.36, 0.013, 0.008, -0.04, 1.29, -0.209, screenAccent, 0.004, g, false); box(0.28, 0.013, 0.008, 0.035, 1.24, -0.209, screenMint, 0.004, g, false); box(0.45, 0.011, 0.008, 0.02, 1.19, -0.209, screenAccent, 0.004, g, false);
    box(0.08, 0.19, 0.08, 0, 1.025, -0.27, deskLeg, 0.02, g); box(0.36, 0.035, 0.2, 0, 0.985, -0.25, deskLeg, 0.02, g);
    box(0.44, 0.025, 0.17, -0.14, 0.94, 0.18, standard('#313540', 0.5, 0.22), 0.025, g, false);
    const cup = cylinder(0.105, 0.105, 0.09, 0.63, 0.96, 0.26, standard('#d0b183', 0.42, 0.25), 20, g); cup.rotation.x = Math.PI / 2;
    cylinder(0.025, 0.025, 0.28, -0.68, 1.0, -0.23, deskLeg, 10, g); box(0.34, 0.045, 0.22, -0.68, 1.16, -0.23, standard('#5b5668', 0.38, 0.3, { emissive: '#30274d', emissiveIntensity: 0.4 }), 0.02, g);
    const chair = new THREE.Group(); chair.position.set(0, 0, 0.84); g.add(chair);
    cylinder(0.045, 0.045, 0.35, 0, 0.35, 0, deskLeg, 12, chair); box(0.62, 0.12, 0.48, 0, 0.56, 0, chairMat, 0.08, chair); box(0.62, 0.53, 0.12, 0, 0.89, -0.18, chairMat, 0.07, chair);
    for (let j = 0; j < 5; j++) { const angle = (j * Math.PI * 2) / 5; box(0.34, 0.035, 0.055, Math.cos(angle) * 0.18, 0.21, Math.sin(angle) * 0.18, deskLeg, 0.018, chair).rotation.y = angle; }
    let hire = null;
    if (opts.onHire) {
      hire = label('desk-hire', `<button type="button" aria-label="Hire onto desk ${slot + 1}">+ Hire</button>`, 0, 1.78, 0, g);
      if (hire) {
        hire.el.style.pointerEvents = 'auto';
        hire.el.querySelector('button').addEventListener('click', (e) => { e.stopPropagation(); opts.onHire(floor, slot); });
      }
    } else hire = label('desk-hire empty', '<span>Empty desk</span>', 0, 1.78, 0, g);
    return { slot, group: g, screenMat, hire };
  });

  // CEO corner on the Command floor: rug, glass screen, sign around desk 1.
  if (layout.ceo) {
    const rug = new THREE.Mesh(cachedGeo('rug', () => new THREE.CircleGeometry(1.55, 40)), basic('#3a2f45', { transparent: true, opacity: 0.55 })); rug.rotation.x = -Math.PI / 2; rug.position.set(SLOTS[0].x, 0.23, SLOTS[0].z + 0.4); content.add(rug);
    box(0.075, 1.4, 2.0, -3.95, 0.92, -3.9, partitionGlass, 0.03, content, false, false); box(0.105, 0.055, 2.05, -3.95, 1.63, -3.9, rail, 0.025, content, false, false);
    box(1.4, 1.0, 0.1, SLOTS[0].x, 1.35, -4.75, standard('#2a2436', 0.35, 0.3, { emissive: '#3b2a5c', emissiveIntensity: 0.35 }), 0.06);
    label('room-sign ceo-sign', '<span>CEO</span>OFFICE', SLOTS[0].x, 2.05, -4.6);
  }

  // ---------- meeting table (his per-floor furniture) + seats on every floor ----------
  const centralTable = standard('#5c5361', 0.43, 0.18), conferenceBase = standard('#373b45', 0.45, 0.4), stoolMat = standard('#383d49', 0.4, 0.22);
  const t = layout.meeting.table;
  if (layout.id === 2) {
    box(2.55, 0.16, 1.35, t.x, 0.61, t.z, centralTable, 0.14); cylinder(0.12, 0.23, 0.47, t.x, 0.34, t.z, conferenceBase, 18);
    box(2.15, 1.12, 0.1, 5.5, 1.45, 3.15, standard('#293243', 0.38, 0.24, { emissive: '#142a47', emissiveIntensity: 0.3 }), 0.07); box(1.7, 0.035, 0.016, 5.5, 1.72, 3.09, screenAccent, 0.01, content, false);
  } else if (layout.id === 1) {
    box(t.w, 0.14, t.d, t.x, 0.62, t.z, centralTable, 0.12); cylinder(0.11, 0.2, 0.46, t.x, 0.34, t.z, conferenceBase, 18);
    box(2.3, 1.5, 0.12, 5.2, 1.35, -4.55, standard('#303449', 0.38, 0.36, { emissive: '#221e45', emissiveIntensity: 0.35 }), 0.07);
    box(1.86, 0.035, 0.012, 5.2, 1.65, -4.48, screenMint, 0.01, content, false);
  } else if (layout.id === 3) {
    box(t.w, 0.18, t.d, t.x, 0.64, t.z, standard('#665953', 0.44, 0.18), 0.14); cylinder(0.1, 0.22, 0.48, t.x, 0.34, t.z, conferenceBase, 18);
    for (const x of [-6.2, 5.9]) { cylinder(0.16, 0.21, 0.42, x, 0.42, 4.7, standard('#56524e', 0.5, 0.2), 18); cylinder(0.04, 0.04, 0.52, x, 0.88, 4.7, standard('#4b4e5a', 0.38, 0.4), 12); sphere(0.29, x, 1.17, 4.7, standard('#587462', 0.74, 0.02), content, [1, 1.2, 1]); }
  } else {
    box(t.w, 0.2, t.d, t.x, 0.66, t.z, standard('#6b5b50', 0.38, 0.22), 0.13); cylinder(0.13, 0.24, 0.5, t.x, 0.35, t.z, conferenceBase, 18);
    box(3.2, 1.55, 0.12, 4.9, 1.45, -4.7, standard('#263243', 0.34, 0.38, { emissive: '#293258', emissiveIntensity: 0.26 }), 0.07);
    box(2.4, 0.04, 0.018, 4.9, 1.75, -4.62, screenMint, 0.012, content, false);
  }
  layout.meeting.seats.forEach((s, i) => {
    if (layout.id === 2 && i >= 5) return;
    const g = new THREE.Group(); g.position.set(s.x, 0, s.z); g.rotation.y = Math.atan2(t.x - s.x, t.z - s.z); content.add(g);
    cylinder(0.16, 0.19, 0.06, 0, 0.39, 0, stoolMat, 16, g); box(0.28, 0.55, 0.12, 0, 0.68, -0.12, chairMat, 0.05, g);
  });
  label('room-sign zone-sign', '<span>MT</span>MEETING', t.x, 0.37, t.z + t.d / 2 + 1.25);

  // ---------- break lounge: sofa, rug, coffee machine ----------
  const lg = layout.lounge;
  const sofaMat = standard('#4b4660', 0.6, 0.12), sofaCushion = standard('#5d5776', 0.62, 0.1);
  const rugL = new THREE.Mesh(cachedGeo('lrug', () => new THREE.CircleGeometry(1.35, 36)), basic('#2c3340', { transparent: true, opacity: 0.6 })); rugL.rotation.x = -Math.PI / 2; rugL.scale.set(1.25, 0.8, 1); rugL.position.set(lg.sofa.x, 0.226, lg.sofa.z + 0.35); content.add(rugL);
  box(lg.sofa.w, 0.3, lg.sofa.d, lg.sofa.x, 0.38, lg.sofa.z, sofaMat, 0.08);
  box(lg.sofa.w, 0.5, 0.18, lg.sofa.x, 0.68, lg.sofa.z - lg.sofa.d / 2 + 0.09, sofaMat, 0.07);
  for (const dx of [-lg.sofa.w / 4, lg.sofa.w / 4]) box(lg.sofa.w / 2 - 0.06, 0.1, lg.sofa.d - 0.22, lg.sofa.x + dx, 0.57, lg.sofa.z + 0.06, sofaCushion, 0.04);
  for (const dx of [-lg.sofa.w / 2 + 0.06, lg.sofa.w / 2 - 0.06]) box(0.14, 0.42, lg.sofa.d, lg.sofa.x + dx, 0.5, lg.sofa.z, sofaMat, 0.05);
  const cm = lg.coffee;
  box(0.62, 0.9, 0.7, cm.x, 0.65, cm.z, standard('#3d4250', 0.4, 0.4), 0.05);
  box(0.5, 0.42, 0.5, cm.x, 1.32, cm.z, standard('#c9c4bd', 0.35, 0.5), 0.06);
  box(0.06, 0.12, 0.32, cm.x + (cm.x > 0 ? -0.27 : 0.27), 1.36, cm.z, standard('#2b2f39', 0.3, 0.3, { emissive: '#e8a868', emissiveIntensity: 0.5 }), 0.02);
  label('room-sign zone-sign', '<span>BR</span>BREAK', lg.sofa.x, 0.37, lg.sofa.z + 1.25);

  // ---------- entrance door ----------
  const doorMat = standard('#596170', 0.36, 0.55);
  box(0.09, 2.0, 0.12, DOOR.x - 0.62, 1.2, 5.52, doorMat, 0.02); box(0.09, 2.0, 0.12, DOOR.x + 0.62, 1.2, 5.52, doorMat, 0.02); box(1.34, 0.09, 0.12, DOOR.x, 2.2, 5.52, doorMat, 0.02);
  box(1.15, 0.02, 0.32, DOOR.x, 0.235, 5.45, basic('#6ce3bb', { transparent: true, opacity: 0.45 }), 0.008, content, false, false);
  label('room-sign zone-sign', '<span>IN</span>ENTRANCE', DOOR.x, 2.45, 5.52);

  function makePlant(x, z, scale = 1) {
    const pot = standard('#514a47', 0.64, 0.18), soil = standard('#292b2b', 0.94, 0.0), leafMats = [standard('#486653', 0.74, 0.02), standard('#57755e', 0.7, 0.02), standard('#365648', 0.78, 0.02)];
    cylinder(0.23 * scale, 0.29 * scale, 0.34 * scale, x, 0.43 * scale, z, pot, 18); cylinder(0.2 * scale, 0.2 * scale, 0.025 * scale, x, 0.61 * scale, z, soil, 18);
    for (let i = 0; i < 7; i++) { const angle = (i * Math.PI * 2) / 7; const leaf = sphere(0.2 * scale, x + Math.cos(angle) * 0.14 * scale, 0.84 * scale, z + Math.sin(angle) * 0.14 * scale, leafMats[i % 3], content, [0.58, 1.35, 0.58]); leaf.rotation.z = Math.cos(angle) * 0.42; leaf.rotation.x = Math.sin(angle) * 0.35; }
    sphere(0.2 * scale, x, 0.94 * scale, z, leafMats[1], content, [0.7, 1.45, 0.7]);
  }
  makePlant(-7.55, -4.1, 0.92); makePlant(7.5, -3.85, 0.84); makePlant(-7.5, 4.4, 0.9); makePlant(7.5, 4.35, 0.95);

  // ---------- skyline behind the glass wall ----------
  const towerMat = standard('#1b2033', 0.8, 0.2), lit = [basic('#f4c98a'), basic('#8fb4ff'), basic('#6ce3bb')];
  for (let i = 0; i < 22; i++) {
    const w = 0.7 + ((i * 7) % 5) * 0.16, h = 1.8 + ((i * 13) % 11) * 0.42, x = -11 + i * 1.04, z = -7.4 - ((i * 5) % 4) * 0.55;
    box(w, h, 0.6, x, h / 2 - 0.5, z, towerMat, 0, content, false, false);
    for (let j = 0; j < Math.floor(h / 0.5); j++) {
      if ((i + j * 3) % 4 === 0) continue;
      box(w * 0.55, 0.08, 0.02, x, -0.2 + j * 0.45, z + 0.31, lit[(i + j) % 3], 0, content, false, false);
    }
  }

  // ---------- hologram over the meeting table ----------
  const holo = new THREE.Group();
  holo.position.set(layout.meeting.table.x, 1.75, layout.meeting.table.z);
  content.add(holo);
  const holoMat = basic('#8fb4ff', { wireframe: true, transparent: true, opacity: 0.4, depthWrite: false });
  const globe = new THREE.Mesh(cachedGeo('globe', () => new THREE.IcosahedronGeometry(0.4, 1)), holoMat);
  holo.add(globe);
  const holoCore = new THREE.Mesh(cachedGeo('holocore', () => new THREE.OctahedronGeometry(0.15)), basic('#c2b3ff', { transparent: true, opacity: 0.9 }));
  holo.add(holoCore);
  const orbits = [0.58, 0.72].map((r, i) => {
    const o = new THREE.Mesh(cachedGeo(`orbit${i}`, () => new THREE.TorusGeometry(r, 0.008, 6, 64)), basic(i ? '#6ce3bb' : '#9b84f4', { transparent: true, opacity: 0.55, depthWrite: false }));
    o.rotation.x = Math.PI / 2 + (i ? -0.45 : 0.45);
    holo.add(o);
    return o;
  });
  const beam = new THREE.Mesh(cachedGeo('beam', () => new THREE.CylinderGeometry(0.5, 0.12, 1.0, 24, 1, true)), basic('#8870ff', { transparent: true, opacity: 0.08, side: THREE.DoubleSide, depthWrite: false }));
  beam.position.y = -0.55;
  holo.add(beam);

  // ---------- data motes rising from desks that are working ----------
  const moteMat = basic('#9fd4ff', { transparent: true, opacity: 0.85, depthWrite: false });
  const motes = desks.map((d) => {
    const g = new THREE.Group();
    g.visible = false;
    d.group.add(g);
    for (let k = 0; k < 10; k++) box(0.035, 0.035, 0.035, ((k * 37) % 11) / 16 - 0.32, 1.45, -0.25, moteMat, 0, g, false, false);
    return g;
  });

  // ---------- robots ----------
  const robots = new Map();
  let selectedId = null;

  function makeRobot(agent, start) {
    const rmats = [];
    const rm = (m) => (rmats.push(m), m);
    const group = new THREE.Group(); group.position.set(start.x, 0, start.z); content.add(group);
    const shell = rm(mat('#e7e7ed', 0.3, 0.22, { emissive: '#000000', emissiveIntensity: 0 })), shellBright = rm(mat('#faf9ff', 0.25, 0.16)), seam = rm(mat('#8c91a1', 0.4, 0.4)), visor = rm(mat('#242838', 0.26, 0.28, { emissive: '#11162a', emissiveIntensity: 0.3 }));
    const glow = rm(mat(agent.color, 0.32, 0.12, { emissive: agent.color, emissiveIntensity: 0.52 }));
    const eye = rm(new THREE.MeshBasicMaterial({ color: STATUS_EYE[agent.status] ?? STATUS_EYE.idle }));
    const body = new THREE.Group(); group.add(body);
    box(0.43, 0.49, 0.31, 0, 0.72, 0, shell, 0.11, body); box(0.31, 0.09, 0.325, 0, 0.63, 0.012, glow, 0.035, body, false);
    box(0.46, 0.33, 0.37, 0, 1.15, 0.015, shellBright, 0.12, body); box(0.36, 0.13, 0.025, 0, 1.16, 0.205, visor, 0.055, body, false);
    sphere(0.035, -0.085, 1.16, 0.225, eye, body, [1, 0.75, 0.55]); sphere(0.035, 0.085, 1.16, 0.225, eye, body, [1, 0.75, 0.55]);
    cylinder(0.085, 0.085, 0.13, 0, 0.94, 0, seam, 14, body);
    const armL = new THREE.Group(); armL.position.set(-0.28, 0.9, 0); body.add(armL); sphere(0.09, 0, -0.12, 0, shell, armL, [0.9, 1.85, 0.9]).rotation.z = 0.18;
    const armR = new THREE.Group(); armR.position.set(0.28, 0.9, 0); body.add(armR); sphere(0.09, 0, -0.12, 0, shell, armR, [0.9, 1.85, 0.9]).rotation.z = -0.18;
    sphere(0.105, -0.3, 0.58, 0.035, shellBright, body, [0.84, 0.82, 0.84]); sphere(0.105, 0.3, 0.58, 0.035, shellBright, body, [0.84, 0.82, 0.84]);
    cylinder(0.07, 0.065, 0.27, -0.12, 0.33, 0, seam, 12, body); cylinder(0.07, 0.065, 0.27, 0.12, 0.33, 0, seam, 12, body);
    box(0.17, 0.09, 0.31, -0.12, 0.16, 0.045, shellBright, 0.035, body); box(0.17, 0.09, 0.31, 0.12, 0.16, 0.045, shellBright, 0.035, body);
    const shadowMat = rm(new THREE.MeshBasicMaterial({ color: agent.color, transparent: true, opacity: 0.11, depthWrite: false }));
    const shadow = new THREE.Mesh(cachedGeo('shadow', () => new THREE.CircleGeometry(0.55, 32)), shadowMat); shadow.rotation.x = -Math.PI / 2; shadow.position.y = 0.018; group.add(shadow);
    const ringMat = rm(new THREE.MeshBasicMaterial({ color: agent.color, transparent: true, opacity: 0.3 }));
    const ring = new THREE.Mesh(cachedGeo('ring', () => new THREE.TorusGeometry(0.41, 0.012, 6, 48)), ringMat); ring.rotation.x = Math.PI / 2; ring.position.y = 0.035; group.add(ring);
    // approval: red pulsing ring
    const alertMat = rm(new THREE.MeshBasicMaterial({ color: '#ff5d6c', transparent: true, opacity: 0 }));
    const alert = new THREE.Mesh(cachedGeo('alert', () => new THREE.TorusGeometry(0.58, 0.03, 8, 56)), alertMat); alert.rotation.x = Math.PI / 2; alert.position.y = 0.05; alert.visible = false; group.add(alert);
    // celebration: mint burst
    const burstMat = rm(new THREE.MeshBasicMaterial({ color: '#6ce3bb', transparent: true, opacity: 0, depthWrite: false }));
    const burst = new THREE.Mesh(cachedGeo('burst', () => new THREE.TorusGeometry(0.5, 0.025, 8, 56)), burstMat); burst.rotation.x = Math.PI / 2; burst.position.y = 0.3; burst.visible = false; group.add(burst);
    // thinking: glowing orb above the head
    const orbMat = rm(new THREE.MeshStandardMaterial({ color: '#c2b3ff', emissive: '#9b84f4', emissiveIntensity: 1, transparent: true, opacity: 0.92, roughness: 0.2 }));
    const orb = new THREE.Mesh(cachedGeo('orb', () => new THREE.SphereGeometry(0.11, 18, 14)), orbMat); orb.position.y = 1.55; orb.visible = false; group.add(orb);
    const target = new THREE.Mesh(cachedGeo('pick', () => new THREE.CapsuleGeometry(0.34, 0.67, 4, 8)), rm(new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })));
    target.position.y = 0.79; target.userData.agentId = agent.id; group.add(target); pickTargets.push(target);
    const tag = label(`agent-tag ${agent.status}`, `<i></i><span></span>`, 0, 1.62, 0, group);
    if (tag) tag.el.querySelector('span').textContent = agent.first;
    const alertTag = label('agent-alert', '<button type="button">Needs approval</button>', 0, 2.02, 0, group);
    if (alertTag) {
      show(alertTag, false);
      alertTag.el.style.pointerEvents = 'auto';
      alertTag.el.querySelector('button').addEventListener('click', (e) => { e.stopPropagation(); opts.onApproval?.(agent.id); });
    }
    return { id: agent.id, agent, group, body, shell, glow, eye, ring, ringMat, shadowMat, alert, alertMat, burst, burstMat, orb, orbMat, armL, armR, target, tag, alertTag, rmats, phase: (robots.size * 0.8) % 6.28, path: [start], pathLen: 0, walked: 0, spot: null, spotKey: '', version: '', cueSeq: 0, effect: null, removing: false, fade: 1, grow: 1, heading: 0 };
  }

  function setPath(rec, route, snap) {
    const from = { x: rec.group.position.x, z: rec.group.position.z };
    const path = route.length > 1 ? [from, ...route.slice(1)] : [from, route[0]];
    rec.path = path;
    rec.pathLen = pathLength(path);
    rec.walked = snap ? rec.pathLen : 0;
    if (snap) {
      const end = path[path.length - 1];
      rec.group.position.x = end.x;
      rec.group.position.z = end.z;
    }
  }

  function styleRobot(rec, agent) {
    rec.agent = agent;
    rec.eye.color.set(STATUS_EYE[agent.status] ?? STATUS_EYE.idle);
    rec.glow.color.set(agent.color); rec.glow.emissive.set(agent.color);
    rec.ringMat.color.set(agent.color); rec.shadowMat.color.set(agent.color);
    if (rec.tag) {
      rec.tag.el.className = `agent-tag ${agent.status}${selectedId === agent.id ? ' selected' : ''}`;
      rec.tag.el.querySelector('span').textContent = agent.first;
    }
    if (rec.alertTag) show(rec.alertTag, agent.state === 'blocked');
  }

  function disposeRobot(rec) {
    rec.group.traverse((o) => { if (o.isCSS2DObject) { o.element.remove(); const i = labels.indexOf(o); if (i >= 0) labels.splice(i, 1); } });
    content.remove(rec.group);
    const i = pickTargets.indexOf(rec.target); if (i >= 0) pickTargets.splice(i, 1);
    rec.rmats.forEach((m) => m.dispose());
    robots.delete(rec.id);
  }

  function refreshDesks() {
    const used = new Set([...robots.values()].filter((r) => !r.removing).map((r) => r.agent.slot));
    for (const d of desks) if (d.hire) show(d.hire, !used.has(d.slot));
  }

  /**
   * Bring the robots in line with `agents` (already filtered to this floor).
   * snap: place everyone at their spot without walking (initial load, replay scrubbing).
   * baselineSeq: cues at or below it are history and play no effect.
   */
  function syncAgents(agents, { snap = false, baselineSeq = 0 } = {}) {
    const existing = new Map([...robots.values()].filter((r) => !r.removing).map((r) => [r.id, { spotKey: r.spotKey, version: r.version }]));
    const { add, update, remove } = diffRobots(existing, agents);
    for (const { agent, spot } of add) {
      const back = robots.get(agent.id);
      if (back) disposeRobot(back); // was walking out; came back
      const { route, entering } = entryRoute(floor, agent, spot, baselineSeq);
      const rec = makeRobot(agent, route[0]);
      robots.set(agent.id, rec);
      rec.spot = spot; rec.spotKey = spotKey(spot); rec.version = versionOf(agent); rec.cueSeq = agent.cue?.seq ?? 0;
      setPath(rec, route, snap || !entering);
      if (entering && !snap) rec.grow = 0.01;
      styleRobot(rec, agent);
    }
    for (const { agent, spot, moved } of update) {
      const rec = robots.get(agent.id);
      if (moved) setPath(rec, moveRoute(floor, rec.spot, spot), snap);
      rec.spot = spot; rec.spotKey = spotKey(spot); rec.version = versionOf(agent);
      const fx = snap ? null : effectFor(rec.cueSeq, agent.cue);
      if (fx) rec.effect = { ...fx, t: 0 };
      rec.cueSeq = Math.max(rec.cueSeq, agent.cue?.seq ?? 0);
      styleRobot(rec, agent);
    }
    for (const id of remove) {
      const rec = robots.get(id);
      if (snap) { disposeRobot(rec); continue; }
      rec.removing = true;
      setPath(rec, moveRoute(floor, rec.spot, { kind: 'door' }), false);
      rec.spot = { kind: 'door' }; rec.spotKey = 'door';
      if (rec.alertTag) show(rec.alertTag, false);
    }
    refreshDesks();
  }

  function setSelected(id) {
    selectedId = id;
    for (const rec of robots.values()) if (rec.tag) rec.tag.el.classList.toggle('selected', rec.id === id);
  }

  let clock = 0;
  /** Advance all animations by dt seconds. Deterministic given the same sync calls and dts. */
  function tick(dt) {
    clock += dt;
    const typingSlots = new Set();
    for (const rec of [...robots.values()]) {
      const a = rec.agent;
      const walking = rec.walked < rec.pathLen - 1e-6;
      if (walking) {
        rec.walked = Math.min(rec.pathLen, rec.walked + dt * WALK_SPEED);
        const p = pointAlong(rec.path, rec.walked);
        rec.group.position.x = p.x; rec.group.position.z = p.z;
        rec.group.rotation.y = turnTowards(rec.group.rotation.y, p.heading, dt * 10);
      } else {
        let face = 0;
        if (rec.spot?.kind === 'desk' && (a.state === 'acting' || a.state === 'thinking')) face = Math.PI;
        else if (rec.spot?.kind === 'meeting') { const tb = layout.meeting.table; face = Math.atan2(tb.x - rec.group.position.x, tb.z - rec.group.position.z); }
        else if (rec.spot?.kind === 'break' && (rec.spot.seat % 4) >= 2) face = Math.atan2(lg.coffee.x - rec.group.position.x, lg.coffee.z - rec.group.position.z);
        rec.group.rotation.y = turnTowards(rec.group.rotation.y, face, dt * 5);
      }
      // hover and walk bob, plus a celebration hop
      let y = walking ? Math.abs(Math.sin(clock * 9 + rec.phase)) * 0.05 : Math.sin(clock * 1.4 + rec.phase) * 0.035;
      const fx = rec.effect;
      if (fx) {
        fx.t += dt * 1000;
        const k = Math.min(1, fx.t / fx.ms);
        if (fx.kind === 'celebrate') {
          y += Math.abs(Math.sin(k * Math.PI * 3)) * 0.38 * (1 - k);
          rec.burst.visible = true; rec.burst.scale.setScalar(1 + k * 2.6); rec.burstMat.opacity = 0.85 * (1 - k);
        } else if (fx.kind === 'error') {
          rec.shell.emissive.set('#ff3b4e'); rec.shell.emissiveIntensity = 0.9 * (1 - k) * (0.6 + 0.4 * Math.sin(k * Math.PI * 8));
        } else if (fx.kind === 'alert') {
          rec.alert.scale.setScalar(1 + 0.6 * (1 - k));
        }
        if (k >= 1) { rec.effect = null; rec.burst.visible = false; rec.burstMat.opacity = 0; rec.shell.emissiveIntensity = 0; }
      }
      rec.body.position.y = y;
      // blocked: red pulsing ring + label
      const blocked = a.state === 'blocked' && !rec.removing;
      rec.alert.visible = blocked || fx?.kind === 'alert';
      if (rec.alert.visible) { rec.alertMat.opacity = 0.45 + 0.35 * Math.sin(clock * 5); if (fx?.kind !== 'alert') rec.alert.scale.setScalar(1 + 0.08 * Math.sin(clock * 5)); }
      // thinking: orb above the head
      rec.orb.visible = a.state === 'thinking' && !walking && !rec.removing;
      if (rec.orb.visible) { rec.orb.position.y = 1.58 + Math.sin(clock * 3 + rec.phase) * 0.05 + y; rec.orbMat.emissiveIntensity = 0.8 + 0.6 * Math.sin(clock * 4); }
      // at the terminal: arms typing, screen brightens
      const typing = a.state === 'acting' && !walking && rec.spot?.kind === 'desk';
      if (typing) typingSlots.add(a.slot);
      rec.armL.rotation.x = typing ? -0.95 + Math.sin(clock * 18) * 0.22 : rec.armL.rotation.x * 0.85;
      rec.armR.rotation.x = typing ? -0.95 + Math.sin(clock * 18 + Math.PI) * 0.22 : rec.armR.rotation.x * 0.85;
      // status ring
      const sel = selectedId === rec.id;
      rec.ringMat.opacity = sel ? 0.9 : a.status === 'active' ? 0.38 + Math.sin(clock * 1.4 + rec.phase) * 0.16 : 0.2;
      // enter / leave
      if (rec.grow < 1) { rec.grow = Math.min(1, rec.grow + dt * GROW_SPEED); rec.group.scale.setScalar(rec.grow); }
      if (rec.removing && !walking) {
        rec.fade -= dt * FADE_SPEED;
        rec.group.scale.setScalar(Math.max(0.01, rec.fade));
        if (rec.tag) rec.tag.el.style.opacity = String(Math.max(0, rec.fade));
        if (rec.fade <= 0) { disposeRobot(rec); refreshDesks(); }
      }
    }
    const busy = [...robots.values()].some((r) => !r.removing && (r.agent.state === 'thinking' || r.agent.state === 'acting'));
    globe.rotation.y += dt * (busy ? 1.4 : 0.35);
    holoCore.rotation.y -= dt * 2;
    holoCore.scale.setScalar(busy ? 1.15 + Math.sin(clock * 5) * 0.2 : 1);
    holoMat.opacity = busy ? 0.7 : 0.35;
    orbits[0].rotation.z += dt * (busy ? 1.6 : 0.4);
    orbits[1].rotation.z -= dt * (busy ? 1.1 : 0.25);
    holo.position.y = 1.75 + Math.sin(clock * 1.2) * 0.06;
    motes.forEach((g, slot) => {
      g.visible = typingSlots.has(slot);
      if (g.visible) g.children.forEach((m, k) => { m.position.y = 1.4 + ((clock * 0.6 + k * 0.137) % 1) * 1.1; m.rotation.y += dt * 3; });
    });
    for (const d of desks) d.screenMat.emissiveIntensity = typingSlots.has(d.slot) ? 1.9 + Math.sin(clock * 12) * 0.25 : 0.8;
  }

  function dispose() {
    for (const rec of [...robots.values()]) disposeRobot(rec);
    for (const l of labels) l.element.remove();
    labels.length = 0;
    geometries.forEach((g) => g.dispose());
    materials.forEach((m) => m.dispose());
  }

  return {
    floor,
    scene,
    pickTargets,
    robots,
    desks,
    syncAgents,
    setSelected,
    tick,
    dispose,
    /** Positions for tests and debugging. */
    robotState: (id) => {
      const r = robots.get(id);
      return r ? { x: r.group.position.x, z: r.group.position.z, walking: r.walked < r.pathLen - 1e-6, removing: r.removing, effect: r.effect?.kind ?? null, orb: r.orb.visible, alert: r.alert.visible, spot: r.spotKey } : null;
    },
  };
}

export { assignSpots };
