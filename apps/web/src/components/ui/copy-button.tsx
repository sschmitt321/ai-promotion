
import * as React from "react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"

import { cn } from "@/lib/utils"

export interface CopyButtonProps
  extends Omit<React.ComponentProps<"button">, "value" | "onCopy" | "children"> {
  /** The text to copy, or a function that returns it at click time. */
  value: string | (() => string)
  /** Called after the text reached the clipboard. */
  onCopied?: (text: string) => void
  /** How long the copied state stays visible, in ms. */
  timeout?: number
  /** Optional visible label. Without one the button is icon-only and gets an aria-label. */
  label?: React.ReactNode
  /** Label shown while in the copied state. */
  copiedLabel?: React.ReactNode
}

const EASE = [0.22, 1, 0.36, 1] as const

async function writeClipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // Fallback for insecure contexts and older browsers.
    const area = document.createElement("textarea")
    area.value = text
    area.setAttribute("readonly", "")
    area.style.position = "fixed"
    area.style.opacity = "0"
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand("copy")
    area.remove()
    return ok
  }
}

/**
 * Copies text to the clipboard. The copy icon folds away and a check mark draws itself in.
 */
export function CopyButton({
  value,
  onCopied,
  timeout = 1600,
  label,
  copiedLabel = "Copied",
  className,
  onClick,
  ...props
}: CopyButtonProps) {
  const [copied, setCopied] = React.useState(false)
  const timer = React.useRef<number | undefined>(undefined)
  const reduce = useReducedMotion()

  React.useEffect(() => () => window.clearTimeout(timer.current), [])

  async function handleClick(event: React.MouseEvent<HTMLButtonElement>) {
    onClick?.(event)
    if (event.defaultPrevented) return
    const text = typeof value === "function" ? value() : value
    if (!(await writeClipboard(text))) return
    setCopied(true)
    onCopied?.(text)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopied(false), timeout)
  }

  const swap = {
    initial: reduce ? { opacity: 0 } : { opacity: 0, scale: 0.6, filter: "blur(2px)" },
    animate: { opacity: 1, scale: 1, filter: "blur(0px)" },
    exit: reduce ? { opacity: 0 } : { opacity: 0, scale: 0.6, filter: "blur(2px)" },
    transition: { duration: reduce ? 0.1 : 0.2, ease: EASE },
  }

  return (
    <button
      type="button"
      data-slot="copy-button"
      data-copied={copied || undefined}
      aria-label={label ? undefined : copied ? "Copied" : "Copy to clipboard"}
      onClick={handleClick}
      className={cn(
        "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full text-sm font-medium text-muted-foreground",
        "transition-colors hover:bg-muted hover:text-foreground",
        "outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
        label ? "px-3" : "w-8",
        className
      )}
      {...props}
    >
      <span className="relative grid size-4 place-items-center" aria-hidden>
        <AnimatePresence mode="popLayout" initial={false}>
          {copied ? (
            <motion.svg
              key="check"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2.25}
              strokeLinecap="round"
              strokeLinejoin="round"
              className="size-4"
              {...swap}
            >
              <motion.path
                d="M5 12.5l4.5 4.5L19 7.5"
                initial={{ pathLength: reduce ? 1 : 0 }}
                animate={{ pathLength: 1 }}
                transition={{ duration: 0.35, ease: EASE, delay: 0.05 }}
              />
            </motion.svg>
          ) : (
            <motion.svg
              key="copy"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              className="size-4"
              {...swap}
            >
              <rect x="9" y="9" width="12" height="12" rx="2.5" />
              <path d="M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5" />
            </motion.svg>
          )}
        </AnimatePresence>
      </span>
      {label ? (
        <span className="relative inline-grid">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span key={copied ? "copied" : "copy"} {...swap}>
              {copied ? copiedLabel : label}
            </motion.span>
          </AnimatePresence>
        </span>
      ) : null}
      <span className="sr-only" aria-live="polite">
        {copied ? "Copied to clipboard" : ""}
      </span>
    </button>
  )
}
