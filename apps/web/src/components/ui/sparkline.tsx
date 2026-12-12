import * as React from "react"

import { cn } from "@/lib/utils"

export type SparklineTrend = "up" | "down" | "flat"

export interface SparklineProps extends Omit<React.ComponentProps<"div">, "children" | "color"> {
  /** The readings, oldest first. */
  values: number[]
  /** A line, or a line over a soft fill. */
  variant?: "line" | "area"
  /** The direction it shows. "auto" compares the last value with the first. */
  trend?: "auto" | SparklineTrend
  /** Any CSS colour, in place of the trend's colour: for a figure where up is bad, such as spending. */
  color?: string
  /** What it shows, for screen readers, which also hear the direction. Without it the sparkline is decoration. */
  label?: string
}

const COLORS: Record<SparklineTrend, string> = {
  up: "var(--primary)",
  down: "var(--destructive)",
  flat: "var(--muted-foreground)",
}

const WORDS: Record<SparklineTrend, string> = {
  up: "trending up",
  down: "trending down",
  flat: "flat",
}

const round = (n: number) => Math.round(n * 100) / 100

/** Up, down or flat, from the first reading to the last. */
function directionOf(readings: number[]): SparklineTrend {
  const first = readings[0]
  const last = readings.at(-1)
  if (first === undefined || last === undefined || last === first) return "flat"
  return last > first ? "up" : "down"
}

/**
 * A tiny trend line with no axes, sized by its classes. The colour follows the direction, the last
 * reading gets a dot, and with a label screen readers hear the direction in words.
 */
export function Sparkline({
  values,
  variant = "line",
  trend = "auto",
  color,
  label,
  className,
  ...props
}: SparklineProps) {
  const readings = values.filter(Number.isFinite)
  const direction = trend === "auto" ? directionOf(readings) : trend
  const stroke = color ?? COLORS[direction]

  let min = Infinity
  let max = -Infinity
  for (const value of readings) {
    min = Math.min(min, value)
    max = Math.max(max, value)
  }
  // Both axes stretch to the box (0 to 100); equal readings sit on the middle line.
  const points = readings.map((value, i) => ({
    x: readings.length > 1 ? round((i / (readings.length - 1)) * 100) : 100,
    y: max === min ? 50 : round(((max - value) / (max - min)) * 100),
  }))
  const line = points.map((p, i) => `${i ? "L" : "M"}${p.x} ${p.y}`).join("")
  const end = points.at(-1)

  return (
    <div
      data-slot="sparkline"
      data-trend={direction}
      role={label ? "img" : undefined}
      aria-label={label ? `${label}, ${WORDS[direction]}` : undefined}
      aria-hidden={label ? undefined : true}
      className={cn("relative h-8 w-full", className)}
      {...props}
    >
      {/* Inset so the stroke at the highest and lowest reading and the end dot stay inside the box. */}
      <div className="absolute inset-[3px]">
        {points.length > 1 ? (
          <>
            {variant === "area" ? (
              <svg
                aria-hidden
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                className="absolute inset-0 size-full overflow-visible"
                style={{ maskImage: "linear-gradient(black, transparent)" }}
              >
                <path d={`${line}L100 100L0 100Z`} style={{ fill: stroke }} fillOpacity={0.22} />
              </svg>
            ) : null}
            <svg
              aria-hidden
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              className="absolute inset-0 size-full overflow-visible"
            >
              <path
                d={line}
                fill="none"
                style={{ stroke }}
                strokeWidth={1.5}
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
          </>
        ) : null}
        {end ? (
          <span
            aria-hidden
            className="absolute size-1.5 -translate-1/2 rounded-full"
            style={{ left: `${end.x}%`, top: `${end.y}%`, background: stroke }}
          />
        ) : null}
      </div>
    </div>
  )
}
