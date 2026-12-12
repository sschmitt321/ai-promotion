
import * as React from "react"
import { motion, useReducedMotion } from "motion/react"

import { cn } from "@/lib/utils"

export interface TextShimmerProps {
  children: React.ReactNode
  /** Element to render. */
  as?: "span" | "p" | "div"
  /** Seconds for one sweep of light. */
  duration?: number
  className?: string
}

/**
 * Muted text with a band of light passing through it. Made for in-progress labels
 * such as "Thinking…" or "Generating your page…".
 */
export function TextShimmer({ children, as = "span", duration = 2.2, className }: TextShimmerProps) {
  const reduce = useReducedMotion()
  const MotionTag = motion[as] as typeof motion.span

  return (
    <MotionTag
      data-slot="text-shimmer"
      className={cn(
        "inline-block bg-[length:250%_100%] bg-clip-text text-transparent",
        "bg-linear-to-r from-muted-foreground from-40% via-foreground to-muted-foreground to-60%",
        className
      )}
      initial={{ backgroundPosition: "100% 0%" }}
      animate={reduce ? undefined : { backgroundPosition: "0% 0%" }}
      transition={{ duration, ease: "linear", repeat: Infinity, repeatDelay: 0.2 }}
    >
      {children}
    </MotionTag>
  )
}
