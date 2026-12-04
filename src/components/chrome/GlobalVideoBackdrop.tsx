"use client";

import { useRef } from "react";
import { usePathname } from "next/navigation";
import {
  motion,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
} from "motion/react";
import { FlowerGlitterCanvas } from "@/components/chrome/FlowerGlitterCanvas";

export function GlobalVideoBackdrop() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const pathname = usePathname();
  const isOnboarding = Boolean(pathname?.startsWith("/app/onboarding"));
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
        className="flex h-full w-full items-center justify-center will-change-transform"
        style={reduced || isOnboarding ? undefined : { scale, y }}
      >
        <video
          ref={videoRef}
          className={
            isOnboarding
              ? "h-full w-full object-contain object-center anim-fade-in blur-[14px] brightness-[0.85] [mask-image:radial-gradient(ellipse_78%_78%_at_50%_50%,#000_58%,transparent_100%)]"
              : "h-full w-full object-cover anim-fade-in"
          }
          src="https://d8j0ntlcm91z4.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/hf_20260813_115057_94c3699b-0fd1-4124-bcf3-3626bb8c1f77.mp4"
          autoPlay
          muted
          loop
          playsInline
        />
      </motion.div>
      {!isOnboarding && <FlowerGlitterCanvas videoRef={videoRef} />}
    </div>
  );
}
