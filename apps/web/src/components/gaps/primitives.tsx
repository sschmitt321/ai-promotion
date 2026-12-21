/**
 * Gap components: freeui has no plain button, badge, textarea, select, dialog, card or
 * empty state yet. These follow freeui conventions (theme tokens only, `cn`, no extra
 * dependencies) and are meant to move into freeui (see README.md in this folder).
 */
import * as React from "react"

import { cn } from "@/lib/utils"

const focusRing = "outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"

type ButtonVariant = "primary" | "secondary" | "ghost" | "destructive"

export function Button({
  variant = "secondary",
  size = "md",
  className,
  ...props
}: React.ComponentProps<"button"> & { variant?: ButtonVariant; size?: "sm" | "md" }) {
  return (
    <button
      type="button"
      className={cn(
        "inline-flex items-center justify-center gap-1.5 rounded-lg font-medium whitespace-nowrap transition-colors disabled:pointer-events-none disabled:opacity-50",
        focusRing,
        size === "sm" ? "h-8 px-2.5 text-xs" : "h-9 px-3 text-sm",
        variant === "primary" && "bg-primary text-primary-foreground shadow-xs hover:opacity-90",
        variant === "secondary" && "border bg-card text-foreground shadow-xs hover:bg-muted",
        variant === "ghost" && "text-muted-foreground hover:bg-muted hover:text-foreground",
        variant === "destructive" && "bg-destructive text-white shadow-xs hover:opacity-90",
        className,
      )}
      {...props}
    />
  )
}

export type BadgeTone = "neutral" | "info" | "success" | "warning" | "danger"

const TONES: Record<BadgeTone, string> = {
  neutral: "bg-muted text-muted-foreground",
  info: "bg-accent text-accent-foreground",
  success: "bg-chart-2/15 text-chart-2",
  warning: "bg-chart-3/20 text-foreground",
  danger: "bg-destructive/15 text-destructive",
}

const DOTS: Record<BadgeTone, string> = {
  neutral: "bg-muted-foreground",
  info: "bg-primary",
  success: "bg-chart-2",
  warning: "bg-chart-3",
  danger: "bg-destructive",
}

/** Status is always colour plus text (U-4). */
export function StatusBadge({ tone, children, className }: { tone: BadgeTone; children: React.ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium", TONES[tone], className)}>
      <span aria-hidden className={cn("size-1.5 rounded-full", DOTS[tone])} />
      {children}
    </span>
  )
}

const fieldBase = cn(
  "w-full rounded-lg border border-input bg-background px-3 text-sm shadow-xs transition-[box-shadow] placeholder:text-muted-foreground disabled:opacity-50",
  focusRing,
)

function Field({ label, hint, children }: { label: React.ReactNode; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      <span className="font-medium">{label}</span>
      {children}
      {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
    </label>
  )
}

export function TextField({ label, hint, className, ...props }: React.ComponentProps<"input"> & { label: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <Field label={label} hint={hint}>
      <input className={cn(fieldBase, "h-9", className)} {...props} />
    </Field>
  )
}

export function TextArea({ label, hint, className, ...props }: React.ComponentProps<"textarea"> & { label: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <Field label={label} hint={hint}>
      <textarea className={cn(fieldBase, "min-h-24 py-2 leading-relaxed", className)} {...props} />
    </Field>
  )
}

/** A native select with its own arrow: the browser's sits against the right border, whatever the padding. */
export function Select({ className, ...props }: React.ComponentProps<"select">) {
  return (
    <span className="relative inline-flex">
      <select className={cn(className, "peer w-full appearance-none truncate pr-8")} {...props} />
      <svg
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden
        className="pointer-events-none absolute top-1/2 right-2 size-4 -translate-y-1/2 text-muted-foreground peer-disabled:opacity-50"
      >
        <path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  )
}

export function SelectField({
  label,
  options,
  className,
  ...props
}: React.ComponentProps<"select"> & { label: React.ReactNode; options: { value: string; label: string }[] }) {
  return (
    <Field label={label}>
      <Select className={cn(fieldBase, "h-9", className)} {...props}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
    </Field>
  )
}

/** A modal built on the native <dialog>, so focus trapping and Escape come from the browser. */
export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
}: {
  open: boolean
  onClose: () => void
  title: React.ReactNode
  description?: React.ReactNode
  children?: React.ReactNode
  footer?: React.ReactNode
}) {
  const ref = React.useRef<HTMLDialogElement>(null)
  React.useEffect(() => {
    const el = ref.current
    if (!el) return
    if (open && !el.open) el.showModal()
    if (!open && el.open) el.close()
  }, [open])
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose()
      }}
      className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-2xl border bg-popover p-0 text-popover-foreground shadow-lg backdrop:bg-black/40"
    >
      <div className="flex flex-col gap-4 p-5">
        <div className="flex flex-col gap-1">
          <h2 className="text-base font-semibold">{title}</h2>
          {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
        </div>
        {children}
        {footer ? <div className="flex justify-end gap-2">{footer}</div> : null}
      </div>
    </dialog>
  )
}

export function Card({ className, ...props }: React.ComponentProps<"section">) {
  return <section className={cn("rounded-2xl border bg-card p-5 text-card-foreground shadow-xs", className)} {...props} />
}

/** No placeholder numbers: say there is nothing yet and what to do next (U-8). */
export function EmptyState({ title, description, action }: { title: React.ReactNode; description?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed px-6 py-10 text-center">
      <p className="text-sm font-medium">{title}</p>
      {description ? <p className="max-w-sm text-sm text-muted-foreground">{description}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  )
}
