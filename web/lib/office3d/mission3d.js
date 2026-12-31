// The 3D mission board: a goal core, one crystal per plan step (laid out by dependency depth),
// light streams along dependencies and a tower that gains a block for every finished step.
// Pure scene graph, so it can be built and ticked without a WebGL renderer.
import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';

export const STATUS_COLOR = { waiting: '#5b6072', queued: '#e5bb72', running: '#9b84f4', done: '#6ce3bb', failed: '#ff6b7a' };
const COL = 3.6;
const ROW = 2.6;

/** Positions for steps: x by dependency depth, z spread within a depth. Pure. */
export function layoutSteps(steps) {
  const depth = [];
  steps.forEach((s, i) => {
    depth[i] = (s.depends_on ?? []).reduce((m, d) => (d < i ? Math.max(m, depth[d] + 1) : m), 0);
  });
  const columns = [];
  depth.forEach((d, i) => (columns[d] ??= []).push(i));
  const out = [];
  columns.forEach((col, d) => col.forEach((i, k) => {
    out[i] = { x: (d - (columns.length - 1) / 2) * COL, z: (k - (col.length - 1) / 2) * ROW };
  }));
  return out;
}

export function createMissionWorld(opts = {}) {
  const doc = opts.document ?? (typeof document !== 'undefined' ? document : null);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#0d1017');
  scene.fog = new THREE.Fog('#0d1017', 20, 48);
  scene.add(new THREE.HemisphereLight('#cfd0ff', '#161a24', 2.1));
  const key = new THREE.DirectionalLight('#f2edff', 2.4);
  key.position.set(-4, 10, 6);
  scene.add(key);

  // starfield and floor grid stay for the life of the board
  const starGeo = new THREE.BufferGeometry();
  const stars = [];
  for (let i = 0; i < 420; i++) {
    const a = i * 2.399963, r = 14 + (i % 23);
    stars.push(Math.cos(a) * r, ((i * 7) % 19) - 4, Math.sin(a) * r);
  }
  starGeo.setAttribute('position', new THREE.Float32BufferAttribute(stars, 3));
  const starfield = new THREE.Points(starGeo, new THREE.PointsMaterial({ color: '#8f8ac9', size: 0.07, transparent: true, opacity: 0.7 }));
  scene.add(starfield);
  const grid = new THREE.GridHelper(40, 40, '#3a3560', '#232737');
  grid.position.y = -1.2;
  scene.add(grid);

  let content = new THREE.Group();
  scene.add(content);
  let nodes = [];
  let links = [];
  let blocks = [];
  let shape = '';
  let selected = null;
  let core = null;
  const pickTargets = [];

  function label(cls, x, y, z, parent) {
    if (!doc) return null;
    const el = doc.createElement('div');
    el.className = cls;
    const obj = new CSS2DObject(el);
    obj.position.set(x, y, z);
    parent.add(obj);
    return el;
  }

  function disposeGroup(group) {
    group.traverse((o) => {
      if (o.isCSS2DObject) o.element.remove();
      o.geometry?.dispose();
      o.material?.dispose();
    });
  }

  const glow = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.55, roughness: 0.25, metalness: 0.35, ...extra });

  function rebuild(mission) {
    scene.remove(content);
    disposeGroup(content);
    content = new THREE.Group();
    scene.add(content);
    nodes = [];
    links = [];
    blocks = [];
    pickTargets.length = 0;
    const steps = mission.steps ?? [];
    const pos = layoutSteps(steps);
    const minX = pos.length ? Math.min(...pos.map((p) => p.x)) : 0;
    const maxX = pos.length ? Math.max(...pos.map((p) => p.x)) : 0;

    core = new THREE.Mesh(new THREE.TorusKnotGeometry(0.5, 0.16, 96, 16), glow('#8870ff'));
    core.position.set(minX - (pos.length ? COL : 0), 0.7, 0);
    content.add(core);
    const coreTag = label('mission-tag goal', core.position.x, 1.85, 0, content);
    if (coreTag) coreTag.textContent = pos.length ? 'GOAL' : 'PLANNING…';

    steps.forEach((step, i) => {
      const group = new THREE.Group();
      group.position.set(pos[i].x, 0, pos[i].z);
      content.add(group);
      const pad = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 0.98, 0.18, 6), new THREE.MeshStandardMaterial({ color: '#1c2030', roughness: 0.5, metalness: 0.5 }));
      pad.position.y = -0.55;
      group.add(pad);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.92, 0.022, 8, 64), new THREE.MeshBasicMaterial({ color: STATUS_COLOR.waiting, transparent: true, opacity: 0.8 }));
      ring.rotation.x = Math.PI / 2;
      ring.position.y = -0.44;
      group.add(ring);
      const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.48), glow(STATUS_COLOR.waiting));
      crystal.position.y = 0.45;
      crystal.userData.step = i;
      group.add(crystal);
      pickTargets.push(crystal);
      const cage = new THREE.Mesh(new THREE.IcosahedronGeometry(0.72, 0), new THREE.MeshBasicMaterial({ color: '#9b84f4', wireframe: true, transparent: true, opacity: 0 }));
      cage.position.y = 0.45;
      group.add(cage);
      const sparks = new THREE.Group();
      sparks.position.y = 0.45;
      for (let k = 0; k < 6; k++) {
        const s = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 8), new THREE.MeshBasicMaterial({ color: '#c2b3ff' }));
        const a = (k / 6) * Math.PI * 2;
        s.position.set(Math.cos(a) * 0.95, Math.sin(a * 2) * 0.18, Math.sin(a) * 0.95);
        sparks.add(s);
      }
      sparks.visible = false;
      group.add(sparks);
      const tag = label('mission-tag', 0, 1.45, 0, group);
      nodes.push({ group, ring, crystal, cage, sparks, tag, status: 'waiting' });

      const sources = step.depends_on?.length ? step.depends_on.map((d) => ({ from: nodes[d].group.position, step: d })) : [{ from: core.position, step: -1 }];
      for (const src of sources) {
        const a = new THREE.Vector3(src.from.x, 0.4, src.from.z);
        const b = new THREE.Vector3(pos[i].x, 0.45, pos[i].z);
        const mid = a.clone().add(b).multiplyScalar(0.5);
        mid.y += 1.1;
        const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
        const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 40, 0.018, 6), new THREE.MeshBasicMaterial({ color: '#5a5290', transparent: true, opacity: 0.45 }));
        content.add(tube);
        const motes = [0, 0.33, 0.66].map((offset) => {
          const m = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 8), new THREE.MeshBasicMaterial({ color: '#c2b3ff' }));
          content.add(m);
          return { mesh: m, offset };
        });
        links.push({ curve, tube, motes, from: src.step, to: i });
      }
    });

    // the deliverable tower
    const towerX = maxX + COL;
    steps.forEach((_, i) => {
      const block = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.3, 0.9), glow('#6ce3bb', { transparent: true, opacity: 0.12, emissiveIntensity: 0.1 }));
      block.position.set(towerX, -0.95 + i * 0.36, 0);
      block.userData.baseY = block.position.y;
      content.add(block);
      blocks.push({ mesh: block, on: 0 });
    });
    if (steps.length) {
      const t = label('mission-tag goal', towerX, -0.95 + steps.length * 0.36 + 0.45, 0, content);
      if (t) t.textContent = 'BUILD';
    }
  }

  /** Bring the board in line with a mission. names: agentId -> {first, color}. */
  function sync(mission, names = {}) {
    const next = `${mission.id}|${(mission.steps ?? []).map((s) => (s.depends_on ?? []).join(',')).join(';')}`;
    if (next !== shape) {
      shape = next;
      rebuild(mission);
    }
    let done = 0;
    (mission.steps ?? []).forEach((step, i) => {
      const n = nodes[i];
      n.status = STATUS_COLOR[step.status] ? step.status : 'waiting';
      const color = STATUS_COLOR[n.status];
      n.crystal.material.color.set(color);
      n.crystal.material.emissive.set(color);
      n.ring.material.color.set(names[step.agent_id]?.color ?? color);
      n.sparks.visible = n.status === 'running';
      if (n.status === 'done') done++;
      if (n.tag) {
        n.tag.className = `mission-tag ${n.status}${selected === i ? ' selected' : ''}`;
        n.tag.textContent = `${i + 1}. ${step.title} · ${names[step.agent_id]?.first ?? 'former agent'}`;
      }
    });
    blocks.forEach((b, i) => {
      b.on = i < done ? 1 : 0;
      b.mesh.material.opacity = b.on ? 0.95 : 0.12;
      b.mesh.material.emissiveIntensity = b.on ? 0.7 : 0.1;
    });
  }

  let clock = 0;
  function tick(dt) {
    clock += dt;
    starfield.rotation.y += dt * 0.012;
    if (core) {
      core.rotation.y += dt * 0.6;
      core.rotation.x += dt * 0.25;
    }
    nodes.forEach((n, i) => {
      const running = n.status === 'running';
      n.crystal.rotation.y += dt * (running ? 2.4 : 0.5);
      n.crystal.position.y = 0.45 + Math.sin(clock * 1.8 + i) * (running ? 0.16 : 0.06);
      n.cage.rotation.y -= dt * 0.8;
      n.cage.rotation.x += dt * 0.4;
      n.cage.material.opacity = running ? 0.35 + 0.2 * Math.sin(clock * 4) : selected === i ? 0.45 : 0;
      n.sparks.rotation.y += dt * 2.2;
      n.ring.scale.setScalar(running ? 1 + 0.06 * Math.sin(clock * 5) : 1);
    });
    for (const l of links) {
      const flowing = nodes[l.to].status === 'running' || nodes[l.to].status === 'queued';
      const passed = nodes[l.to].status === 'done';
      l.tube.material.color.set(passed ? '#3f8f7a' : flowing ? '#8f79e8' : '#3a3858');
      for (const m of l.motes) {
        m.mesh.visible = flowing;
        if (flowing) m.mesh.position.copy(l.curve.getPoint((clock * 0.45 + m.offset) % 1));
      }
    }
    blocks.forEach((b, i) => {
      b.mesh.rotation.y = b.on ? Math.sin(clock * 0.8 + i * 0.4) * 0.12 : 0;
    });
  }

  return {
    scene,
    pickTargets,
    sync,
    tick,
    setSelected: (i) => {
      selected = i;
      nodes.forEach((n, k) => n.tag?.classList.toggle('selected', k === i));
    },
    state: () => ({ nodes: nodes.map((n) => n.status), links: links.length, built: blocks.filter((b) => b.on).length }),
    dispose() {
      disposeGroup(content);
      starGeo.dispose();
      starfield.material.dispose();
      grid.geometry.dispose();
    },
  };
}
