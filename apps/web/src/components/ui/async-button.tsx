
import * as React from "react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"

import { cn } from "@/lib/utils"

export type AsyncButtonStatus = "idle" | "pending" | "success" | "error"

// Motion owns these event names on motion.button, so the native versions are left out.
type NativeButtonProps = Omit<
  React.ComponentProps<"button">,
  "onClick" | "onAnimationStart" | "onDrag" | "onDragStart" | "onDragEnd"
>

export interface AsyncButtonProps extends NativeButtonProps {
  /** Return a promise and the button shows pending, then success or error, by itself. */
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => unknown
  /** Control the state yourself, e.g. from a form's onSubmit. */
  status?: AsyncButtonStatus
  pendingLabel?: React.ReactNode
  successLabel?: React.ReactNode
  errorLabel?: React.ReactNode
  /** Milliseconds before success or error returns to idle when uncontrolled. null keeps it. */
  resetAfter?: number | null
}

const EASE = [0.22, 1, 0.36, 1] as const

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return typeof (value as PromiseLike<unknown> | null)?.then === "function"
}

/** Width of an element, kept current with a ResizeObserver. */
function useWidth<T extends HTMLElement>() {
  const ref = React.useRef<T>(null)
  const [width, setWidth] = React.useState<number>()
  React.useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.borderBoxSize[0]?.inlineSize))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return [ref, width] as const
}

function Spinner() {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden className="size-4 animate-spin motion-reduce:animate-none">
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeOpacity={0.3} strokeWidth={2} />
      <path d="M14 8a6 6 0 0 0-6-6" stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
    </svg>
  )
}

function Check({ reduce }: { reduce: boolean }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden className="size-4">
      <motion.path
        d="m3.5 8.5 3 3 6-7"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        initial={{ pathLength: reduce ? 1 : 0 }}
        animate={{ pathLength: 1 }}
        transition={{ duration: 0.35, ease: EASE, delay: 0.08 }}
      />
    </svg>
  )
}

/**
 * A button for actions that take a moment. It shows a spinner while the work runs, then a
 * drawn check or a shake, and its width glides between labels. Screen readers hear each change.
 */
export function AsyncButton({
  onClick,
  status: controlledStatus,
  pendingLabel = "Working…",
  successLabel = "Done",
  errorLabel = "Try again",
  resetAfter = 2000,
  type = "button",
  className,
  children,
  ...props
}: AsyncButtonProps) {
  const [internalStatus, setInternalStatus] = React.useState<AsyncButtonStatus>("idle")
  const status = controlledStatus ?? internalStatus
  const reduce = useReducedMotion() ?? false
  const [labelRef, labelWidth] = useWidth<HTMLSpanElement>()
  const mounted = React.useRef(true)

  React.useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  React.useEffect(() => {
    if (controlledStatus !== undefined || resetAfter === null) return
    if (internalStatus !== "success" && internalStatus !== "error") return
    const timer = window.setTimeout(() => setInternalStatus("idle"), resetAfter)
    return () => window.clearTimeout(timer)
  }, [internalStatus, controlledStatus, resetAfter])

  async function handleClick(event: React.MouseEvent<HTMLButtonElement>) {
    // Ignore clicks while busy; for submit buttons this also stops a second submission.
    if (status === "pending") {
      event.preventDefault()
      return
    }
    const result = onClick?.(event)
    if (controlledStatus !== undefined || !isPromiseLike(result)) return
    setInternalStatus("pending")
    try {
      await result
      if (mounted.current) setInternalStatus("success")
    } catch {
      if (mounted.current) setInternalStatus("error")
    }
  }

  const label = {
    idle: children,
    pending: (
      <>
        <Spinner />
        {pendingLabel}
      </>
    ),
    success: (
      <>
        <Check reduce={reduce} />
        {successLabel}
      </>
    ),
    error: errorLabel,
  }[status]

  return (
    <motion.button
      type={type}
      data-slot="async-button"
      data-status={status}
      aria-busy={status === "pending"}
      aria-disabled={status === "pending" || undefined}
      onClick={handleClick}
      animate={status === "error" && !reduce ? { x: [0, -6, 6, -4, 4, 0] } : { x: 0 }}
      transition={{ duration: 0.4, ease: "easeInOut" }}
      className={cn(
        "relative inline-flex h-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary text-sm font-medium text-primary-foreground shadow-xs transition-colors outline-none",
        "hover:bg-primary/90 focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50",
        "data-[status=error]:bg-destructive data-[status=error]:text-white data-[status=pending]:cursor-progress",
        className
      )}
      {...props}
    >
      {/* What assistive technology reads; the animated labels below are visual only. */}
      <span className="sr-only" aria-live="polite">
        {status === "idle" ? children : status === "pending" ? pendingLabel : status === "success" ? successLabel : errorLabel}
      </span>
      <motion.span
        aria-hidden
        className="flex justify-center"
        initial={false}
        animate={{ width: labelWidth ?? "auto" }}
        transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 400, damping: 32 }}
      >
        <span ref={labelRef} className="relative inline-flex items-center px-5 whitespace-nowrap">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span
              key={status}
              className="inline-flex items-center gap-2"
              initial={reduce ? { opacity: 0 } : { opacity: 0, y: 10, filter: "blur(4px)" }}
              animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
              exit={reduce ? { opacity: 0 } : { opacity: 0, y: -10, filter: "blur(4px)" }}
              transition={{ duration: reduce ? 0.1 : 0.3, ease: EASE }}
            >
              {label}
            </motion.span>
          </AnimatePresence>
        </span>
      </motion.span>
    </motion.button>
  )
}
