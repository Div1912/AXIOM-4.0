"use client";

import { useEffect, useRef } from "react";

interface Flake {
  x: number;
  y: number;
  r: number;
  speedY: number;
  driftX: number;
  phase: number;
  alpha: number;
  iceTint: boolean;
}

export function OnboardingSnowBackdrop() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    function resize() {
      if (!canvas || !ctx) return;
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    resize();

    const flakeCount = width < 640 ? 46 : 82;
    const flakes: Flake[] = Array.from({ length: flakeCount }, (_, idx) => {
      const depth = ((idx * 37) % 100) / 100;
      return {
        x: Math.random() * width,
        y: Math.random() * height,
        r: 0.9 + depth * 1.9,
        speedY: 0.28 + depth * 0.72,
        driftX: 0.14 + depth * 0.25,
        phase: Math.random() * Math.PI * 2,
        alpha: 0.14 + depth * 0.42,
        iceTint: idx % 3 === 0,
      };
    });

    function drawFrame(tick: number) {
      if (!ctx) return;
      ctx.clearRect(0, 0, width, height);

      for (const f of flakes) {
        if (!reducedMotion) {
          f.y += f.speedY;
          f.x += Math.sin(tick * 0.008 + f.phase) * f.driftX;

          if (f.y > height + 6) {
            f.y = -6;
            f.x = Math.random() * width;
          }
          if (f.x > width + 6) f.x = -6;
          if (f.x < -6) f.x = width + 6;
        }

        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fillStyle = f.iceTint
          ? `rgba(175, 221, 255, ${f.alpha})`
          : `rgba(245, 245, 242, ${f.alpha * 0.9})`;
        ctx.fill();
      }
    }

    if (reducedMotion) {
      drawFrame(0);
      window.addEventListener("resize", resize);
      return () => window.removeEventListener("resize", resize);
    }

    let rafId = 0;
    let tick = 0;

    function animate() {
      if (!document.hidden) {
        tick += 1;
        drawFrame(tick);
      }
      rafId = window.requestAnimationFrame(animate);
    }

    rafId = window.requestAnimationFrame(animate);
    window.addEventListener("resize", resize);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
    };
  }, []);

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-transparent"
    >
      {/* Translucent winter atmosphere vignette letting centered blurred flower shine behind snow */}
      <div
        className="absolute inset-0"
        style={{
          background:
            "radial-gradient(ellipse 85% 65% at 50% 50%, rgba(175, 221, 255, 0.05) 0%, rgba(10, 14, 18, 0.34) 60%, rgba(6, 8, 11, 0.65) 100%)",
        }}
      />
      {/* Architectural vertical hairlines */}
      <div className="hidden lg:block">
        {["12.6%", "37.5%", "61.9%", "86.2%"].map((left) => (
          <div
            key={left}
            className="absolute top-0 h-full w-px bg-white/[0.04]"
            style={{ left }}
          />
        ))}
      </div>
      {/* Antigravity seasonal falling snow canvas */}
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
    </div>
  );
}
