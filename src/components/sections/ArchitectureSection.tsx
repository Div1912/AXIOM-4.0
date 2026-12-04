"use client";

import { useState } from "react";
import { ArrowRight, ChevronDown, ChevronUp } from "lucide-react";
import { ScrollHorizonLine, ScrollReveal } from "@/components/motion/ScrollReveal";
import {
  ARCHITECTURE_THEMES,
  INTELLIGENCE_MODULES,
  type ArchitectureTheme,
} from "@/lib/axiom-data";

const NODE_LAYOUT = [
  { mod: INTELLIGENCE_MODULES[0], x: 24, y: 48, w: 162, h: 46, cx: 105, cy: 71 }, // 01
  { mod: INTELLIGENCE_MODULES[4], x: 24, y: 106, w: 162, h: 46, cx: 105, cy: 129 }, // 05
  { mod: INTELLIGENCE_MODULES[2], x: 232, y: 44, w: 164, h: 34, cx: 314, cy: 61 }, // 03
  { mod: INTELLIGENCE_MODULES[5], x: 232, y: 84, w: 164, h: 34, cx: 314, cy: 101 }, // 06
  { mod: INTELLIGENCE_MODULES[6], x: 232, y: 124, w: 164, h: 34, cx: 314, cy: 141 }, // 07
  { mod: INTELLIGENCE_MODULES[1], x: 24, y: 214, w: 162, h: 48, cx: 105, cy: 238 }, // 02
  { mod: INTELLIGENCE_MODULES[3], x: 24, y: 274, w: 162, h: 48, cx: 105, cy: 298 }, // 04
  { mod: INTELLIGENCE_MODULES[7], x: 232, y: 214, w: 164, h: 48, cx: 314, cy: 238 }, // 08
  { mod: INTELLIGENCE_MODULES[8], x: 232, y: 274, w: 164, h: 48, cx: 314, cy: 298 }, // 09
];

