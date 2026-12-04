"use client";

import { useRef } from "react";
import Link from "next/link";
import {
  motion,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
  type MotionValue,
} from "motion/react";

const PERIMETER_GUIDES = ["12.6%", "86.2%"];

const LAZY_SPRING = {
  stiffness: 140,
  damping: 24,
  mass: 0.6,
  restDelta: 0.0005,
} as const;

function GridLines({
  progress,
  reduced,
}: {
  progress: MotionValue<number>;
  reduced: boolean;
}) {
  const y = useTransform(progress, [0, 1], [0, 110]);
  const opacity = useTransform(progress, [0.05, 0.88], [1, 0.14]);

  return (
    <motion.div
      className="absolute inset-0 pointer-events-none will-change-transform"
      aria-hidden="true"
      style={reduced ? undefined : { y, opacity }}
    >
      {PERIMETER_GUIDES.map((left, i) => (
        <div
          key={`v-${left}`}
          className="absolute top-0 h-full w-px bg-white/[0.04] anim-grid-v"
          style={{ left, animationDelay: `${600 + i * 120}ms` }}
        />
      ))}
    </motion.div>
  );
}

export function HeroSection() {
  const sectionRef = useRef<HTMLElement>(null);
  const reduced = Boolean(useReducedMotion());

  const { scrollYProgress } = useScroll({
    target: sectionRef,
    offset: ["start start", "end start"],
  });

  const lazyProgress = useSpring(scrollYProgress, LAZY_SPRING);

  const headlineY = useTransform(lazyProgress, [0, 1], [0, 72]);
  const headlineX = useTransform(lazyProgress, [0, 1], [0, -32]);
  const headlineScale = useTransform(lazyProgress, [0, 1], [1, 0.94]);
  const headlineOpacity = useTransform(lazyProgress, [0.1, 0.84], [1, 0]);

  const ctaY = useTransform(lazyProgress, [0, 1], [0, -10]);
  const ctaX = useTransform(lazyProgress, [0, 1], [0, -42]);
  const ctaOpacity = useTransform(lazyProgress, [0.05, 0.72], [1, 0]);

  const cardY = useTransform(lazyProgress, [0, 1], [0, -24]);
  const cardX = useTransform(lazyProgress, [0, 1], [0, 38]);
  const cardScale = useTransform(lazyProgress, [0, 1], [1, 0.96]);
  const cardOpacity = useTransform(lazyProgress, [0.06, 0.75], [1, 0]);

  return (
    <section
      ref={sectionRef}
      id="top"
      aria-label="AXIOM Hero"
      className="relative w-full h-screen min-h-[640px] overflow-hidden bg-transparent border-b border-white/15 scroll-mt-0"
    >
      {/* Layer 1: Content over global background video with live lazy-scroll parallax */}
      <div className="relative z-10 w-full h-full">
        {/* Main Heading */}
        <motion.div
          className="absolute top-[128px] sm:top-[152px] md:top-[168px] left-5 md:left-[35px] max-w-[300px] sm:max-w-[420px] md:max-w-[520px] xl:max-w-[560px] will-change-transform"
          style={
            reduced
              ? undefined
              : {
                  x: headlineX,
                  y: headlineY,
                  scale: headlineScale,
                  opacity: headlineOpacity,
                }
          }
        >
          <h1
            className="font-graphik text-white font-normal leading-[1em] anim-fade-up text-[32px] sm:text-[44px] lg:text-[54px] xl:text-[60px]"
            style={{ animationDelay: "400ms" }}
          >
            Capital is decentralized. Intelligence shouldn&apos;t be fragmented.
          </h1>
        </motion.div>

        <GridLines progress={lazyProgress} reduced={reduced} />

        {/* Bottom Row */}
        <div className="absolute bottom-5 md:bottom-[35px] left-5 md:left-[35px] right-5 md:right-[35px] flex flex-col md:flex-row items-start md:items-end justify-between gap-5 md:gap-0 pointer-events-none">
          {/* Left CTA */}
          <motion.div
            className="pointer-events-auto will-change-transform"
            style={reduced ? undefined : { x: ctaX, y: ctaY, opacity: ctaOpacity }}
          >
            <Link
              href="/app/onboarding"
              className="bg-[#AFDDFF] px-[16px] md:px-[20px] py-[10px] md:py-[12px] flex items-center gap-[10px] hover:bg-[#c8e8ff] transition-colors anim-fade-up"
              style={{ animationDelay: "900ms" }}
            >
              <span className="text-black text-[16px] leading-none" aria-hidden="true">
                &#10022;
              </span>
              <span className="font-manrope text-black text-[12px] md:text-[13px] leading-[15.6px] uppercase tracking-wide">
                Launch AXIOM
              </span>
            </Link>
          </motion.div>

          {/* Right Info Card */}
          <motion.div
            className="relative max-w-[280px] hidden sm:block pointer-events-auto will-change-transform"
            style={
              reduced
                ? undefined
                : { x: cardX, y: cardY, scale: cardScale, opacity: cardOpacity }
            }
          >
            <div className="anim-slide-right" style={{ animationDelay: "1100ms" }}>
              <span className="font-manrope text-black text-[13px] leading-[15.6px] bg-[#AFDDFF] px-[6px] py-[2px] inline-block mb-[10px]">
                NOT A BOT — AN INTELLIGENCE
              </span>

              <div className="relative p-[20px]">
                <svg
                  className="absolute inset-0 w-full h-full pointer-events-none"
                  viewBox="0 0 280 168"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <polygon
                    points="0.5,0.5 279.5,0.5 279.5,167.5 30,167.5 0.5,137.5"
                    fill="none"
                    stroke="#AFDDFF"
                    strokeWidth="1"
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>

                <p className="relative font-manrope text-white text-[13px] leading-[18px] mb-[18px]">
                  AXIOM anticipates financial needs, discovers capital across
                  chains, and executes verifiable decisions under uncertainty.
                </p>

                <a
                  href="#intelligence-action"
                  className="relative font-manrope text-[#AFDDFF] text-[13px] leading-[15.6px] cursor-pointer hover:underline"
                >
                  EXPLORE_INTELLIGENCE
                </a>
              </div>
            </div>
          </motion.div>
        </div>
      </div>
    </section>
  );
}
