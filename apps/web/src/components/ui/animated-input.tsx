
import * as React from "react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"

import { cn } from "@/lib/utils"

const EASE = [0.22, 1, 0.36, 1] as const

export interface AnimatedInputProps extends Omit<React.ComponentProps<"input">, "children"> {
  /** The visible label. It sits in the box like a placeholder and floats up on focus or once there is a value. */
  label: React.ReactNode
  /** A hint under the field. */
  description?: React.ReactNode
  /** Marks the field invalid and takes the description's place. Screen readers hear it when it appears. */
  error?: React.ReactNode
  /** Content at the end of the box, such as a show-password button or a small submit button. */
  trailing?: React.ReactNode
}

/**
 * A text field whose label sits inside the box and floats to the top edge on focus or once the
 * field has a value. The float reads the input's own state in CSS, so autofill, uncontrolled forms
 * and restored form state all lift the label. Hints and errors swap in under the box.
 */
export function AnimatedInput({
  label,
  description,
  error,
  trailing,
  className,
  id: idProp,
  placeholder,
  "aria-describedby": describedBy,
  "aria-invalid": ariaInvalid,
  ...props
}: AnimatedInputProps) {
  const autoId = React.useId()
  const id = idProp ?? autoId
  const reduce = useReducedMotion()
  const invalid = Boolean(error) || ariaInvalid === true || ariaInvalid === "true"
  const showDescription = Boolean(description) && !error
  const messageId = error ? `${id}-error` : showDescription ? `${id}-description` : undefined

  // Both branches share their states; reduced motion only changes the transition, so the height
  // snaps and the message just fades.
  const swap = {
    initial: { height: 0, opacity: 0 },
    animate: { height: "auto", opacity: 1 },
    exit: { height: 0, opacity: 0 },
    transition: reduce ? { height: { duration: 0 }, opacity: { duration: 0.15 } } : { duration: 0.25, ease: EASE },
  }

  return (
    <div data-slot="animated-input" className={cn("w-full", className)}>
      <div
        className={cn(
          "bg-background flex h-14 overflow-hidden rounded-xl border shadow-xs transition-[border-color,box-shadow] duration-150 focus-within:ring-[3px] motion-reduce:transition-none",
          "has-[input:disabled]:cursor-not-allowed has-[input:disabled]:opacity-50",
          invalid
            ? "border-destructive focus-within:ring-destructive/20 dark:focus-within:ring-destructive/40"
            : "focus-within:border-ring focus-within:ring-ring/50"
        )}
      >
        <div className="relative min-w-0 flex-1">
          <input
            id={id}
            // A blank placeholder makes :placeholder-shown mean "empty". A real one shows once the label is up.
            placeholder={placeholder || " "}
            aria-invalid={error ? true : ariaInvalid}
            aria-describedby={[describedBy, messageId].filter(Boolean).join(" ") || undefined}
            {...props}
            className="peer text-foreground placeholder:text-transparent focus:placeholder:text-muted-foreground size-full bg-transparent px-3.5 pt-5.5 pb-2 text-base outline-none disabled:cursor-not-allowed"
          />
          <label
            htmlFor={id}
            className={cn(
              "pointer-events-none absolute start-3.5 top-1/2 -mt-3 max-w-[calc(100%-1.75rem)] origin-top-left truncate text-base leading-6 transition-[translate,scale,color] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-colors rtl:origin-top-right",
              // Up while the input has focus, a value, or a value the browser filled in.
              "peer-focus:-translate-y-2 peer-focus:scale-75 peer-not-placeholder-shown:-translate-y-2 peer-not-placeholder-shown:scale-75 peer-autofill:-translate-y-2 peer-autofill:scale-75",
              invalid ? "text-destructive" : "text-muted-foreground peer-focus:text-foreground"
            )}
          >
            {label}
          </label>
        </div>
        {trailing ? <div className="flex shrink-0 items-center gap-1 pe-2">{trailing}</div> : null}
      </div>
      <AnimatePresence initial={false}>
        {showDescription ? (
          <motion.div key="description" {...swap} className="overflow-hidden">
            <p id={`${id}-description`} className="text-muted-foreground px-3.5 pt-1.5 text-sm">
              {description}
            </p>
          </motion.div>
        ) : null}
      </AnimatePresence>
      {/* Always in the page, so an error that appears inside it is announced. */}
      <div aria-live="polite">
        <AnimatePresence initial={false}>
          {error ? (
            <motion.div key="error" {...swap} className="overflow-hidden">
              <p id={`${id}-error`} className="text-destructive px-3.5 pt-1.5 text-sm">
                {error}
              </p>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  )
}
