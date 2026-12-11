
import * as React from "react"
import {
  animate,
  motion,
  useMotionValue,
  useReducedMotion,
  useTransform,
  type AnimationPlaybackControls,
} from "motion/react"

import { cn } from "@/lib/utils"

// Motion owns these event names on motion elements, so the native versions are left out.
type NativeButtonProps = Omit<
  React.ComponentProps<"button">,
  "onClick" | "onAnimationStart" | "onDrag" | "onDragStart" | "onDragEnd"
>

export interface HoldButtonProps extends NativeButtonProps {
  /** Called once the hold completes. */
  onConfirm?: () => void
  /** Milliseconds the button must be held. */
  duration?: number
  /** Label once confirmed. */
  confirmedLabel?: React.ReactNode
  /** Milliseconds before the confirmed state resets. null keeps it. */
  resetAfter?: number | null
  variant?: "default" | "destructive"
}

const SPRING = { type: "spring", stiffness: 400, damping: 32 } as const

function Check() {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden className="size-4">
      <path d="m3.5 8.5 3 3 6-7" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/**
 * A button that has to be held, for actions that are hard to undo. The colour fills left to
 * right and the label inverts as it passes; let go early and it springs back. Space and Enter
 * work the same way.
 */
export function HoldButton({
  onConfirm,
  duration = 1200,
  confirmedLabel = "Done",
  resetAfter = 1600,
  variant = "default",
  disabled,
  className,
  children,
  onPointerDown,
  onPointerUp,
  onPointerLeave,
  onPointerCancel,
  onKeyDown,
  onKeyUp,
  onBlur,
  ...props
}: HoldButtonProps) {
  const progress = useMotionValue(0)
  const clipPath = useTransform(progress, (value) => `inset(0 ${100 - value * 100}% 0 0)`)
  const [confirmed, setConfirmed] = React.useState(false)
  const controls = React.useRef<AnimationPlaybackControls | null>(null)
  const holding = React.useRef(false)
  const reduce = useReducedMotion()

  React.useEffect(() => () => controls.current?.stop(), [])

  React.useEffect(() => {
    if (!confirmed || resetAfter === null) return
    const timer = window.setTimeout(() => {
      setConfirmed(false)
      progress.set(0)
    }, resetAfter)
    return () => window.clearTimeout(timer)
  }, [confirmed, resetAfter, progress])

  function start() {
    if (confirmed || disabled || holding.current) return
    holding.current = true
    controls.current?.stop()
    controls.current = animate(progress, 1, {
      duration: ((1 - progress.get()) * duration) / 1000,
      ease: "linear",
      onComplete: () => {
        holding.current = false
        setConfirmed(true)
        onConfirm?.()
      },
    })
  }

  function cancel() {
    if (!holding.current) return
    holding.current = false
    controls.current?.stop()
    if (reduce) progress.set(0)
    else controls.current = animate(progress, 0, SPRING)
  }

  const label = confirmed ? (
    <>
      <Check />
      {confirmedLabel}
    </>
  ) : (
    children
  )

  return (
    <motion.button
      type="button"
      data-slot="hold-button"
      data-state={confirmed ? "confirmed" : "idle"}
      disabled={disabled}
      onPointerDown={(event) => {
        onPointerDown?.(event)
        if (event.button === 0) start()
      }}
      onPointerUp={(event) => {
        onPointerUp?.(event)
        cancel()
      }}
      onPointerLeave={(event) => {
        onPointerLeave?.(event)
        cancel()
      }}
      onPointerCancel={(event) => {
        onPointerCancel?.(event)
        cancel()
      }}
      onKeyDown={(event) => {
        onKeyDown?.(event)
        if (event.key !== " " && event.key !== "Enter") return
        event.preventDefault()
        if (!event.repeat) start()
      }}
      onKeyUp={(event) => {
        onKeyUp?.(event)
        if (event.key !== " " && event.key !== "Enter") return
        event.preventDefault()
        cancel()
      }}
      onBlur={(event) => {
        onBlur?.(event)
        cancel()
      }}
      // A long press on touch screens would otherwise open the context menu.
      onContextMenu={(event) => event.preventDefault()}
      className={cn(
        "relative inline-flex h-10 shrink-0 touch-none items-center justify-center overflow-hidden rounded-full border px-5 text-sm font-medium select-none",
        "outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50",
        variant === "destructive" ? "border-destructive/30 bg-background text-destructive" : "bg-background text-foreground",
        className
      )}
      {...props}
    >
      {/* What assistive technology reads; the two visual layers below are hidden from it. */}
      <span className="sr-only" aria-live="polite">
        {confirmed ? confirmedLabel : children}
      </span>
      <span aria-hidden className="inline-flex items-center gap-2">
        {label}
      </span>
      <motion.span
        aria-hidden
        className={cn(
          "absolute inset-0 inline-flex items-center justify-center gap-2",
          variant === "destructive" ? "bg-destructive text-white" : "bg-primary text-primary-foreground"
        )}
        style={{ clipPath }}
      >
        {label}
      </motion.span>
    </motion.button>
  )
}
