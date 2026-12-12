
import * as React from "react"
import { motion, useReducedMotion } from "motion/react"

import { cn } from "@/lib/utils"

export interface SegmentedControlOption {
  value: string
  label: React.ReactNode
  /** Small badge after the label, e.g. "−20%". */
  hint?: React.ReactNode
}

export interface SegmentedControlProps
  extends Omit<React.ComponentProps<"div">, "onChange" | "defaultValue"> {
  options: SegmentedControlOption[]
  /** Controlled value. */
  value?: string
  /** Initial value when uncontrolled. Defaults to the first option. */
  defaultValue?: string
  onValueChange?: (value: string) => void
  size?: "sm" | "md"
}

/**
 * A row of mutually exclusive options with a pill that slides to the selection.
 * Keyboard: arrow keys, Home and End move the selection, like a native radio group.
 */
export function SegmentedControl({
  options,
  value,
  defaultValue,
  onValueChange,
  size = "md",
  className,
  ...props
}: SegmentedControlProps) {
  const id = React.useId()
  const reduce = useReducedMotion()
  const [internal, setInternal] = React.useState(defaultValue ?? options[0]?.value)
  const current = value ?? internal
  // Keep one option reachable with Tab even if the value matches none of them.
  const tabStop = options.some((option) => option.value === current) ? current : options[0]?.value
  const buttons = React.useRef<(HTMLButtonElement | null)[]>([])

  function select(next: string) {
    if (value === undefined) setInternal(next)
    onValueChange?.(next)
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = options.length - 1
    const keys: Record<string, number> = {
      ArrowRight: index === last ? 0 : index + 1,
      ArrowDown: index === last ? 0 : index + 1,
      ArrowLeft: index === 0 ? last : index - 1,
      ArrowUp: index === 0 ? last : index - 1,
      Home: 0,
      End: last,
    }
    const next = keys[event.key]
    if (next === undefined) return
    event.preventDefault()
    select(options[next]!.value)
    buttons.current[next]?.focus()
  }

  return (
    <div
      role="radiogroup"
      data-slot="segmented-control"
      className={cn("inline-flex items-center gap-1 rounded-full bg-muted p-1", className)}
      {...props}
    >
      {options.map((option, index) => {
        const active = option.value === current
        return (
          <button
            key={option.value}
            ref={(el) => {
              buttons.current[index] = el
            }}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={option.value === tabStop ? 0 : -1}
            onClick={() => select(option.value)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className={cn(
              "relative inline-flex items-center gap-1.5 rounded-full font-medium whitespace-nowrap transition-colors",
              "outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
              size === "sm" ? "h-7 px-3 text-xs" : "h-8 px-4 text-sm",
              active ? "text-foreground" : "text-muted-foreground hover:text-foreground"
            )}
          >
            {active ? (
              <motion.span
                layoutId={`${id}-pill`}
                aria-hidden
                className="absolute inset-0 rounded-full bg-background shadow-sm ring-1 ring-black/5 dark:ring-white/10"
                transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 420, damping: 34 }}
              />
            ) : null}
            <span className="relative">{option.label}</span>
            {option.hint ? (
              <span className="relative rounded-full bg-accent px-1.5 py-px text-[0.75em] font-semibold text-accent-foreground">
                {option.hint}
              </span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}
