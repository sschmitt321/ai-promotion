
import * as React from "react"
import { createPortal } from "react-dom"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"

import { cn } from "@/lib/utils"

type Side = "top" | "right" | "bottom" | "left"

// The tooltip owns its ref, id and role. Motion owns these event names on motion elements,
// so the native versions are left out.
type TooltipDivProps = Omit<
  React.ComponentProps<"div">,
  "content" | "children" | "ref" | "id" | "role"
  | "onAnimationStart" | "onDrag" | "onDragStart" | "onDragEnd"
>

export interface AnimatedTooltipProps extends TooltipDivProps {
  /** What the tooltip says: a few words, perhaps a shortcut. Never links or buttons. */
  content: React.ReactNode
  /** Preferred side. Flips to the opposite side when there is no room. */
  side?: Side
  /** Milliseconds the pointer rests on the trigger before it opens. Keyboard focus opens it at once. */
  delay?: number
  /** One focusable element, such as an icon button. Anything else is wrapped in a focusable span. */
  children: React.ReactNode
}

type TriggerProps = {
  "aria-describedby"?: string
  onPointerEnter?: React.PointerEventHandler<HTMLElement>
  onPointerLeave?: React.PointerEventHandler<HTMLElement>
  onFocus?: React.FocusEventHandler<HTMLElement>
  onBlur?: React.FocusEventHandler<HTMLElement>
}

type Placement = { side: Side; x: number; y: number; arrow: number }

const EASE = [0.22, 1, 0.36, 1] as const
const OPPOSITE: Record<Side, Side> = { top: "bottom", bottom: "top", left: "right", right: "left" }
/** Gap between the trigger and the tooltip, in px. The arrow sits in it. */
const OFFSET = 10
/** Closest the tooltip comes to the edge of the window, in px. */
const MARGIN = 8
/** Keeps the arrow off the rounded corners, in px. */
const ARROW_INSET = 12
/** Entering a trigger this many ms after a tooltip closed opens it without the delay. */
const SKIP_DELAY = 300

let lastClose = 0
/** Closes the tooltip that is showing, so moving to a neighbour never shows two. */
let closeShowing: (() => void) | null = null

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max))

function place(anchor: DOMRect, width: number, height: number, preferred: Side): Placement {
  const { clientWidth: vw, clientHeight: vh } = document.documentElement
  const room = { top: anchor.top, bottom: vh - anchor.bottom, left: anchor.left, right: vw - anchor.right }
  const fits = (side: Side) =>
    room[side] >= (side === "top" || side === "bottom" ? height : width) + OFFSET + MARGIN
  // A left or right tooltip with no room on either side goes above or below instead.
  const fallbacks: Side[] = preferred === "left" || preferred === "right" ? ["top", "bottom"] : []
  const side = [preferred, OPPOSITE[preferred], ...fallbacks].find(fits) ?? preferred
  const centerX = anchor.left + anchor.width / 2
  const centerY = anchor.top + anchor.height / 2

  if (side === "top" || side === "bottom") {
    const x = Math.round(clamp(centerX - width / 2, MARGIN, vw - width - MARGIN))
    const y = Math.round(side === "top" ? anchor.top - OFFSET - height : anchor.bottom + OFFSET)
    return { side, x, y, arrow: clamp(centerX - x, ARROW_INSET, width - ARROW_INSET) }
  }
  const x = Math.round(
    clamp(side === "left" ? anchor.left - OFFSET - width : anchor.right + OFFSET, MARGIN, vw - width - MARGIN)
  )
  const y = Math.round(clamp(centerY - height / 2, MARGIN, vh - height - MARGIN))
  return { side, x, y, arrow: clamp(centerY - y, ARROW_INSET, height - ARROW_INSET) }
}

interface BubbleProps extends TooltipDivProps {
  id: string
  anchor: HTMLElement
  side: Side
  children: React.ReactNode
  /** The pointer reached the tooltip: keep it open. */
  onStay: () => void
  /** The pointer left the tooltip. */
  onLeave: () => void
}

