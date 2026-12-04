---
name: AXIOM 4.0 Design System
description: Predictive and Adaptive Cross-Chain Financial Intelligence — Carbon-obsidian financial telemetry and neuro-symbolic architecture system.
colors:
  bg-primary: "#0D0F10"
  bg-secondary: "#121515"
  surface: "#171A1B"
  surface-elevated: "#1D2122"
  accent: "#D0F59A"
  accent-ink: "#0D0F10"
  ink-primary: "#F5F5F2"
  ink-secondary: "#969C98"
  border-hairline: "#2B302E"
  border-strong: "#3C4340"
  warn-signal: "#E5B85C"
  danger-halt: "#E86D6D"
typography:
  display:
    fontFamily: "Space Grotesk, system-ui, sans-serif"
    fontSize: "clamp(2.1rem, 3.3vw, 3rem)"
    fontWeight: 700
    lineHeight: 1.08
    letterSpacing: "-0.03em"
  headline:
    fontFamily: "Space Grotesk, system-ui, sans-serif"
    fontSize: "clamp(2rem, 3.4vw, 3rem)"
    fontWeight: 700
    lineHeight: 1.1
    letterSpacing: "-0.025em"
  title:
    fontFamily: "Space Grotesk, system-ui, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 600
    lineHeight: 1.3
  body:
    fontFamily: "Geist, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.6
  label:
    fontFamily: "Geist Mono, ui-monospace, monospace"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.4
rounded:
  sm: "4px"
  md: "6px"
  lg: "8px"
spacing:
  gutter: "clamp(1rem, 3vw, 2rem)"
  section-y: "5rem"
  max-container: "82.5rem"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-ink}"
    rounded: "{rounded.sm}"
    padding: "0 1.5rem"
    height: "48px"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink-primary}"
    rounded: "{rounded.sm}"
    padding: "0 1.25rem"
    height: "48px"
---

# Design System: AXIOM 4.0

## Overview

**Creative North Star: "The Verifiable Ledger Schematic"**

AXIOM's visual language prioritizes institutional clarity, numerical precision, and restrained financial hierarchy over decorative Web3 hype. Built around a carbon-obsidian ground (`#0D0F10`) and crisp hairline grids (`#2B302E`), surfaces step quietly through luminance shifts (`#121515` -> `#171A1B` -> `#1D2122`) while reserving surgical lime (`#D0F59A`) strictly for active execution paths, primary calls to action, and verified financial states.

**Key Characteristics:**
- Asymmetric 12-column editorial compositions capped at `82.5rem` (`1320px`).
- Tabular numeric alignment (`font-variant-numeric: tabular-nums`) across every USDC balance, slippage bound, and EVSI readout.
- Zero glowing neon orbs, floating coins, cartoon avatars, or repetitive SaaS card grids.

## Colors

### Primary
- **Obsidian Carbon** (`#0D0F10`): Root canvas and high-contrast schematic frame background.
- **Signal Lime** (`#D0F59A`): Primary action fills, active node conduits, and verified settlement indicators.

### Neutral
- **Deep Slate** (`#121515`): Alternating section ground separating analytical workspaces from editorial text.
- **Graphite Surface** (`#171A1B`): Interactive cards, workspace tabs, and boundary containers.
- **Ivory Ink** (`#F5F5F2`): Primary headlines, financial figures, and active interactive labels.
- **Muted Sage** (`#969C98`): Supporting copy, secondary metadata, and table captions (>= 4.5:1 AA contrast).
- **Hairline Olive-Grey** (`#2B302E`): 1px structural borders and divider rules.

**The Signal Discipline Rule.** Primary accent `#D0F59A` never blankets full sections or inactive cards; its visual scarcity directs immediate focus to verified strategy paths and primary actions.

## Typography

**Display Font:** Space Grotesk (`--font-space-grotesk`)
**Body Font:** Geist (`--font-geist-sans`)
**Label/Mono Font:** Geist Mono (`--font-geist-mono`)

**Character:** Geometric confidence paired with tabular precision—editorial headlines anchor narrative hierarchy while `Geist Mono` renders deterministic figures and contract keys cleanly.

### Hierarchy
- **Display** (`700`, `clamp(2.1rem, 3.3vw, 3rem)`, `1.08`): Hero `h1` headline.
- **Headline** (`700`, `clamp(2rem, 3.4vw, 3rem)`, `1.1`): Section `h2` headings.
- **Title** (`600`, `1.125rem`, `1.3`): Module names and subsystem headers.
- **Body** (`400`, `1rem`, `1.6`): Prose paragraphs capped at ~60ch–68ch.
- **Label** (`500`, `0.75rem`, `0.06em`–`0.08em`): Telemetry tags and schema keys.

## Layout

12-column responsive CSS grid centered inside `.axiom-container` (`max-width: 82.5rem`, fluid gutter `clamp(1rem, 3vw, 2rem)`). `overflow-x: clip` enforced on `html` and `body` to preserve `position: sticky` behavior without horizontal scrollbars across `390px` to `1920px`.

## Elevation & Depth

Surfaces use crisp `1px` borders (`#2B302E` and `#3C4340`) and subtle luminance steps (`#0D0F10` -> `#121515` -> `#171A1B`) rather than heavy drop shadows or frosted blurs.

## Shapes

Sharp-geometric rectangular containers (`4px`–`8px` border radii) matching precision financial terminals.

## Components

### Buttons
- **Shape:** `4px` radius (`rounded`), `40px`–`48px` minimum hit height.
- **Primary:** `#D0F59A` fill with `#0D0F10` text; `hover:opacity-90`, `active:scale-[0.98]`, instant `:focus-visible` outline (`2px solid #D0F59A`).
- **Secondary:** `#171A1B` surface with `#3C4340` 1px border and `#F5F5F2` text.

### Navigation
- Single-row `64px` sticky top bar (`bg-[#0D0F10]/95`, `border-b border-[#2B302E]`) with custom geometric mark, 5 center routes, GitHub link, primary CTA, and Radix mobile slide-over drawer.

## Do's and Don'ts

### Do:
- **Do** enforce `tabular-nums` on every financial balance, slippage %, and EVSI metric.
- **Do** mark all workspace figures clearly as deterministic simulations when demonstrating treasury flows.
- **Do** distinguish tested Hedera/SaucerSwap/HCS & Uniswap/Unichain quote paths from proposed cross-chain transfer paths.

### Don't:
- **Don't** add `transition: all` or animate layout dimensions (`width`, `height`, `top`, `left`).
- **Don't** invent TVL figures, user counts, audit seals, or unverified commercial endorsements.
- **Don't** trigger wallet connections or private key actions on the landing surface.
