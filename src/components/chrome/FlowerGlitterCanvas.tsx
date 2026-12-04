"use client";

import { useEffect, useRef, type RefObject } from "react";
import {
  computeObjectCoverRect,
  FLOWER_EMITTERS,
  sampleFlowerPose,
} from "@/lib/flower-tracks";

interface GlitterParticle {
  active: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  size: number;
  twinklePhase: number;
  twinkleFreq: number;
  driftPhase: number;
  driftFreq: number;
  baseAlpha: number;
  isStar: boolean;
  isSilver: boolean;
}

interface FlowerGlitterCanvasProps {
  videoRef: RefObject<HTMLVideoElement | null>;
}

const MAX_POOL_SIZE = 180;

function createEmptyParticle(): GlitterParticle {
  return {
    active: false,
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    age: 0,
    life: 2,
    size: 1.5,
    twinklePhase: 0,
    twinkleFreq: 4,
    driftPhase: 0,
    driftFreq: 1.8,
    baseAlpha: 0.7,
    isStar: false,
    isSilver: false,
  };
}

function getActiveCap(viewportWidth: number): number {
  if (viewportWidth < 640) return 80;
  if (viewportWidth < 1024) return 125;
  return MAX_POOL_SIZE;
}

export function FlowerGlitterCanvas({ videoRef }: FlowerGlitterCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return;

    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    let reducedMotion = motionQuery.matches;
    let isPageHidden = document.hidden;

    const pool: GlitterParticle[] = Array.from(
      { length: MAX_POOL_SIZE },
      createEmptyParticle
    );

    let viewW = canvas.clientWidth || document.documentElement.clientWidth || window.innerWidth;
    let viewH = canvas.clientHeight || window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, viewW < 768 ? 1.5 : 2);

    const syncCanvasSize = () => {
      const nextW = canvas.clientWidth || document.documentElement.clientWidth || window.innerWidth;
      const nextH = canvas.clientHeight || window.innerHeight;
      const nextDpr = Math.min(window.devicePixelRatio || 1, nextW < 768 ? 1.5 : 2);
      if (
        nextW === viewW &&
        nextH === viewH &&
        nextDpr === dpr &&
        canvas.width === Math.max(1, Math.round(nextW * nextDpr)) &&
        canvas.height === Math.max(1, Math.round(nextH * nextDpr))
      ) {
        return;
      }
      viewW = nextW;
      viewH = nextH;
      dpr = nextDpr;
      canvas.width = Math.max(1, Math.round(viewW * dpr));
      canvas.height = Math.max(1, Math.round(viewH * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    viewW = 0;
    syncCanvasSize();

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => syncCanvasSize())
        : null;
    resizeObserver?.observe(canvas);

    let lastScrollY = window.scrollY;
    let instantVelocity = 0;
    let smoothedVelocity = 0;
    let lastScrollStamp = performance.now();

    const onScroll = () => {
      const now = performance.now();
      const dt = Math.max((now - lastScrollStamp) / 1000, 0.008);
      const nextY = window.scrollY;
      const delta = nextY - lastScrollY;
      lastScrollY = nextY;
      lastScrollStamp = now;
      // Clamp velocity spikes caused by instant jump-to-hash
      instantVelocity = Math.max(-2400, Math.min(2400, delta / dt));
    };

    const spawnGlitter = (
      originX: number,
      originY: number,
      rxPx: number,
      ryPx: number,
      scrollVel: number
    ) => {
      const cap = getActiveCap(viewW);
      let activeCount = 0;
      let slot: GlitterParticle | null = null;

      for (let i = 0; i < cap; i++) {
        if (pool[i].active) {
          activeCount++;
        } else if (!slot) {
          slot = pool[i];
        }
      }

      if (!slot || activeCount >= cap) return;

      const angle = Math.random() * Math.PI * 2;
      // Organic petal-edge spread rather than a hard geometric circle outline
      const lobeMod = 0.92 + 0.14 * Math.sin(angle * 5);
      const radialFactor = (0.54 + Math.random() * 0.56) * lobeMod;
      const sx = originX + Math.cos(angle) * rxPx * radialFactor;
      const sy = originY + Math.sin(angle) * ryPx * radialFactor;

      // Skip spawns cleanly offscreen to avoid wasting budget on cropped areas
      if (sx < -24 || sx > viewW + 24 || sy < -24 || sy > viewH + 24) return;

      const radialSpeed = 4.5 + Math.random() * 14;
      const scrollTrailVy = -Math.max(-110, Math.min(110, scrollVel * 0.055));

      slot.active = true;
      slot.x = sx;
      slot.y = sy;
      slot.vx = Math.cos(angle) * radialSpeed + (Math.random() - 0.5) * 6;
      slot.vy =
        Math.sin(angle) * radialSpeed * 0.55 +
        3.5 +
        Math.random() * 9.5 +
        scrollTrailVy * 0.25;
      slot.age = 0;
      slot.life = 1.45 + Math.random() * 1.65;
      // Strictly delicate 1-3 CSS px dust particles
      slot.size = 0.58 + Math.random() * 0.82;
      slot.twinklePhase = Math.random() * Math.PI * 2;
      slot.twinkleFreq = 3.2 + Math.random() * 4.8;
      slot.driftPhase = Math.random() * Math.PI * 2;
      slot.driftFreq = 1.1 + Math.random() * 1.6;
      slot.baseAlpha = 0.52 + Math.random() * 0.44;
      slot.isStar = Math.random() < 0.2;
      slot.isSilver = Math.random() < 0.36;
    };

    const emitAroundFlowers = (
      spawnCount: number,
      video: HTMLVideoElement,
      scrollVel: number
    ) => {
      const boxRect = video.getBoundingClientRect();
      if (boxRect.width < 2 || boxRect.height < 2) return;

      const coverRect = computeObjectCoverRect(boxRect);
      const tSec = Number.isFinite(video.currentTime) ? video.currentTime : 0;

      for (let i = 0; i < spawnCount; i++) {
        const flower = FLOWER_EMITTERS[Math.floor(Math.random() * FLOWER_EMITTERS.length)];
        const pose = sampleFlowerPose(flower, tSec);
        const cx = coverRect.left + pose.cx * coverRect.width;
        const cy = coverRect.top + pose.cy * coverRect.height;
        const rx = pose.rx * coverRect.width;
        const ry = pose.ry * coverRect.height;
        spawnGlitter(cx, cy, rx, ry, scrollVel);
      }
    };

    let rafId = 0;
    let lastFrameTime = performance.now();
    let spawnAccumulator = 0;
    let seeded = false;

    const tick = (now: number) => {
      if (reducedMotion || isPageHidden) {
        rafId = 0;
        return;
      }

      const rawDt = (now - lastFrameTime) / 1000;
      lastFrameTime = now;
      const dt = Math.min(Math.max(rawDt, 0.001), 0.05);

      // Decay instantaneous scroll velocity smoothly between scroll events
      const scrollIdleSec = (now - lastScrollStamp) / 1000;
      if (scrollIdleSec > 0.06) {
        instantVelocity *= Math.exp(-dt * 10);
      }
      smoothedVelocity +=
        (instantVelocity - smoothedVelocity) * Math.min(1, dt * 9);

      if (
        canvas.clientWidth &&
        (canvas.clientWidth !== viewW || canvas.clientHeight !== viewH)
      ) {
        syncCanvasSize();
      }

      const video = videoRef.current;

      // Seed an immediate ambient shimmer cluster around petals on first live frame
      if (!seeded && video) {
        seeded = true;
        emitAroundFlowers(viewW < 640 ? 28 : 54, video, 0);
        for (let i = 0; i < pool.length; i++) {
          if (pool[i].active) {
            pool[i].age = Math.random() * (pool[i].life * 0.55);
          }
        }
      }

      const speedMag = Math.abs(smoothedVelocity);
      const baseRate = viewW < 640 ? 24 : viewW < 1024 ? 34 : 44;
      const velocityBoost = Math.min(48, speedMag * 0.045);
      spawnAccumulator += (baseRate + velocityBoost) * dt;

      if (video && spawnAccumulator >= 1) {
        const toSpawn = Math.min(10, Math.floor(spawnAccumulator));
        spawnAccumulator -= toSpawn;
        emitAroundFlowers(toSpawn, video, smoothedVelocity);
      }

      ctx.globalCompositeOperation = "source-over";
      ctx.clearRect(0, 0, viewW, viewH);
      ctx.globalCompositeOperation = "lighter";

      const trailShiftY = -Math.max(-260, Math.min(260, smoothedVelocity * 0.12));
      const cap = getActiveCap(viewW);

      for (let i = 0; i < cap; i++) {
        const p = pool[i];
        if (!p.active) continue;

        p.age += dt;
        if (p.age >= p.life) {
          p.active = false;
          continue;
        }

        const lifeProgress = p.age / p.life;
        // Micro-turbulence + subtle trail displacement during active page scrolling
        const swayX = Math.sin(p.age * p.driftFreq + p.driftPhase) * 6.5;
        p.x += (p.vx + swayX) * dt;
        p.y += (p.vy + trailShiftY * (0.4 + lifeProgress * 0.6)) * dt;

        // Smooth fade-in and long gossamer fade-out
        const fadeIn = Math.min(1, lifeProgress / 0.16);
        const fadeOut =
          lifeProgress > 0.58 ? 1 - (lifeProgress - 0.58) / 0.42 : 1;
        const twinkle =
          0.35 +
          0.65 *
            Math.pow(
              0.5 + 0.5 * Math.sin(p.age * p.twinkleFreq + p.twinklePhase),
              2
            );

        const alpha = Math.max(
          0,
          Math.min(0.95, p.baseAlpha * fadeIn * fadeOut * twinkle)
        );
        if (alpha < 0.015) continue;

        // Pure white (#FFFFFF) or crisp neutral silver (#E2E8F0) only
        ctx.fillStyle = p.isSilver
          ? `rgba(226, 232, 240, ${alpha.toFixed(3)})`
          : `rgba(255, 255, 255, ${alpha.toFixed(3)})`;

        if (p.isStar && twinkle > 0.72) {
          // Microscopic crisp 4-point diamond glint (<= 3 CSS px span)
          const r = Math.min(1.5, p.size * 1.3);
          ctx.beginPath();
          ctx.moveTo(p.x, p.y - r);
          ctx.lineTo(p.x + r * 0.24, p.y - r * 0.24);
          ctx.lineTo(p.x + r, p.y);
          ctx.lineTo(p.x + r * 0.24, p.y + r * 0.24);
          ctx.lineTo(p.x, p.y + r);
          ctx.lineTo(p.x - r * 0.24, p.y + r * 0.24);
          ctx.lineTo(p.x - r, p.y);
          ctx.lineTo(p.x - r * 0.24, p.y - r * 0.24);
          ctx.closePath();
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (reducedMotion || isPageHidden || rafId !== 0) return;
      lastFrameTime = performance.now();
      rafId = window.requestAnimationFrame(tick);
    };

    const stopLoop = () => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const onVisibilityChange = () => {
      isPageHidden = document.hidden;
      if (isPageHidden) {
        stopLoop();
      } else {
        startLoop();
      }
    };

    const onReducedMotionChange = (event: MediaQueryListEvent) => {
      reducedMotion = event.matches;
      if (reducedMotion) {
        stopLoop();
        ctx.clearRect(0, 0, viewW, viewH);
      } else {
        startLoop();
      }
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", syncCanvasSize, { passive: true });
    document.addEventListener("visibilitychange", onVisibilityChange);
    motionQuery.addEventListener("change", onReducedMotionChange);

    if (!reducedMotion && !isPageHidden) {
      startLoop();
    }

    return () => {
      stopLoop();
      resizeObserver?.disconnect();
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", syncCanvasSize);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      motionQuery.removeEventListener("change", onReducedMotionChange);
    };
  }, [videoRef]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="fixed inset-0 z-[1] w-full h-full pointer-events-none"
    />
  );
}
