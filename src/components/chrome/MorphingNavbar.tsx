"use client";

import type { ReactNode } from "react";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  motion,
  useMotionValueEvent,
  useReducedMotion,
  useScroll,
} from "motion/react";

const NAVBAR_SPRING = {
  type: "spring",
  stiffness: 240,
  damping: 26,
  mass: 0.85,
} as const;

const SCROLL_ENTER_PX = 36;
const SCROLL_EXIT_PX = 14;

function subscribeViewportWidth(callback: () => void) {
  window.addEventListener("resize", callback, { passive: true });
  return () => window.removeEventListener("resize", callback);
}

function getViewportWidth(): number {
  return window.innerWidth;
}

function getServerViewportWidth(): number {
  return 0;
}

function computePillMaxWidth(
  viewportWidth: number,
  variant: "site" | "onboarding"
): number {
  if (viewportWidth < 640) {
    return Math.max(292, viewportWidth - 20);
  }
  if (viewportWidth < 1024) {
    return Math.min(viewportWidth - 36, variant === "site" ? 680 : 620);
  }
  if (viewportWidth < 1280) {
    return Math.min(viewportWidth - 48, variant === "site" ? 900 : 740);
  }
  return Math.min(viewportWidth - 64, variant === "site" ? 960 : 780);
}

export function useNavbarScrollState(): boolean {
  const { scrollY } = useScroll();
  const [isScrolled, setIsScrolled] = useState(false);

  // Sync initial scroll position on hash loads without triggering synchronous set-state-in-effect.
  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      setIsScrolled(window.scrollY > SCROLL_ENTER_PX);
    });
    return () => window.cancelAnimationFrame(raf);
  }, []);

  useMotionValueEvent(scrollY, "change", (latest) => {
    setIsScrolled((prev) => {
      if (!prev && latest > SCROLL_ENTER_PX) return true;
      if (prev && latest < SCROLL_EXIT_PX) return false;
      return prev;
    });
  });

  return isScrolled;
}

interface MorphingNavbarProps {
  children: ReactNode;
  isScrolled: boolean;
  variant?: "site" | "onboarding";
  positioning?: "fixed" | "sticky";
  transparentAtTop?: boolean;
  zIndexClass?: string;
}

export function MorphingNavbar({
  children,
  isScrolled,
  variant = "site",
  positioning = "fixed",
  transparentAtTop = false,
  zIndexClass = "z-40",
}: MorphingNavbarProps) {
  const reduced = Boolean(useReducedMotion());
  const [canAnimate, setCanAnimate] = useState(false);
  const viewportWidth = useSyncExternalStore(
    subscribeViewportWidth,
    getViewportWidth,
    getServerViewportWidth
  );

  // Arm spring transitions only after the initial hydration geometry settles.
  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      setCanAnimate(true);
    });
    return () => window.cancelAnimationFrame(raf);
  }, []);

  const isCompactViewport = viewportWidth > 0 && viewportWidth < 768;
  const targetMaxWidth =
    viewportWidth > 0
      ? isScrolled
        ? computePillMaxWidth(viewportWidth, variant)
        : viewportWidth
      : undefined;

  const restPaddingY =
    variant === "site" ? (isCompactViewport ? 14 : 22) : isCompactViewport ? 12 : 14;
  const scrolledPaddingY = isCompactViewport ? 8 : 9;
  const restPaddingX = isCompactViewport ? 20 : 35;
  const scrolledPaddingX = isCompactViewport ? 16 : 22;

  const restBackground = transparentAtTop
    ? "rgba(0, 0, 0, 0)"
    : "rgba(6, 8, 10, 0.82)";
  const scrolledBackground = "rgba(10, 14, 18, 0.72)";

  const restBorder = "rgba(175, 221, 255, 0)";
  const scrolledBorder = "rgba(175, 221, 255, 0.22)";

  const restShadow = "0 0 0 0 rgba(0, 0, 0, 0)";
  const scrolledShadow =
    "0 20px 44px -12px rgba(0, 0, 0, 0.82), 0 0 28px -8px rgba(175, 221, 255, 0.15), inset 0 1px 0 rgba(255, 255, 255, 0.09)";

  const restBackdropFilter = transparentAtTop
    ? "blur(0px) saturate(100%)"
    : "blur(12px) saturate(120%)";
  const scrolledBackdropFilter = "blur(20px) saturate(165%)";

  const outerClass =
    positioning === "fixed"
      ? `fixed top-0 left-0 right-0 ${zIndexClass} flex justify-center pointer-events-none`
      : `sticky top-0 left-0 right-0 ${zIndexClass} flex justify-center items-start pointer-events-none ${
          variant === "site" ? "h-[64px] md:h-[76px]" : "h-[58px] md:h-[62px]"
        }`;

  return (
    <header className={outerClass}>
      <motion.div
        initial={false}
        animate={{
          y: isScrolled ? (isCompactViewport ? 10 : 14) : 0,
          maxWidth: targetMaxWidth ?? "100%",
          borderRadius: isScrolled ? 32 : 0,
          paddingTop: isScrolled ? scrolledPaddingY : restPaddingY,
          paddingBottom: isScrolled ? scrolledPaddingY : restPaddingY,
          paddingLeft: isScrolled ? scrolledPaddingX : restPaddingX,
          paddingRight: isScrolled ? scrolledPaddingX : restPaddingX,
          backgroundColor: isScrolled ? scrolledBackground : restBackground,
          borderColor: isScrolled ? scrolledBorder : restBorder,
          boxShadow: isScrolled ? scrolledShadow : restShadow,
          backdropFilter: isScrolled
            ? scrolledBackdropFilter
            : restBackdropFilter,
        }}
        transition={reduced || !canAnimate ? { duration: 0 } : NAVBAR_SPRING}
        style={{
          borderWidth: 1,
          borderStyle: "solid",
          WebkitBackdropFilter: isScrolled
            ? scrolledBackdropFilter
            : restBackdropFilter,
          willChange: "transform, max-width, border-radius",
        }}
        className="relative w-full pointer-events-auto overflow-hidden"
      >
        {/* Full-width bottom divider shown cleanly only at rest on solid headers */}
        {!transparentAtTop && (
          <motion.span
            aria-hidden="true"
            initial={false}
            animate={{ opacity: isScrolled ? 0 : 1 }}
            transition={reduced || !canAnimate ? { duration: 0 } : { duration: 0.2 }}
            className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-white/10"
          />
        )}

        {/* Subtle luminous top rim highlight inside the morphed glass pill */}
        <motion.span
          aria-hidden="true"
          initial={false}
          animate={{ opacity: isScrolled ? 1 : 0 }}
          transition={reduced || !canAnimate ? { duration: 0 } : { duration: 0.25 }}
          className="pointer-events-none absolute inset-x-6 top-0 h-px bg-gradient-to-r from-transparent via-[#AFDDFF]/45 to-transparent"
        />

        {children}
      </motion.div>
    </header>
  );
}
