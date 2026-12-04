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

const VERTICAL_POSITIONS = ["12.6%", "37.5%", "61.9%", "86.2%"];
const HORIZONTAL_POSITIONS = ["32.7%", "71.4%"];

const CONNECTORS = [
  { x1: "38%", y1: "14%", x2: "52%", y2: "14%", delay: 1200 },
  { x1: "52%", y1: "14%", x2: "60%", y2: "27%", delay: 1400 },
  { x1: "32%", y1: "58%", x2: "20%", y2: "74%", delay: 1500 },
  { x1: "20%", y1: "74%", x2: "6%", y2: "74%", delay: 1700 },
  { x1: "78%", y1: "53%", x2: "63%", y2: "53%", delay: 1800 },
  { x1: "63%", y1: "53%", x2: "50%", y2: "63%", delay: 2000 },
];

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
  const y = useTransform(progress, [0, 1], [0, 130]);
  const scale = useTransform(progress, [0, 1], [1, 1.045]);
  const opacity = useTransform(progress, [0.05, 0.88], [1, 0.14]);

  return (
    <motion.div
      className="absolute inset-0 pointer-events-none will-change-transform"
      aria-hidden="true"
      style={reduced ? undefined : { y, scale, opacity }}
    >
      {VERTICAL_POSITIONS.map((left, i) => (
        <div
          key={`v-${left}`}
          className="absolute top-0 h-full w-px bg-white/[0.04] anim-grid-v"
          style={{ left, animationDelay: `${600 + i * 100}ms` }}
        />
      ))}

      {HORIZONTAL_POSITIONS.map((top, i) => (
        <div
          key={`h-${top}`}
          className="absolute left-0 w-full h-px bg-white/[0.04] anim-grid-h"
          style={{ top, animationDelay: `${800 + i * 150}ms` }}
        />
      ))}

      {HORIZONTAL_POSITIONS.map((top, hi) =>
        VERTICAL_POSITIONS.map((left, vi) => (
          <div
            key={`plus-${hi}-${vi}`}
            className="absolute anim-scale-in"
            style={{
              top,
              left,
              animationDelay: `${1000 + (hi * 4 + vi) * 80}ms`,
            }}
          >
            <div className="absolute w-[10px] h-px bg-white/70 -translate-x-1/2 -translate-y-1/2" />
            <div className="absolute w-px h-[10px] bg-white/70 -translate-x-1/2 -translate-y-1/2" />
          </div>
        ))
      )}
    </motion.div>
  );
}

