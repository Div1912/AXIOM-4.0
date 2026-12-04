"use client";

import type { ReactNode } from "react";
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { ReactLenis, useLenis } from "lenis/react";
import { useReducedMotion } from "motion/react";

const LENIS_OPTIONS = {
  autoRaf: true,
  lerp: 0.08,
  smoothWheel: true,
  wheelMultiplier: 0.95,
  anchors: { offset: -76 },
  allowNestedScroll: true,
  stopInertiaOnNavigate: true,
} as const;

function LenisRouteSync() {
  const pathname = usePathname();
  const lenis = useLenis();

  useEffect(() => {
    if (!lenis) return;
    if (window.location.hash) {
      lenis.scrollTo(window.location.hash, { offset: -76 });
      return;
    }
    lenis.scrollTo(0, { immediate: true });
  }, [pathname, lenis]);

  return null;
}

export function LenisProvider({ children }: { children: ReactNode }) {
  const reduced = Boolean(useReducedMotion());

  if (reduced) {
    return <>{children}</>;
  }

  return (
    <ReactLenis root options={LENIS_OPTIONS}>
      <LenisRouteSync />
      {children}
    </ReactLenis>
  );
}
