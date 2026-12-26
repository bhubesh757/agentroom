'use client';

// Bhubesh's 3D office host: renderer, orbit controls, picking and the rAF loop. The room and the
// robots live in lib/office3d/world3d.js. The room is rebuilt only when the floor changes; robots
// follow the `agents` prop (driven by backend events) without rebuilding anything.
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import { createOfficeWorld } from '@/lib/office3d/world3d.js';

function maxSeq(agents) {
  return agents.reduce((m, a) => Math.max(m, a.cue?.seq ?? 0), 0);
}

export default function OfficeScene({ floor, agents = [], snapKey = 0, selectedId = null, onSelect, onHire, onApproval, panMode, ambientMode, cameraCommand }) {
  const host = useRef(null);
  const controlsRef = useRef(null);
  const worldRef = useRef(null);
  const latest = useRef({});
  const [noGl, setNoGl] = useState(false);
  latest.current = { agents, onSelect, onHire, onApproval, snapKey };

  useEffect(() => {
    const mount = host.current;
    if (!mount) return undefined;
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    } catch {
      setNoGl(true);
      return undefined;
    }
    setNoGl(false);
    const width = mount.clientWidth || 800;
    const height = mount.clientHeight || 440;
    const camera = new THREE.PerspectiveCamera(37, width / height, 0.1, 100);
    camera.position.set(13.2, 15.8, 17.4);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.8));
    renderer.setSize(width, height);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.26;
    renderer.domElement.className = 'office-webgl';
    mount.appendChild(renderer.domElement);
    const labels = new CSS2DRenderer();
    labels.setSize(width, height);
    labels.domElement.className = 'office-label-layer';
    labels.domElement.style.pointerEvents = 'none';
    mount.appendChild(labels.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0.45, 0); controls.enableDamping = true; controls.dampingFactor = 0.065;
    controls.minDistance = 12; controls.maxDistance = 30; controls.minPolarAngle = 0.38; controls.maxPolarAngle = 1.25;
    controls.enablePan = true; controls.screenSpacePanning = true; controls.rotateSpeed = 0.52; controls.zoomSpeed = 0.72;
    controls.mouseButtons.LEFT = panMode ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
    controlsRef.current = controls;

    const world = createOfficeWorld(floor, {
      onHire: latest.current.onHire ? (f, slot) => latest.current.onHire?.(f, slot) : null,
      onApproval: (id) => latest.current.onApproval?.(id),
    });
    worldRef.current = world;
    // Everyone already in the office is placed at their spot; only cues after this point animate.
    const initial = latest.current.agents.filter((a) => a.floor === floor);
    world.syncAgents(initial, { snap: true, baselineSeq: maxSeq(latest.current.agents) });
    world.setSelected(selectedId);

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let down = null;
    function pointerDown(e) { down = { x: e.clientX, y: e.clientY }; }
    function pointerUp(e) {
      if (!down) return;
      const d = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      down = null;
      if (d > 5) return;
      const r = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - r.left) / r.width) * 2 - 1;
      pointer.y = -((e.clientY - r.top) / r.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(world.pickTargets, false);
      const id = hits.length ? hits[0].object.userData.agentId : null;
      latest.current.onSelect?.(id ? latest.current.agents.find((a) => a.id === id) ?? null : null);
    }
    renderer.domElement.addEventListener('pointerdown', pointerDown);
    renderer.domElement.addEventListener('pointerup', pointerUp);
    const resize = new ResizeObserver(() => {
      if (!mount.clientWidth || !mount.clientHeight) return;
      camera.aspect = mount.clientWidth / mount.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(mount.clientWidth, mount.clientHeight);
      labels.setSize(mount.clientWidth, mount.clientHeight);
    });
    resize.observe(mount);
    let raf;
    let last = performance.now();
    const animate = (now) => {
      raf = requestAnimationFrame(animate);
      const t = typeof now === 'number' ? now : performance.now();
      const dt = Math.min(0.1, Math.max(0, (t - last) / 1000));
      last = t;
      world.tick(dt);
      controls.update();
      renderer.render(world.scene, camera);
      labels.render(world.scene, camera);
    };
    raf = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(raf); resize.disconnect(); controls.dispose(); controlsRef.current = null; worldRef.current = null;
      renderer.domElement.removeEventListener('pointerdown', pointerDown); renderer.domElement.removeEventListener('pointerup', pointerUp);
      world.dispose();
      renderer.dispose(); labels.domElement.remove(); renderer.domElement.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [floor]);

  // Agents changed: add / move / remove robots in place. A new snapKey (replay scrub) snaps them.
  const lastSnap = useRef(snapKey);
  useEffect(() => {
    const world = worldRef.current;
    if (!world) return;
    const snap = lastSnap.current !== snapKey;
    lastSnap.current = snapKey;
    world.syncAgents(agents.filter((a) => a.floor === floor), { snap, baselineSeq: snap ? maxSeq(agents) : 0 });
  }, [agents, floor, snapKey]);

  useEffect(() => { worldRef.current?.setSelected(selectedId); }, [selectedId]);
  useEffect(() => { const controls = controlsRef.current; if (controls) controls.mouseButtons.LEFT = panMode ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE; }, [panMode]);
  useEffect(() => {
    const controls = controlsRef.current; if (!controls || !cameraCommand) return;
    const camera = controls.object;
    if (cameraCommand.type === 'reset') { camera.position.set(13.2, 15.8, 17.4); controls.target.set(0, 0.45, 0); }
    if (cameraCommand.type === 'rotate') { const offset = camera.position.clone().sub(controls.target); offset.applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2); camera.position.copy(controls.target.clone().add(offset)); }
    if (cameraCommand.type === 'in') controls.dollyIn(1.14);
    if (cameraCommand.type === 'out') controls.dollyOut(1.14);
    controls.update();
  }, [cameraCommand]);
  useEffect(() => { host.current?.classList.toggle('ambient-off', !ambientMode); }, [ambientMode]);

  return (
    <div className="scene-host" ref={host} aria-label={`Interactive 3D office, floor ${floor}`}>
      {noGl && <div className="scene-loading"><b>3D view needs WebGL</b><small>This browser could not start WebGL. The rest of AgentRoom works.</small></div>}
    </div>
  );
}
