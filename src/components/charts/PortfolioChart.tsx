"use client";

import { useEffect, useRef, useState } from "react";
import {
  AreaSeries,
  ColorType,
  createChart,
  type IChartApi,
  type UTCTimestamp,
} from "lightweight-charts";
import type { PortfolioPoint, PortfolioRange } from "@/lib/treasury-overview";

interface PortfolioChartProps {
  points: PortfolioPoint[];
  range: PortfolioRange;
  currentValuationLabel: string;
  isDemo: boolean;
  valuationUnavailable: boolean;
}

export function PortfolioChart({
  points,
  range,
  currentValuationLabel,
  isDemo,
  valuationUnavailable,
}: PortfolioChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{
    value: string;
    date: string;
  } | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || points.length === 0) return;

    const chart = createChart(container, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "rgba(9, 12, 16, 0.35)" },
        textColor: "#969C98",
        fontFamily: "var(--font-geist-mono), ui-monospace, monospace",
        fontSize: 11,
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: "rgba(255, 255, 255, 0.05)" },
        horzLines: { color: "rgba(255, 255, 255, 0.06)" },
      },
      rightPriceScale: {
        borderColor: "rgba(255, 255, 255, 0.1)",
        scaleMargins: { top: 0.16, bottom: 0.12 },
      },
      timeScale: {
        borderColor: "rgba(255, 255, 255, 0.1)",
        timeVisible: range === "24H",
        secondsVisible: false,
      },
      crosshair: {
        vertLine: {
          color: "rgba(175, 221, 255, 0.35)",
          labelBackgroundColor: "#0D1116",
        },
        horzLine: {
          color: "rgba(175, 221, 255, 0.35)",
          labelBackgroundColor: "#0D1116",
        },
      },
      handleScroll: false,
      handleScale: false,
    });

    const series = chart.addSeries(AreaSeries, {
      lineColor: isDemo ? "#E5B85C" : "#AFDDFF",
      topColor: isDemo ? "rgba(229, 184, 92, 0.22)" : "rgba(175, 221, 255, 0.24)",
      bottomColor: "rgba(11, 14, 17, 0.02)",
      lineWidth: 2,
      priceLineVisible: false,
    });

    series.setData(
      points.map((pt) => ({
        time: pt.time as UTCTimestamp,
        value: pt.valueUsd,
      }))
    );

    chart.timeScale().fitContent();

    chart.subscribeCrosshairMove((param) => {
      if (!param.time || !param.seriesData.size) {
        setHoverInfo(null);
        return;
      }
      const data = param.seriesData.get(series) as { value?: number } | undefined;
      if (typeof data?.value !== "number") {
        setHoverInfo(null);
        return;
      }
      const ts = Number(param.time) * 1000;
      const dateStr = new Date(ts).toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        ...(range === "24H" ? { hour: "2-digit", minute: "2-digit" } : {}),
      });
      setHoverInfo({
        value: `$${data.value.toLocaleString("en-US", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })}`,
        date: dateStr,
      });
    });

    chartRef.current = chart;

    return () => {
      setHoverInfo(null);
      chart.remove();
      chartRef.current = null;
    };
  }, [isDemo, points, range]);

  if (points.length === 0) {
    return (
      <div className="flex h-[220px] flex-col items-center justify-center rounded-[4px] border border-dashed border-white/15 bg-black/35 px-5 text-center">
        <div className="font-mono-tabular text-[11px] uppercase tracking-wider text-[#AFDDFF]/80">
          Current Snapshot · {range} History Unavailable
        </div>
        <div className="mt-2 font-display text-xl font-semibold text-white">
          {valuationUnavailable ? "Valuation Unavailable" : currentValuationLabel}
        </div>
        <p className="mt-1.5 max-w-[46ch] text-xs leading-relaxed text-[var(--axiom-ink-secondary)]">
          Historical portfolio observations are not yet indexed for this live
          workspace. AXIOM displays verified current balances rather than
          interpolating historical curves.
        </p>
      </div>
    );
  }

  return (
    <div className="relative">
      <div className="mb-2 flex min-h-[20px] items-center justify-between font-mono-tabular text-[11px]">
        <span className="text-[var(--axiom-ink-secondary)]">
          {hoverInfo ? `Point: ${hoverInfo.date}` : `${range} valuation series`}
        </span>
        <span className={hoverInfo ? "text-white font-semibold" : "text-[#AFDDFF]"}>
          {hoverInfo ? hoverInfo.value : currentValuationLabel}
        </span>
      </div>
      <div
        ref={containerRef}
        className="h-[200px] w-full rounded-[4px] border border-white/10 bg-black/30"
        role="img"
        aria-label={`Portfolio valuation chart across ${range} window`}
      />
    </div>
  );
}
