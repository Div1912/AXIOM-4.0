"use client";

import {
  motion,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
} from "motion/react";

export function GlobalVideoBackdrop() {
  const reduced = Boolean(useReducedMotion());
  const { scrollY } = useScroll();
  const lazyScroll = useSpring(scrollY, {
    stiffness: 65,
    damping: 22,
    mass: 0.9,
    restDelta: 0.001,
  });

  const scale = useTransform(lazyScroll, [0, 1400], [1, 1.07]);
  const y = useTransform(lazyScroll, [0, 1400], [0, -14]);

  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 z-0 pointer-events-none overflow-hidden bg-black"
    >
      <motion.div
        className="w-full h-full will-change-transform"
        style={reduced ? undefined : { scale, y }}
      >
        <video
          className="w-full h-full object-cover anim-fade-in"
          src="https://d8j0ntlcm91z4.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/hf_20260813_115057_94c3699b-0fd1-4124-bcf3-3626bb8c1f77.mp4"
          autoPlay
          muted
          loop
          playsInline
        />
      </motion.div>
    </div>
  );
}
