import * as React from "react"

import { cn } from "@/lib/utils"
import { NumberTicker } from "@/components/ui/number-ticker"
import { Sparkline } from "@/components/ui/sparkline"

export type StatCard = {
  id: string
  /** What the figure is, such as "Net worth". */
  label: string
  value: number
  /** How the value reads. Currency shows cents only when the value has them; percent reads 0.12 as 12%. */
  format?: "currency" | "number" | "percent"
  /** Change against the previous period, as a fraction: 0.024 is up 2.4%. */
  change?: number
  /** What the change compares with, such as "vs last month". */
  changeLabel?: string
  /** Recent values, oldest first, drawn as a sparkline. */
  trend?: number[]
  /** The direction that is good news. Spending is "down". */
  goodWhen?: "up" | "down"
}

export interface StatCardsProps extends Omit<React.ComponentProps<"section">, "children"> {
  /** The cards, in order. */
  stats: StatCard[]
  /** ISO 4217 currency for values formatted as currency. */
  currency?: string
  /** Locale for every number. */
  locale?: string
}

type Direction = "up" | "down" | "flat"
type Tone = "good" | "bad" | "neutral"

const FORMATS: Record<NonNullable<StatCard["format"]>, (value: number, currency: string) => Intl.NumberFormatOptions> = {
  currency: (value, currency) =>
    Number.isInteger(value)
      ? { style: "currency", currency, minimumFractionDigits: 0, maximumFractionDigits: 0 }
      : { style: "currency", currency },
  number: () => ({ maximumFractionDigits: 2 }),
  percent: () => ({ style: "percent", maximumFractionDigits: 1 }),
}

const CHANGE: Intl.NumberFormatOptions = { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 }

// The text is mixed toward the foreground, so it keeps 4.5:1 on its tint in light and dark themes.
const BADGES: Record<Tone, string> = {
  good: "bg-[color-mix(in_srgb,var(--primary)_10%,var(--card))] text-[color-mix(in_srgb,var(--primary)_75%,var(--foreground))]",
  bad: "bg-[color-mix(in_srgb,var(--destructive)_10%,var(--card))] text-[color-mix(in_srgb,var(--destructive)_75%,var(--foreground))]",
  neutral: "bg-muted text-muted-foreground",
}

const LINES: Record<Tone, string> = {
  good: "var(--primary)",
  bad: "var(--destructive)",
  neutral: "var(--muted-foreground)",
}

const ARROWS: Record<Direction, string> = {
  up: "M6 9.5v-7M3 5.5l3-3 3 3",
  down: "M6 2.5v7M3 6.5l3 3 3-3",
  flat: "M2.5 6h7",
}

const WORDS: Record<Direction, string> = { up: "Up", down: "Down", flat: "No change" }

/** The change as printed, and its direction from the sign Intl prints, so one that rounds to zero is flat. */
function changeOf(change: number | undefined, locale: string) {
  if (change === undefined || !Number.isFinite(change)) return null
  const parts = new Intl.NumberFormat(locale, { ...CHANGE, signDisplay: "exceptZero" }).formatToParts(change)
  const sign = parts.find((part) => part.type === "plusSign" || part.type === "minusSign")?.type
  const direction: Direction = sign === "plusSign" ? "up" : sign === "minusSign" ? "down" : "flat"
  const amount = new Intl.NumberFormat(locale, CHANGE).format(Math.abs(change))
  return {
    direction,
    text: parts.map((part) => part.value).join(""),
    spoken: direction === "flat" ? WORDS.flat : `${WORDS[direction]} ${amount}`,
  }
}

function trendDirection(values: number[]): Direction {
  const readings = values.filter(Number.isFinite)
  const first = readings[0]
  const last = readings.at(-1)
  if (first === undefined || last === undefined || first === last) return "flat"
  return last > first ? "up" : "down"
}

/**
 * KPI cards for the top of a dashboard: a label, the value rolling into place, the change against
 * the last period with an arrow and a sign, and a sparkline of the trend. One tone per card, from
 * the change (or the trend without one) and goodWhen, colours both the badge and the line.
 */
export function StatCards({ stats, currency = "USD", locale = "en-US", className, ...props }: StatCardsProps) {
  return (
    <section data-slot="stat-cards" className={cn("@container", className)} {...props}>
      <dl className="grid grid-cols-1 gap-4 @lg:grid-cols-2 @4xl:grid-cols-4">
        {stats.map((stat) => {
          const change = changeOf(stat.change, locale)
          const direction = change?.direction ?? trendDirection(stat.trend ?? [])
          const tone: Tone = direction === "flat" ? "neutral" : direction === (stat.goodWhen ?? "up") ? "good" : "bad"
          return (
            <div
              key={stat.id}
              data-slot="stat-card"
              className="flex min-w-0 flex-col rounded-2xl border bg-card p-5 text-card-foreground"
            >
              <dt className="text-sm text-muted-foreground">{stat.label}</dt>
              {/* On its own line, so the value growing as it rolls moves nothing else. */}
              <dd className="mt-1.5 text-2xl font-semibold tracking-tight">
                <NumberTicker
                  value={stat.value}
                  format={FORMATS[stat.format ?? "currency"](stat.value, currency)}
                  locales={locale}
                />
              </dd>
              {change ? (
                <dd className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
                  <span
                    data-slot="stat-card-change"
                    data-direction={change.direction}
                    data-tone={tone}
                    className={cn(
                      "inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 font-medium tabular-nums",
                      BADGES[tone]
                    )}
                  >
                    <svg viewBox="0 0 12 12" fill="none" aria-hidden className="size-3 shrink-0">
                      <path
                        d={ARROWS[change.direction]}
                        stroke="currentColor"
                        strokeWidth={1.5}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    <span aria-hidden>{change.text}</span>
                    <span className="sr-only">{change.spoken}</span>
                  </span>
                  {stat.changeLabel ? <span>{stat.changeLabel}</span> : null}
                </dd>
              ) : null}
              {stat.trend?.length ? (
                <dd className="mt-auto pt-4">
                  <Sparkline values={stat.trend} variant="area" color={LINES[tone]} label={stat.label} className="h-10" />
                </dd>
              ) : null}
            </div>
          )
        })}
      </dl>
    </section>
  )
}
