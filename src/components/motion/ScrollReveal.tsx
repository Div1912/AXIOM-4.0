"use client";

import type { ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";

export type RevealVariant = "up" | "left" | "right" | "scale";

const VARIANTS: Record<
  RevealVariant,
  { initial: { opacity: number; x?: number; y?: number; scale?: number }; animate: { opacity: number; x?: number; y?: number; scale?: number } }
> = {
  up: {
    initial: { opacity: 0, y: 28 },
    animate: { opacity: 1, y: 0 },
  },
  left: {
    initial: { opacity: 0, x: -24 },
    animate: { opacity: 1, x: 0 },
  },
  right: {
    initial: { opacity: 0, x: 24 },
    animate: { opacity: 1, x: 0 },
  },
  scale: {
    initial: { opacity: 0, y: 20, scale: 0.965 },
    animate: { opacity: 1, y: 0, scale: 1 },
  },
};

export function ScrollReveal({
  children,
  variant = "up",
  delay = 0,
  duration = 0.72,
  once = true,
  amount = 0.14,
  className,
}: {
  children: ReactNode;
  variant?: RevealVariant;
  delay?: number;
  duration?: number;
  once?: boolean;
  amount?: number;
  className?: string;
}) {
  const reduced = Boolean(useReducedMotion());

  if (reduced) {
    return <div className={className}>{children}</div>;
  }

  const preset = VARIANTS[variant];

  return (
    <motion.div
      className={className}
      initial={preset.initial}
      whileInView={preset.animate}
      viewport={{ once, amount }}
      transition={{
        duration,
        delay,
        ease: [0.16, 1, 0.3, 1],
      }}
    >
      {children}
    </motion.div>
  );
}

export function ScrollHorizonLine({
  once = false,
  className = "",
}: {
  once?: boolean;
  className?: string;
}) {
  const reduced = Boolean(useReducedMotion());

  if (reduced) {
    return null;
  }

  return (
    <motion.div
      aria-hidden="true"
      className={`pointer-events-none h-px w-full origin-left bg-gradient-to-r from-[#AFDDFF]/0 via-[#AFDDFF]/80 to-[#D0F59A]/50 ${className}`}
      initial={{ scaleX: 0, opacity: 0 }}
      whileInView={{ scaleX: 1, opacity: 1 }}
      viewport={{ once, amount: 0.3 }}
      transition={{ duration: 0.9, ease: [0.16, 1, 0.3, 1] }}
    />
  );
}