function ConnectorLine({
  x1,
  y1,
  x2,
  y2,
  delay,
}: {
  x1: string;
  y1: string;
  x2: string;
  y2: string;
  delay: number;
}) {
  return (
    <svg
      className="absolute inset-0 w-full h-full pointer-events-none anim-fade-in"
      style={{ animationDelay: `${delay}ms` }}
    >
      <line
        x1={x1}
        y1={y1}
        x2={x2}
        y2={y2}
        stroke="rgba(255,255,255,0.25)"
        strokeWidth="1"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

function CentralNodes({
  progress,
  reduced,
}: {
  progress: MotionValue<number>;
  reduced: boolean;
}) {
  // Cluster 1: [ LIQUIDITY_HORIZON ] floats gently up & left
  const c1Y = useTransform(progress, [0, 1], [0, -78]);
  const c1X = useTransform(progress, [0, 1], [0, -32]);
  const c1Opacity = useTransform(progress, [0.12, 0.9], [1, 0]);
  const sq1Rotate = useTransform(progress, [0, 1], [0, 12]);
  const sq1Scale = useTransform(progress, [0, 1], [1, 0.86]);

  // Cluster 2: [ EVSI_PROOF_ENGINE ] glides smoothly left & gently upward
  const c2Y = useTransform(progress, [0, 1], [0, -42]);
  const c2X = useTransform(progress, [0, 1], [0, -52]);
  const c2Opacity = useTransform(progress, [0.12, 0.88], [1, 0]);
  const sq2Rotate = useTransform(progress, [0, 1], [0, -10]);
  const sq2Scale = useTransform(progress, [0, 1], [1, 0.88]);

  // Cluster 3: [ HCS_SETTLEMENT ] floats up & right
  const c3Y = useTransform(progress, [0, 1], [0, -52]);
  const c3X = useTransform(progress, [0, 1], [0, 44]);
  const c3Opacity = useTransform(progress, [0.12, 0.88], [1, 0]);
  const sq3Rotate = useTransform(progress, [0, 1], [0, 14]);
  const sq3Scale = useTransform(progress, [0, 1], [1, 0.84]);

  return (
    <div
      className="absolute inset-0 pointer-events-none hidden md:block"
      aria-hidden="true"
    >
      {/* Cluster 1 */}
      <motion.div
        className="absolute inset-0 pointer-events-none will-change-transform"
        style={reduced ? undefined : { x: c1X, y: c1Y, opacity: c1Opacity }}
      >
        {CONNECTORS.slice(0, 2).map((line, i) => (
          <ConnectorLine
            key={`conn-1-${i}`}
            x1={line.x1}
            y1={line.y1}
            x2={line.x2}
            y2={line.y2}
            delay={line.delay}
          />
        ))}
        <motion.div
          className="absolute top-[27%] left-[60%] w-[80px] h-[80px] lg:w-[100px] lg:h-[100px] will-change-transform"
          style={reduced ? undefined : { rotate: sq1Rotate, scale: sq1Scale }}
        >
          <div
            className="w-full h-full border border-white/80 anim-scale-in"
            style={{ animationDelay: "1500ms" }}
          />
        </motion.div>
        <div
          className="absolute top-[11%] left-[26%] anim-slide-left"
          style={{ animationDelay: "1100ms" }}
        >
          <span className="font-manrope text-white text-[13px] leading-[15.6px] whitespace-nowrap">
            [ LIQUIDITY_HORIZON ]
          </span>
          <p className="font-manrope text-white/50 text-[11px] leading-[14px] mt-[4px] max-w-[160px]">
            Anticipates treasury shortfalls across Hedera and Unichain.
          </p>
        </div>
      </motion.div>

      {/* Cluster 2 */}
      <motion.div
        className="absolute inset-0 pointer-events-none will-change-transform"
        style={reduced ? undefined : { x: c2X, y: c2Y, opacity: c2Opacity }}
      >
        {CONNECTORS.slice(2, 4).map((line, i) => (
          <ConnectorLine
            key={`conn-2-${i}`}
            x1={line.x1}
            y1={line.y1}
            x2={line.x2}
            y2={line.y2}
            delay={line.delay}
          />
        ))}
        <motion.div
          className="absolute top-[58%] left-[32%] w-[80px] h-[80px] lg:w-[100px] lg:h-[100px] will-change-transform"
          style={reduced ? undefined : { rotate: sq2Rotate, scale: sq2Scale }}
        >
          <div
            className="w-full h-full border border-white/80 anim-scale-in"
            style={{ animationDelay: "1800ms" }}
          />
        </motion.div>
        <div
          className="absolute top-[76%] left-[3%] anim-slide-left"
          style={{ animationDelay: "1400ms" }}
        >
          <span className="font-manrope text-white text-[13px] leading-[15.6px] whitespace-nowrap">
            [ EVSI_PROOF_ENGINE ]
          </span>
          <p className="font-manrope text-white/50 text-[11px] leading-[14px] mt-[4px] max-w-[160px]">
            Acquires x402 data via ENSv2 and challenges every strategy.
          </p>
        </div>
      </motion.div>

      {/* Cluster 3 */}
      <motion.div
        className="absolute inset-0 pointer-events-none will-change-transform"
        style={reduced ? undefined : { x: c3X, y: c3Y, opacity: c3Opacity }}
      >
        {CONNECTORS.slice(4, 6).map((line, i) => (
          <ConnectorLine
            key={`conn-3-${i}`}
            x1={line.x1}
            y1={line.y1}
            x2={line.x2}
            y2={line.y2}
            delay={line.delay}
          />
        ))}
        <motion.div
          className="absolute top-[63%] left-[50%] w-[80px] h-[80px] lg:w-[100px] lg:h-[100px] will-change-transform"
          style={reduced ? undefined : { rotate: sq3Rotate, scale: sq3Scale }}
        >
          <div
            className="w-full h-full border border-white/80 anim-scale-in"
            style={{ animationDelay: "2100ms" }}
          />
        </motion.div>
        <div
          className="absolute top-[50%] left-[78%] anim-slide-right"
          style={{ animationDelay: "1700ms" }}
        >
          <span className="font-manrope text-white text-[13px] leading-[15.6px] whitespace-nowrap">
            [ HCS_SETTLEMENT ]
          </span>
          <p className="font-manrope text-white/50 text-[11px] leading-[14px] mt-[4px] max-w-[180px]">
            Executes bounded DeFi settlement with verifiable Hedera records.
          </p>
        </div>
      </motion.div>
    </div>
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
        <CentralNodes progress={lazyProgress} reduced={reduced} />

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
