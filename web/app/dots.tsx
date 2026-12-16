"use client";

import { useEffect, useRef } from "react";

/** The background from my Plaid app: a grid of points on a slowly rolling surface, seen in perspective.
 *  The pointer lifts the surface where it is. Stays still for people who ask for reduced motion. */
export default function Dots() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = ref.current;
    const g = cv?.getContext("2d");
    if (!cv || !g) return;
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const COLS = 110, ROWS = 52, W = 24, D = 13;
    const CAM_Y = 2.6, CAM_Z = 8, P = Math.atan2(CAM_Y, CAM_Z), SIN = Math.sin(P), COS = Math.cos(P);
    const lift = { x: 0, z: -2 }, aim = { x: 0, z: -2 }, start = performance.now();
    let w = 0, h = 0, frame = 0;

    function draw(t: number) {
      g!.clearRect(0, 0, w, h);
      lift.x += (aim.x - lift.x) * 0.06;
      lift.z += (aim.z - lift.z) * 0.06;
      const focal = Math.max(w, h * 1.4) * 0.62, cx = w * 0.5, cy = h * 0.3;
      for (let r = 0; r < ROWS; r++) {
        const z = (r / (ROWS - 1) - 0.5) * D;
        for (let c = 0; c < COLS; c++) {
          const x = (c / (COLS - 1) - 0.5) * W;
          const wave = Math.sin(x * 0.5 + t * 0.55) * Math.cos(z * 0.65 + t * 0.45) * 0.45 + Math.sin(x * 0.16 - t * 0.3) * 0.35;
          const dx = x - lift.x, dz = z - lift.z, bump = Math.exp(-(dx * dx + dz * dz) * 0.3) * 1.2;
          const dy = wave + bump - CAM_Y, dzc = z - CAM_Z;
          const depth = -dy * SIN - dzc * COS;
          if (depth < 0.5) continue;
          const sx = cx + (x * focal) / depth, sy = cy - ((dy * COS - dzc * SIN) * focal) / depth;
          if (sx < -4 || sx > w + 4 || sy < -4 || sy > h + 4) continue;
          const e = wave + bump, s = Math.max(0.6, ((1.1 + e * 0.9) * 7) / depth);
          const a = Math.min(0.9, Math.max(0.1, 0.32 + e * 0.38)) * Math.min(1, 9 / depth);
          g!.fillStyle = e > 0.9 ? `rgba(94,230,255,${Math.min(1, a + 0.15)})` : `rgba(170,210,255,${a})`;
          g!.fillRect(sx - s / 2, sy - s / 2, s, s);
        }
      }
    }
    function size() {
      const dpr = Math.min(devicePixelRatio || 1, 2);
      w = innerWidth;
      h = innerHeight;
      cv!.width = Math.round(w * dpr);
      cv!.height = Math.round(h * dpr);
      g!.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (calm) draw(0);
    }
    const move = (e: PointerEvent) => { aim.x = ((e.clientX / w) * 2 - 1) * W * 0.4; aim.z = ((e.clientY / h) * 2 - 1) * D * 0.5; };
    const leave = () => { aim.x = 0; aim.z = -2; };
    const loop = (t: number) => { if (!document.hidden) draw((t - start) / 1000); frame = requestAnimationFrame(loop); };

    addEventListener("pointermove", move);
    document.addEventListener("pointerleave", leave);
    addEventListener("resize", size);
    size();
    if (!calm) frame = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(frame);
      removeEventListener("pointermove", move);
      document.removeEventListener("pointerleave", leave);
      removeEventListener("resize", size);
    };
  }, []);

  return <canvas ref={ref} id="net" aria-hidden="true" />;
}
