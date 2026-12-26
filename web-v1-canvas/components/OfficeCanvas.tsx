'use client';
import { useEffect, useRef } from 'react';
import { measure, NARROW_BELOW_PX, paint, sceneWidth } from '../lib/office/painter';
import type { World } from '../lib/office/reducer';

/** Canvas that repaints the office every animation frame from the latest world. */
export default function OfficeCanvas({ world, label }: { world: World; label: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef(world);
  worldRef.current = world;

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let raf = 0;
    const frame = () => {
      const now = Date.now();
      const w = worldRef.current;
      const cssW = Math.max(280, wrap.clientWidth);
      const narrow = cssW < NARROW_BELOW_PX;
      const size = measure(w, now, { narrow });
      const scale = cssW / sceneWidth(narrow);
      const dpr = window.devicePixelRatio || 1;
      const pxW = Math.round(cssW * dpr);
      const pxH = Math.round(size.height * scale * dpr);
      if (canvas.width !== pxW || canvas.height !== pxH) {
        canvas.width = pxW;
        canvas.height = pxH;
        canvas.style.height = `${Math.round(size.height * scale)}px`;
      }
      ctx.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
      paint(ctx, w, now, { narrow });
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div ref={wrapRef} className="canvas-wrap">
      <canvas ref={canvasRef} role="img" aria-label={label} />
    </div>
  );
}