export function ArchitectureSection() {
  const [selectedTheme, setSelectedTheme] = useState<ArchitectureTheme | "All">(
    "All"
  );
  const [activeId, setActiveId] = useState<string>(INTELLIGENCE_MODULES[0].id);
  const [showSpec, setShowSpec] = useState<boolean>(false);

  const visibleModules =
    selectedTheme === "All"
      ? INTELLIGENCE_MODULES
      : INTELLIGENCE_MODULES.filter((m) => m.theme === selectedTheme);

  const activeModule =
    INTELLIGENCE_MODULES.find((m) => m.id === activeId) ??
    visibleModules[0] ??
    INTELLIGENCE_MODULES[0];

  const activeNodeCoord = NODE_LAYOUT.find((n) => n.mod.id === activeModule.id);

  return (
    <section
      id="architecture"
      aria-labelledby="architecture-heading"
      className="axiom-glass-section-alt relative border-b border-[var(--axiom-border)] py-20 lg:py-24"
    >
      <ScrollHorizonLine className="absolute top-0 left-0 right-0" />
      <div className="axiom-container">
        <ScrollReveal variant="up" amount={0.18}>
          <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
            <div>
              <h2
                id="architecture-heading"
                className="font-display text-[clamp(1.9rem,3.2vw,2.85rem)] font-bold leading-[1.08] tracking-[-0.025em] text-[var(--axiom-ink)]"
              >
                Nine Systems. Live Topology.
              </h2>
              <p className="mt-2 max-w-[46ch] text-sm text-[var(--axiom-ink-secondary)]">
                Click any module node on the map or grid to inspect inputs,
                outputs, and dependencies.
              </p>
            </div>

            <div
              className="flex flex-wrap gap-2"
              role="group"
              aria-label="Filter intelligence modules by architectural theme"
            >
              {(["All", ...ARCHITECTURE_THEMES] as const).map((theme) => {
                const active = selectedTheme === theme;
                return (
                  <button
                    key={theme}
                    type="button"
                    onClick={() => {
                      setSelectedTheme(theme);
                      const firstMatch =
                        theme === "All"
                          ? INTELLIGENCE_MODULES[0]
                          : INTELLIGENCE_MODULES.find((m) => m.theme === theme);
                      if (firstMatch) setActiveId(firstMatch.id);
                    }}
                    aria-pressed={active}
                    className={`min-h-[36px] rounded border px-3 text-xs font-medium transition-colors ${
                      active
                        ? "border-[var(--axiom-accent)] bg-[var(--axiom-accent)] font-semibold text-[var(--axiom-accent-ink)]"
                        : "border-[var(--axiom-border)] bg-[var(--axiom-surface)] text-[var(--axiom-ink-secondary)] hover:border-[var(--axiom-border-strong)] hover:text-[var(--axiom-ink)]"
                    }`}
                  >
                    {theme}
                  </button>
                );
              })}
            </div>
          </div>
        </ScrollReveal>

        <div className="mt-10 grid grid-cols-1 items-start gap-8 lg:grid-cols-12">
          {/* Left Sticky Interactive 9-Node Graph (6 Cols) */}
          <div className="lg:sticky lg:top-24 lg:col-span-6">
            <ScrollReveal variant="scale" delay={0.06} amount={0.15}>
              <div className="rounded-lg border border-[var(--axiom-border)] bg-[#0D0F10]/90 p-4 sm:p-5">
                <div className="flex items-center justify-between border-b border-[var(--axiom-border)] pb-3">
                  <span className="font-mono-tabular text-xs font-medium text-[var(--axiom-ink)]">
                    AXIOM // MODULE GRAPH
                  </span>
                  <span className="font-mono-tabular text-xs text-[var(--axiom-accent)]">
                    MODULE {activeModule.number}
                  </span>
                </div>

                <svg
                  viewBox="0 0 420 348"
                  className="mt-3 h-auto w-full"
                  role="img"
                  aria-label="Connected architecture diagram of AXIOM's nine intelligence modules"
                >
                  {[
                    { x: 12, y: 14, w: 186, h: 152, label: "FORESIGHT" },
                    { x: 220, y: 14, w: 188, h: 152, label: "REASONING" },
                    { x: 12, y: 182, w: 186, h: 152, label: "EXECUTION & RECOVERY" },
                    { x: 220, y: 182, w: 188, h: 152, label: "LEARNING" },
                  ].map((zone) => (
                    <g key={zone.label}>
                      <rect
                        x={zone.x}
                        y={zone.y}
                        width={zone.w}
                        height={zone.h}
                        rx="6"
                        fill="rgba(23, 26, 27, 0.32)"
                        stroke="#2B302E"
                      />
                      <text
                        x={zone.x + 10}
                        y={zone.y + 18}
                        fill="#969C98"
                        fontSize="9.5"
                        fontFamily="var(--font-geist-mono), monospace"
                      >
                        {zone.label}
                      </text>
                    </g>
                  ))}

                  {/* Animated active signal edges */}
                  {activeNodeCoord &&
                    activeModule.connectedTo.map((targetNum) => {
                      const target = NODE_LAYOUT.find(
                        (n) => n.mod.number === targetNum
                      );
                      if (!target) return null;
                      return (
                        <line
                          key={`sig-${activeModule.number}-${targetNum}`}
                          x1={activeNodeCoord.cx}
                          y1={activeNodeCoord.cy}
                          x2={target.cx}
                          y2={target.cy}
                          stroke="#7CC4FA"
                          strokeWidth="1.75"
                          className="anim-signal-flow"
                        />
                      );
                    })}

                  {/* 9 Nodes */}
                  {NODE_LAYOUT.map(({ mod, x, y, w, h }) => {
                    const isActive = mod.id === activeModule.id;
                    const isConnected = activeModule.connectedTo.includes(
                      mod.number
                    );
                    const inFilter =
                      selectedTheme === "All" || mod.theme === selectedTheme;

                    return (
                      <g
                        key={mod.id}
                        transform={`translate(${x}, ${y})`}
                        onClick={() => {
                          setSelectedTheme("All");
                          setActiveId(mod.id);
                        }}
                        className="cursor-pointer"
                        opacity={inFilter || isActive || isConnected ? 1 : 0.38}
                      >
                        <rect
                          width={w}
                          height={h}
                          rx="4"
                          fill={isActive ? "#1D2122" : "#121515"}
                          stroke={
                            isActive
                              ? "#D0F59A"
                              : isConnected
                                ? "#7CC4FA"
                                : "#2B302E"
                          }
                          strokeWidth={isActive || isConnected ? "1.5" : "1"}
                        />
                        <text
                          x="10"
                          y={h < 40 ? 21 : 19}
                          fill={isActive ? "#D0F59A" : "#969C98"}
                          fontSize="10"
                          fontWeight="600"
                          fontFamily="var(--font-geist-mono), monospace"
                        >
                          {mod.number}
                        </text>
                        <text
                          x="30"
                          y={h < 40 ? 21 : 19}
                          fill="#F5F5F2"
                          fontSize={h < 40 ? "10.5" : "11"}
                          fontWeight="600"
                          fontFamily="var(--font-geist-sans), sans-serif"
                        >
                          {mod.name.length > 21
                            ? `${mod.name.slice(0, 20)}...`
                            : mod.name}
                        </text>
                        {h >= 40 && (
                          <text
                            x="10"
                            y="36"
                            fill={isConnected ? "#7CC4FA" : "#969C98"}
                            fontSize="9.5"
                            fontFamily="var(--font-geist-mono), monospace"
                          >
                            {isActive
                              ? "INSPECTING"
                              : isConnected
                                ? "CONNECTED"
                                : mod.theme.toUpperCase()}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
              </div>
            </ScrollReveal>
          </div>

          {/* Right: Compact 3x3 Module Matrix + Focused Inspector Drawer (6 Cols) */}
          <div className="lg:col-span-6">
            <ScrollReveal variant="up" delay={0.1} amount={0.1}>
              {/* Compact Clickable Module Tiles */}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {visibleModules.map((mod) => {
                  const selected = mod.id === activeModule.id;
                  const linked = activeModule.connectedTo.includes(mod.number);
                  return (
                    <button
                      key={mod.id}
                      type="button"
                      onClick={() => setActiveId(mod.id)}
                      aria-pressed={selected}
                      className={`flex min-h-[76px] flex-col justify-between rounded-md border p-3 text-left transition-colors ${
                        selected
                          ? "border-[var(--axiom-accent)] bg-[#171A1B]/95"
                          : linked
                            ? "border-[#7CC4FA]/50 bg-[#0D0F10]/80"
                            : "border-[var(--axiom-border)] bg-[#0D0F10]/65 hover:border-[var(--axiom-border-strong)]"
                      }`}
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <span
                          className={`font-mono-tabular text-xs font-semibold ${
                            selected
                              ? "text-[var(--axiom-accent)]"
                              : linked
                                ? "text-[#7CC4FA]"
                                : "text-[var(--axiom-ink-secondary)]"
                          }`}
                        >
                          {mod.number}
                        </span>
                        <span className="font-mono-tabular text-[9px] text-[var(--axiom-ink-secondary)]">
                          {mod.theme.split(" ")[0].toUpperCase()}
                        </span>
                      </div>
                      <span className="mt-1.5 font-display text-xs font-semibold leading-snug text-[var(--axiom-ink)]">
                        {mod.name}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Active Module Blueprint Inspector */}
              <div className="mt-4 rounded-lg border border-[var(--axiom-border-strong)] bg-[#0D0F10]/90 p-5">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--axiom-border)] pb-3">
                  <div>
                    <div className="font-mono-tabular text-[11px] font-semibold text-[var(--axiom-accent)]">
                      SYSTEM {activeModule.number} {"//"} {activeModule.theme.toUpperCase()}
                    </div>
                    <h3 className="mt-0.5 font-display text-lg font-bold text-[var(--axiom-ink)]">
                      {activeModule.name}
                    </h3>
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowSpec((prev) => !prev)}
                    aria-expanded={showSpec}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] px-3 text-xs font-medium text-[var(--axiom-ink)] transition-colors hover:border-[var(--axiom-border-strong)]"
                  >
                    <span>{showSpec ? "Hide Spec" : "Deep Spec"}</span>
                    {showSpec ? (
                      <ChevronUp className="h-3.5 w-3.5 text-[var(--axiom-accent)]" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 text-[var(--axiom-ink-secondary)]" />
                    )}
                  </button>
                </div>

                <p className="mt-3 text-sm text-[var(--axiom-ink)]">
                  {activeModule.summary}
                </p>

                {showSpec && (
                  <p className="mt-3 rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] p-3 text-xs leading-relaxed text-[var(--axiom-ink-secondary)]">
                    {activeModule.technicalDetail}
                  </p>
                )}

                {/* Visual I/O Signal Flow */}
                <div className="mt-4 grid grid-cols-1 gap-3 border-t border-[var(--axiom-border)] pt-4 sm:grid-cols-2">
                  <div className="rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] p-3">
                    <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                      INPUT SIGNALS
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {activeModule.inputs.map((inp) => (
                        <span
                          key={inp}
                          className="rounded border border-[var(--axiom-border)] bg-[#0D0F10] px-2 py-0.5 font-mono-tabular text-[11px] text-[var(--axiom-ink)]"
                        >
                          {inp}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] p-3">
                    <div className="font-mono-tabular text-[10px] text-[var(--axiom-accent)]">
                      OUTPUT ARTIFACTS
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {activeModule.outputs.map((out) => (
                        <span
                          key={out}
                          className="rounded border border-[var(--axiom-accent-border)] bg-[var(--axiom-accent-dim)] px-2 py-0.5 font-mono-tabular text-[11px] text-[var(--axiom-accent)]"
                        >
                          {out}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Clickable Connected Dependencies */}
                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[var(--axiom-border)] pt-3.5 text-xs">
                  <span className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                    DOWNSTREAM LINKS:
                  </span>
                  {activeModule.connectedTo.map((num) => {
                    const targetMod = INTELLIGENCE_MODULES.find(
                      (m) => m.number === num
                    );
                    if (!targetMod) return null;
                    return (
                      <button
                        key={num}
                        type="button"
                        onClick={() => {
                          setSelectedTheme("All");
                          setActiveId(targetMod.id);
                        }}
                        className="inline-flex items-center gap-1 rounded border border-[#7CC4FA]/40 bg-[#7CC4FA]/10 px-2.5 py-1 font-mono-tabular text-[11px] text-[#7CC4FA] transition-colors hover:border-[#7CC4FA]"
                      >
                        <span>Module {num}</span>
                        <ArrowRight className="h-3 w-3" />
                      </button>
                    );
                  })}
                </div>
              </div>
            </ScrollReveal>
          </div>
        </div>
      </div>
    </section>
  );
}