/** The tooltip itself, in a portal, measured against its trigger before it is painted. */
function Bubble({ id, anchor, side: preferred, className, style, children, onStay, onLeave, onPointerEnter, onPointerLeave, ...props }: BubbleProps) {
  const ref = React.useRef<HTMLDivElement>(null)
  const [placement, setPlacement] = React.useState<Placement | null>(null)
  const reduce = useReducedMotion()

  React.useLayoutEffect(() => {
    const bubble = ref.current
    if (!bubble) return
    // In the top layer, above a modal dialog or another popover the trigger sits in. It is shown
    // before it is measured: a popover that is not open has no size.
    if (typeof bubble.showPopover === "function" && !bubble.matches(":popover-open")) bubble.showPopover()
    // offsetWidth ignores the entrance scale, so the size is right mid-animation.
    const update = () =>
      setPlacement(place(anchor.getBoundingClientRect(), bubble.offsetWidth, bubble.offsetHeight, preferred))
    update()
    const observer = new ResizeObserver(update)
    observer.observe(bubble)
    window.addEventListener("scroll", update, { capture: true, passive: true })
    window.addEventListener("resize", update)
    return () => {
      observer.disconnect()
      window.removeEventListener("scroll", update, { capture: true })
      window.removeEventListener("resize", update)
    }
  }, [anchor, preferred])

  const side = placement?.side ?? preferred
  const arrow = `${placement?.arrow ?? 0}px`
  // The point on the edge that faces the trigger: the arrow sits on it and the entrance grows from it.
  const [edgeX, edgeY] = (
    {
      top: [arrow, "100%"],
      bottom: [arrow, "0%"],
      left: ["100%", arrow],
      right: ["0%", arrow],
    } as const
  )[side]

  return createPortal(
    <motion.div
      ref={ref}
      id={id}
      role="tooltip"
      popover="manual"
      data-slot="animated-tooltip"
      data-side={side}
      initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.9 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.1 } }}
      transition={{ duration: 0.2, ease: EASE }}
      className={cn(
        "fixed top-0 right-auto bottom-auto left-0 z-50 m-0 w-max overflow-visible border-0 max-w-[min(20rem,calc(100%_-_1rem))] rounded-md bg-foreground px-2.5 py-1.5 text-xs font-medium text-background",
        className
      )}
      style={{ left: placement?.x, top: placement?.y, transformOrigin: `${edgeX} ${edgeY}`, ...style }}
      // Hovering the tooltip keeps it open, so it can be read with a magnifier (WCAG 1.4.13).
      onPointerEnter={(event) => {
        onPointerEnter?.(event)
        onStay()
      }}
      onPointerLeave={(event) => {
        onPointerLeave?.(event)
        onLeave()
      }}
      {...props}
    >
      <span
        aria-hidden
        className="absolute -z-10 size-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[2px] bg-inherit"
        style={{ left: edgeX, top: edgeY }}
      />
      {children}
    </motion.div>,
    // Inside the trigger's open dialog, so a modal dialog does not make the tooltip inert.
    anchor.closest("dialog[open]") ?? document.body
  )
}

/**
 * A short text label for one focusable element. It opens after a short rest on hover and at once
 * on keyboard focus, grows out of the trigger with an arrow pointing at it, and flips to stay on
 * screen. It stays open while the pointer is on it, and closes when the pointer leaves, on blur
 * and on Escape. Screen readers hear it as the trigger's description.
 */
export function AnimatedTooltip({
  content,
  side = "top",
  delay = 300,
  children,
  ...props
}: AnimatedTooltipProps) {
  const id = React.useId()
  const [anchor, setAnchor] = React.useState<HTMLElement | null>(null)
  const timer = React.useRef<number | undefined>(undefined)

  const closeNow = React.useCallback(() => {
    window.clearTimeout(timer.current)
    setAnchor(null)
  }, [])

  function open(target: HTMLElement) {
    if (closeShowing !== closeNow) closeShowing?.()
    closeShowing = closeNow
    setAnchor(target)
  }

  // Close on unmount, and when Next.js hides the page with Activity, so it is not open on return.
  React.useLayoutEffect(
    () => () => {
      window.clearTimeout(timer.current)
      setAnchor(null)
    },
    []
  )

  React.useEffect(() => {
    if (!anchor) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return
      lastClose = Date.now()
      setAnchor(null)
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [anchor])

  function show(event: React.PointerEvent<HTMLElement>) {
    if (event.pointerType === "touch") return
    const target = event.currentTarget
    window.clearTimeout(timer.current)
    if (Date.now() - lastClose < SKIP_DELAY) open(target)
    else timer.current = window.setTimeout(() => open(target), delay)
  }

  function showOnKeyboardFocus(event: React.FocusEvent<HTMLElement>) {
    if (!event.target.matches(":focus-visible")) return
    window.clearTimeout(timer.current)
    open(event.currentTarget)
  }

  // Leaving the trigger waits a moment, so the pointer can cross the gap onto the tooltip.
  function hideSoon() {
    window.clearTimeout(timer.current)
    if (!anchor) return
    // Counts as closed now for the skip-delay rule, so a neighbouring trigger opens at once.
    lastClose = Date.now()
    timer.current = window.setTimeout(() => setAnchor(null), 120)
  }

  function hide() {
    window.clearTimeout(timer.current)
    if (!anchor) return
    lastClose = Date.now()
    setAnchor(null)
  }

  const trigger: React.ReactElement<TriggerProps> = React.isValidElement<TriggerProps>(children) ? (
    children
  ) : (
    <span
      tabIndex={0}
      className="rounded-sm underline decoration-dotted underline-offset-4 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      {children}
    </span>
  )
  const own = trigger.props

  return (
    <>
      {/* cloneElement only attaches these handlers. They read the timer ref when they run, never
          during render. */}
      {/* eslint-disable-next-line react-hooks/refs */}
      {React.cloneElement(trigger, {
        "aria-describedby": [own["aria-describedby"], anchor && id].filter(Boolean).join(" ") || undefined,
        onPointerEnter: (event) => {
          own.onPointerEnter?.(event)
          show(event)
        },
        onPointerLeave: (event) => {
          own.onPointerLeave?.(event)
          hideSoon()
        },
        onFocus: (event) => {
          own.onFocus?.(event)
          showOnKeyboardFocus(event)
        },
        onBlur: (event) => {
          own.onBlur?.(event)
          hide()
        },
      })}
      <AnimatePresence>
        {anchor ? (
          <Bubble
            key="tooltip"
            id={id}
            anchor={anchor}
            side={side}
            onStay={() => window.clearTimeout(timer.current)}
            onLeave={hideSoon}
            {...props}
          >
            {content}
          </Bubble>
        ) : null}
      </AnimatePresence>
    </>
  )
}
