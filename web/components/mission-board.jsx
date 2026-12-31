'use client';

// Renderer, orbit controls and picking for the 3D mission board (lib/office3d/mission3d.js).
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import { createMissionWorld, layoutSteps } from '@/lib/office3d/mission3d.js';

export default function MissionBoard({ mission, names, selected, onSelect }) {
  const host = useRef(null);
  const world = useRef(null);
  const latest = useRef({});
  const [noGl, setNoGl] = useState(false);
  latest.current = { mission, names, onSelect };

  useEffect(() => {
    const mount = host.current;
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      setNoGl(true);
      return undefined;
    }
    const width = mount.clientWidth || 800, height = mount.clientHeight || 420;
    const camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 120);
    camera.position.set(0, 7.5, 13);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.8));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    mount.appendChild(renderer.domElement);
    const labels = new CSS2DRenderer();
    labels.setSize(width, height);
    labels.domElement.className = 'office-label-layer';
    labels.domElement.style.pointerEvents = 'none';
    mount.appendChild(labels.domElement);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.minDistance = 6;
    controls.maxDistance = 40;
    controls.maxPolarAngle = 1.45;
    controls.autoRotate = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    controls.autoRotateSpeed = 0.35;
    controls.addEventListener('start', () => { controls.autoRotate = false; });

    const w = createMissionWorld();
    world.current = w;
    w.sync(latest.current.mission, latest.current.names);
    // pull the camera back until the goal core and the tower both fit
    const xs = layoutSteps(latest.current.mission.steps ?? []).map((p) => p.x);
    const wide = xs.length ? Math.max(...xs) - Math.min(...xs) + 9 : 9;
    camera.position.setLength(Math.min(38, Math.max(15, (wide / 2 / Math.tan((camera.fov * Math.PI) / 360) / camera.aspect) * 1.15)));

    const ray = new THREE.Raycaster(), pointer = new THREE.Vector2();
    let down = null;
    const pointerDown = (e) => { down = { x: e.clientX, y: e.clientY }; };
    const pointerUp = (e) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
      const r = renderer.domElement.getBoundingClientRect();
      pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(pointer, camera);
      const hit = ray.intersectObjects(w.pickTargets, false)[0];
      latest.current.onSelect?.(hit ? hit.object.userData.step : null);
    };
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
    let raf, last = performance.now();
    const animate = (now) => {
      raf = requestAnimationFrame(animate);
      w.tick(Math.min(0.1, Math.max(0, (now - last) / 1000)));
      last = now;
      controls.update();
      renderer.render(w.scene, camera);
      labels.render(w.scene, camera);
    };
    raf = requestAnimationFrame(animate);
    return () => {
      cancelAnimationFrame(raf);
      resize.disconnect();
      controls.dispose();
      w.dispose();
      world.current = null;
      renderer.dispose();
      labels.domElement.remove();
      renderer.domElement.remove();
    };
  }, [mission.id]);

  useEffect(() => { world.current?.sync(mission, names); }, [mission, names]);
  useEffect(() => { world.current?.setSelected(selected); }, [selected]);

  return (
    <div className="scene-host mission-stage" ref={host} aria-label="3D mission board">
      {noGl && <div className="scene-loading"><b>3D view needs WebGL</b><small>The step list below shows the same progress.</small></div>}
    </div>
  );
}
