"use client";

import { useEffect, useRef } from "react";
import {
  AreaSeries,
  ColorType,
  createChart,
  LineSeries,
  LineStyle,
  type IChartApi,
  type UTCTimestamp,
} from "lightweight-charts";
import type { ExecutionStatus } from "@/lib/axiom-simulation";

interface LiquidityTrajectoryChartProps {
  trajectoryUsdc: number[];
  status: ExecutionStatus;
  strategyName: string;
}

const BASE_TIMESTAMP = 1764840000; // Deterministic epoch anchor for T-10m simulation window

export function LiquidityTrajectoryChart({
  trajectoryUsdc,
  status,
  strategyName,
}: LiquidityTrajectoryChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const lineColor =
      status === "SELECTED"
        ? "#D0F59A"
        : status === "STANDBY"
          ? "#7CC4FA"
          : "#E86D6D";

    const topColor =
      status === "SELECTED"
        ? "rgba(208, 245, 154, 0.24)"
        : status === "STANDBY"
          ? "rgba(124, 196, 250, 0.18)"
          : "rgba(232, 109, 109, 0.16)";

    const chart = createChart(container, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "#121515" },
        textColor: "#969C98",
        fontFamily: "var(--font-geist-mono), ui-monospace, monospace",
        fontSize: 11,
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: "rgba(43, 48, 46, 0.45)" },
        horzLines: { color: "rgba(43, 48, 46, 0.45)" },
      },
      rightPriceScale: {
        borderColor: "#2B302E",
        scaleMargins: { top: 0.16, bottom: 0.12 },
      },
      timeScale: {
        borderColor: "#2B302E",
        timeVisible: true,
        secondsVisible: false,
        tickMarkFormatter: (time: number) => {
          const offsetSeconds = time - BASE_TIMESTAMP;
          const remainingMins = Math.round((600 - offsetSeconds) / 60);
          return remainingMins === 0 ? "T-0m" : `T-${remainingMins}m`;
        },
      },
      localization: {
        timeFormatter: (time: number) => {
          const offsetSeconds = time - BASE_TIMESTAMP;
          const remaining = Math.max(0, 600 - offsetSeconds);
          const mins = Math.floor(remaining / 60);
          const secs = remaining % 60;
          return `Deadline T-${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
        },
      },
      crosshair: {
        vertLine: {
          color: "rgba(245, 245, 242, 0.28)",
          labelBackgroundColor: "#171A1B",
        },
        horzLine: {
          color: "rgba(245, 245, 242, 0.28)",
          labelBackgroundColor: "#171A1B",
        },
      },
      handleScroll: false,
      handleScale: false,
    });

    const targetSeries = chart.addSeries(LineSeries, {
      color: "rgba(150, 156, 152, 0.65)",
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      priceLineVisible: false,
      lastValueVisible: true,
      title: "Required 100 USDC",
    });

    const balanceSeries = chart.addSeries(AreaSeries, {
      lineColor,
      topColor,
      bottomColor: "rgba(13, 15, 16, 0.02)",
      lineWidth: 2,
      priceLineVisible: false,
      title: strategyName,
    });

    const targetData = trajectoryUsdc.map((_, idx) => ({
      time: (BASE_TIMESTAMP + idx * 30) as UTCTimestamp,
      value: 100,
    }));

    const balanceData = trajectoryUsdc.map((val, idx) => ({
      time: (BASE_TIMESTAMP + idx * 30) as UTCTimestamp,
      value: val,
    }));

    targetSeries.setData(targetData);
    balanceSeries.setData(balanceData);
    chart.timeScale().fitContent();

    chartRef.current = chart;

    return () => {
      chart.remove();
      chartRef.current = null;
    };
  }, [trajectoryUsdc, status, strategyName]);

  return (
    <div className="relative w-full">
      <div
        ref={containerRef}
        className="h-[220px] w-full rounded border border-[var(--axiom-border)] bg-[var(--axiom-bg-alt)]"
        role="img"
        aria-label={`Simulated Hedera USDC balance trajectory across the 10-minute deadline for ${strategyName}`}
      />
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[12px] font-mono-tabular text-[var(--axiom-ink-secondary)]">
        <span>Window: T-10m to T-0m (30s intervals)</span>
        <span>Target obligation: 100.00 USDC (dashed)</span>
      </div>
    </div>
  );
}
