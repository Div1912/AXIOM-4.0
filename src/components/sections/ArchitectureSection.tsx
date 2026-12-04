"use client";

import { useState } from "react";
import * as Accordion from "@radix-ui/react-accordion";
import { ChevronDown } from "lucide-react";
import {
  ARCHITECTURE_THEMES,
  INTELLIGENCE_MODULES,
  type ArchitectureTheme,
} from "@/lib/axiom-data";

export function ArchitectureSection() {
  const [selectedTheme, setSelectedTheme] = useState<ArchitectureTheme | "All">(
    "All"
  );
  const [expandedId, setExpandedId] = useState<string>(
    INTELLIGENCE_MODULES[0].id
  );

  const visibleModules =
    selectedTheme === "All"
      ? INTELLIGENCE_MODULES
      : INTELLIGENCE_MODULES.filter((m) => m.theme === selectedTheme);

  const activeModule =
    INTELLIGENCE_MODULES.find((m) => m.id === expandedId) ??
    visibleModules[0] ??
    INTELLIGENCE_MODULES[0];

  return (
    <section
      id="architecture"
      aria-labelledby="architecture-heading"
      className="border-b border-[var(--axiom-border)] bg-[var(--axiom-bg-alt)] py-20 lg:py-28"
    >
      <div className="axiom-container">
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-end">
          <div className="lg:col-span-6">
            <h2
              id="architecture-heading"
              className="font-display text-[clamp(2rem,3.4vw,3rem)] font-bold leading-[1.1] tracking-[-0.025em] text-[var(--axiom-ink)]"
            >
              Nine intelligence systems. One financial objective.
            </h2>
          </div>
          <div className="lg:col-span-6 lg:flex lg:justify-end">
            {/* Theme Filter Group */}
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
                      if (firstMatch) setExpandedId(firstMatch.id);
                    }}
                    aria-pressed={active}
                    className={`min-h-[38px] rounded border px-3.5 text-xs font-medium transition-colors ${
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
        </div>

        {/* Asymmetric Layout: Left Connected Graph Map, Right Numbered Expandable Modules */}
        <div className="mt-12 grid grid-cols-1 items-start gap-8 lg:grid-cols-12">
          {/* Left Sticky Architecture Map (positioned cleanly below 64px nav) */}
          <div className="lg:sticky lg:top-24 lg:col-span-5">
            <div className="rounded-lg border border-[var(--axiom-border)] bg-[#0D0F10] p-4 sm:p-5">
              <div className="flex items-center justify-between border-b border-[var(--axiom-border)] pb-3">
                <span className="font-mono-tabular text-xs font-medium text-[var(--axiom-ink)]">
                  AXIOM 4.0 // MODULE GRAPH
                </span>
                <span className="font-mono-tabular text-xs text-[var(--axiom-accent)]">
                  MODULE {activeModule.number}
                </span>
              </div>

              <svg
                viewBox="0 0 420 350"
                className="mt-3 h-auto w-full"
                role="img"
                aria-label="Connected architecture diagram of AXIOM 4.0's nine intelligence modules"
              >
                {/* Theme Grouping Rings */}
                <rect
                  x="12"
                  y="14"
                  width="186"
                  height="152"
                  rx="6"
                  fill="rgba(23, 26, 27, 0.35)"
                  stroke="#2B302E"
                />
                <text
                  x="22"
                  y="32"
                  fill="#969C98"
                  fontSize="9.5"
                  fontFamily="var(--font-geist-mono), monospace"
                >
                  FORESIGHT
                </text>

                <rect
                  x="220"
                  y="14"
                  width="188"
                  height="152"
                  rx="6"
                  fill="rgba(23, 26, 27, 0.35)"
                  stroke="#2B302E"
                />
                <text
                  x="230"
                  y="32"
                  fill="#969C98"
                  fontSize="9.5"
                  fontFamily="var(--font-geist-mono), monospace"
                >
                  REASONING
                </text>

                <rect
                  x="12"
                  y="182"
                  width="186"
                  height="152"
                  rx="6"
                  fill="rgba(23, 26, 27, 0.35)"
                  stroke="#2B302E"
                />
                <text
                  x="22"
                  y="200"
                  fill="#969C98"
                  fontSize="9.5"
                  fontFamily="var(--font-geist-mono), monospace"
                >
                  EXECUTION &amp; RECOVERY
                </text>

                <rect
                  x="220"
                  y="182"
                  width="188"
                  height="152"
                  rx="6"
                  fill="rgba(23, 26, 27, 0.35)"
                  stroke="#2B302E"
                />
                <text
                  x="230"
                  y="200"
                  fill="#969C98"
                  fontSize="9.5"
                  fontFamily="var(--font-geist-mono), monospace"
                >
                  LEARNING
                </text>

                {/* Cross-links */}
                <path
                  d="M 105 84 L 250 84 M 105 130 L 250 130 M 105 245 L 250 105 M 295 166 L 295 220 M 250 288 L 105 130"
                  stroke="#2B302E"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                  fill="none"
                />

                {/* Render 9 Module Nodes at Deterministic Coordinates */}
                {[
                  { mod: INTELLIGENCE_MODULES[0], x: 24, y: 48, w: 162, h: 46 }, // 01
                  { mod: INTELLIGENCE_MODULES[4], x: 24, y: 106, w: 162, h: 46 }, // 05
                  { mod: INTELLIGENCE_MODULES[2], x: 232, y: 44, w: 164, h: 34 }, // 03
                  { mod: INTELLIGENCE_MODULES[5], x: 232, y: 84, w: 164, h: 34 }, // 06
                  { mod: INTELLIGENCE_MODULES[6], x: 232, y: 124, w: 164, h: 34 }, // 07
                  { mod: INTELLIGENCE_MODULES[1], x: 24, y: 214, w: 162, h: 48 }, // 02
                  { mod: INTELLIGENCE_MODULES[3], x: 24, y: 274, w: 162, h: 48 }, // 04
                  { mod: INTELLIGENCE_MODULES[7], x: 232, y: 214, w: 164, h: 48 }, // 08
                  { mod: INTELLIGENCE_MODULES[8], x: 232, y: 274, w: 164, h: 48 }, // 09
                ].map(({ mod, x, y, w, h }) => {
                  const isActive = mod.id === activeModule.id;
                  const isConnected = activeModule.connectedTo.includes(
                    mod.number
                  );
                  return (
                    <g
                      key={mod.id}
                      transform={`translate(${x}, ${y})`}
                      onClick={() => {
                        setSelectedTheme("All");
                        setExpandedId(mod.id);
                      }}
                      className="cursor-pointer"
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
                          fill="#969C98"
                          fontSize="9.5"
                          fontFamily="var(--font-geist-mono), monospace"
                        >
                          {isActive
                            ? "INSPECTING"
                            : isConnected
                              ? "LINKED INTERFACE"
                              : mod.theme.toUpperCase()}
                        </text>
                      )}
                    </g>
                  );
                })}
              </svg>

              {/* Active Module IO Summary */}
              <div className="mt-4 rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono-tabular text-xs font-semibold text-[var(--axiom-accent)]">
                    {activeModule.number}. {activeModule.name}
                  </span>
                  <span className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                    {activeModule.theme}
                  </span>
                </div>
                <div className="mt-2.5 grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                      INPUTS
                    </div>
                    <ul className="mt-1 space-y-0.5 text-[var(--axiom-ink)]">
                      {activeModule.inputs.map((i) => (
                        <li key={i}>• {i}</li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                      OUTPUTS
                    </div>
                    <ul className="mt-1 space-y-0.5 text-[var(--axiom-ink)]">
                      {activeModule.outputs.map((o) => (
                        <li key={o}>• {o}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Right: Numbered Expandable Module Index */}
          <div className="lg:col-span-7">
            <Accordion.Root
              type="single"
              collapsible
              value={expandedId}
              onValueChange={(val) => {
                if (val) setExpandedId(val);
              }}
              className="divide-y divide-[var(--axiom-border)] border-y border-[var(--axiom-border)]"
            >
              {visibleModules.map((mod) => {
                const isOpen = expandedId === mod.id;
                return (
                  <Accordion.Item
                    key={mod.id}
                    value={mod.id}
                    className={`transition-colors ${
                      isOpen ? "bg-[var(--axiom-surface)]/55" : ""
                    }`}
                  >
                    <Accordion.Header>
                      <Accordion.Trigger className="flex w-full items-start justify-between gap-4 px-4 py-5 text-left transition-colors hover:bg-[var(--axiom-surface)]/40 sm:px-5">
                        <div className="flex items-baseline gap-4">
                          <span
                            className={`font-mono-tabular text-sm font-semibold ${
                              isOpen
                                ? "text-[var(--axiom-accent)]"
                                : "text-[var(--axiom-ink-secondary)]"
                            }`}
                          >
                            {mod.number}.
                          </span>
                          <div>
                            <div className="flex flex-wrap items-center gap-2.5">
                              <h3 className="font-display text-lg font-semibold text-[var(--axiom-ink)]">
                                {mod.name}
                              </h3>
                              <span className="rounded border border-[var(--axiom-border)] bg-[var(--axiom-bg)] px-2 py-0.5 font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                                {mod.theme}
                              </span>
                            </div>
                            <p className="mt-1.5 text-sm leading-relaxed text-[var(--axiom-ink-secondary)]">
                              {mod.summary}
                            </p>
                          </div>
                        </div>
                        <ChevronDown
                          className={`mt-1 h-4 w-4 shrink-0 text-[var(--axiom-ink-secondary)] transition-transform duration-200 ${
                            isOpen ? "rotate-180 text-[var(--axiom-accent)]" : ""
                          }`}
                        />
                      </Accordion.Trigger>
                    </Accordion.Header>

                    <Accordion.Content className="px-4 pb-5 pt-1 sm:px-5 sm:pl-14">
                      <div className="rounded border border-[var(--axiom-border)] bg-[var(--axiom-bg)] p-4">
                        <p className="text-sm leading-relaxed text-[var(--axiom-ink)]">
                          {mod.technicalDetail}
                        </p>
                        <div className="mt-3 flex flex-wrap items-center gap-2 font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                          <span>Connected modules:</span>
                          {mod.connectedTo.map((targetNum) => (
                            <span
                              key={targetNum}
                              className="rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] px-2 py-0.5 text-[var(--axiom-accent)]"
                            >
                              Module {targetNum}
                            </span>
                          ))}
                        </div>
                      </div>
                    </Accordion.Content>
                  </Accordion.Item>
                );
              })}
            </Accordion.Root>
          </div>
        </div>
      </div>
    </section>
  );
}
