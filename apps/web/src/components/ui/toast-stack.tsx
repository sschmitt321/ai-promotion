
import * as React from "react"
import { createPortal } from "react-dom"
import {
  AnimatePresence,
  animate,
  motion,
  useDragControls,
  useIsPresent,
  useMotionValue,
  useReducedMotion,
} from "motion/react"

import { cn } from "@/lib/utils"

export type ToastType = "default" | "success" | "error"

export interface ToastOptions {
  /** A second, quieter line under the message. */
  description?: React.ReactNode
  type?: ToastType
  /** Milliseconds before the toast closes by itself. Infinity keeps it until dismissed. */
  duration?: number
  /** A button such as Undo. The toast closes after onClick runs. */
  action?: { label: React.ReactNode; onClick: () => void }
}

interface Toast extends ToastOptions {
  id: number
  message: React.ReactNode
  type: ToastType
  duration: number
}

// One list for the whole page, newest first, so toast() works from anywhere, even outside React.
let toasts: Toast[] = []
let lastId = 0
const noToasts: Toast[] = []
const listeners = new Set<() => void>()

function setToasts(next: Toast[]) {
  toasts = next
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Shows a toast and returns its id. */
export function toast(
  message: React.ReactNode,
  { type = "default", duration = 4000, ...options }: ToastOptions = {}
) {
  const id = ++lastId
  setToasts([{ ...options, id, message, type, duration }, ...toasts])
  return id
}

/** Closes one toast, or every toast when called without an id. */
toast.dismiss = (id?: number) => {
  const next = id === undefined ? [] : toasts.filter((item) => item.id !== id)
  if (next.length !== toasts.length) setToasts(next)
}

// `grow` is the way older toasts move on screen: -1 is up, 1 is down.
const positions = {
  "bottom-right": { className: "right-4 bottom-4 sm:right-6 sm:bottom-6", grow: -1 },
  "bottom-center": { className: "inset-x-0 bottom-4 mx-auto sm:bottom-6", grow: -1 },
  "top-right": { className: "top-4 right-4 sm:top-6 sm:right-6", grow: 1 },
  "top-center": { className: "inset-x-0 top-4 mx-auto sm:top-6", grow: 1 },
} as const

export type ToastPosition = keyof typeof positions

/** Toasts on screen at once. Older ones wait, invisible, behind them. */
const VISIBLE = 3
/** Pixels each older toast shows above (or below) the front one while the stack is collapsed. */
const PEEK = 12
/** Pixels between toasts in the expanded list. */
const GAP = 12
/** Pixels a toast must travel sideways, counting the flick, before it closes. */
const SWIPE = 80
const EASE = [0.22, 1, 0.36, 1] as const
const SPRING = { type: "spring", stiffness: 400, damping: 32 } as const

/**
 * Where a toast sits: `shown` at the front or in the expanded list, `stacked` behind the front
 * one with its content hidden, or `hidden` past the visible three.
 */
type Slot = { y: number; scale: number; height: number | undefined; state: "shown" | "stacked" | "hidden" }

const icons: Record<ToastType, React.ReactNode> = {
  default: null,
  success: (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden className="mt-0.5 size-4 shrink-0 text-primary">
      <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.5" />
      <path d="m5.5 8.25 1.75 1.75 3.25-3.75" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  error: (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive">
      <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 4.75v3.75" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="8" cy="11" r="0.9" fill="currentColor" />
    </svg>
  ),
}

const subscribeNothing = () => () => {}

export interface ToasterProps extends Omit<React.ComponentProps<"section">, "children"> {
  /** The corner of the screen the toasts stack in. */
  position?: ToastPosition
  /** Alt+T moves focus to the newest toast, which opens the stack and pauses it, so keyboard users can reach its buttons. */
  hotkey?: boolean
}

/**
 * Renders the toasts from toast(). Put one near the root of the app. Toasts stack in a corner,
 * fan out into a list while hovered or focused, and pause their timers until the pointer or focus
 * leaves. Each one closes with its button, its timer or a sideways swipe.
 */
export function Toaster({ position = "bottom-right", hotkey = true, className, ...props }: ToasterProps) {
  const items = React.useSyncExternalStore(subscribe, () => toasts, () => noToasts)
  // False on the server and during hydration: the portal needs document.body.
  const mounted = React.useSyncExternalStore(subscribeNothing, () => true, () => false)
  const [heights, setHeights] = React.useState<Record<number, number>>({})
  const [hovered, setHovered] = React.useState(false)
  const [focused, setFocused] = React.useState(false)
  const [announced, setAnnounced] = React.useState<Toast>()
  const listRef = React.useRef<HTMLOListElement>(null)
  const returnFocus = React.useRef<HTMLElement | null>(null)
  const { grow } = positions[position]

  React.useEffect(() => {
    if (!hotkey) return
    function onKeyDown(event: KeyboardEvent) {
      // The key's position, so layouts where Alt+T types another character work too.
      if (!event.altKey || event.code !== "KeyT" || event.ctrlKey || event.metaKey || event.shiftKey) return
      const newest = listRef.current?.querySelector<HTMLElement>('li[data-state="open"]:not([inert])')
      if (!newest) return
      event.preventDefault()
      // Browsers do not count a shortcut with a modifier as keyboard focus, so the stack opens and the
      // ring shows here rather than through :focus-visible.
      newest.dataset.hotkeyFocus = ""
      newest.focus()
      setFocused(true)
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [hotkey])

  // Pointer and focus can leave without an event when the last toast disappears under them.
  if (items.length === 0 && (hovered || focused)) {
    setHovered(false)
    setFocused(false)
  }
  // Announce each toast once, when it arrives, not again when a newer one closes.
  const newest = items[0]
  if (newest && newest.id > (announced?.id ?? 0)) setAnnounced(newest)

  const expanded = hovered || focused

  const onHeight = React.useCallback((id: number, height: number) => {
    setHeights((current) => (current[id] === height ? current : { ...current, [id]: height }))
  }, [])

  // A closing toast held focus: keep the user in the list, or send them back where they came from.
  const handOffFocus = React.useCallback(() => {
    const next = Array.from(listRef.current?.children ?? []).find(
      (li): li is HTMLElement => li instanceof HTMLElement && !li.inert && li.dataset.state === "open"
    )
    const target = next ?? (returnFocus.current?.isConnected ? returnFocus.current : null)
    if (target) target.focus()
    else if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  }, [])

  const frontHeight = newest ? heights[newest.id] : undefined
  const slots: Slot[] = []
  let offset = 0
  let listHeight = 0
  for (const [index, item] of items.entries()) {
    const height = heights[item.id]
    const depth = Math.min(index, VISIBLE)
    const state = index >= VISIBLE ? "hidden" : expanded || index === 0 ? "shown" : "stacked"
    slots.push(
      expanded
        ? { y: grow * offset, scale: 1, height, state }
        : { y: grow * depth * PEEK, scale: 1 - depth * 0.05, height: index === 0 ? height : frontHeight, state }
    )
    if (index < VISIBLE) listHeight = expanded ? offset + (height ?? 0) : (frontHeight ?? 0) + depth * PEEK
    offset += (height ?? 0) + GAP
  }

  const announcement = announced ? (
    <div key={announced.id}>
      <p>{announced.message}</p>
      {announced.description ? <p>{announced.description}</p> : null}
    </div>
  ) : null

  if (!mounted) return null

  return createPortal(
    <section
      aria-label="Notifications"
      aria-keyshortcuts={hotkey ? "Alt+T" : undefined}
      data-slot="toast-stack"
      data-position={position}
      data-expanded={expanded}
      className={cn("fixed z-100 w-90 max-w-[calc(100vw-2rem)]", positions[position].className, className)}
      {...props}
    >
      <ol
        ref={listRef}
        className="relative"
        style={{ height: listHeight }}
        // A tap also fires mouse events, and the leave would only come with the next tap elsewhere,
        // which would hold the stack open with its timers paused. Only pointers that hover count.
        onPointerEnter={(event) => event.pointerType !== "touch" && setHovered(true)}
        onPointerLeave={(event) => event.pointerType !== "touch" && setHovered(false)}
        onFocus={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            returnFocus.current = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null
          }
          // Keyboard focus opens the list. A click does not, so the list closes once the pointer leaves.
          setFocused(event.target.matches(":focus-visible"))
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false)
        }}
      >
        <AnimatePresence initial={false}>
          {items.map((item, index) => (
            <ToastCard
              key={item.id}
              item={item}
              slot={slots[index]!}
              grow={grow}
              zIndex={items.length - index}
              paused={expanded}
              onHeight={onHeight}
              handOffFocus={handOffFocus}
            />
          ))}
        </AnimatePresence>
      </ol>
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {announced?.type !== "error" ? announcement : null}
      </div>
      <div role="alert" aria-live="assertive" aria-atomic="true" className="sr-only">
        {announced?.type === "error" ? announcement : null}
      </div>
    </section>,
    document.body
  )
}

interface ToastCardProps {
  item: Toast
  slot: Slot
  grow: -1 | 1
  zIndex: number
  paused: boolean
  onHeight: (id: number, height: number) => void
  handOffFocus: () => void
}

function ToastCard({ item, slot, grow, zIndex, paused, onHeight, handOffFocus }: ToastCardProps) {
  const ref = React.useRef<HTMLLIElement>(null)
  const contentRef = React.useRef<HTMLDivElement>(null)
  const remaining = React.useRef(item.duration)
  const [dragging, setDragging] = React.useState(false)
  // Where the toast was let go after a swipe, so it leaves the way it was thrown.
  const [swipedTo, setSwipedTo] = React.useState(0)
  const reduce = useReducedMotion()
  const isPresent = useIsPresent()
  const dragControls = useDragControls()
  const x = useMotionValue(0)
  const { id, duration } = item

  // The countdown stops while the stack is open or the toast is held, then resumes where it was.
  React.useEffect(() => {
    if (paused || dragging || !Number.isFinite(duration)) return
    const started = Date.now()
    const timer = window.setTimeout(() => toast.dismiss(id), remaining.current)
    return () => {
      window.clearTimeout(timer)
      remaining.current -= Date.now() - started
    }
  }, [paused, dragging, id, duration])

  // The natural height of the content, which the stack needs before it can lay toasts out.
  React.useLayoutEffect(() => {
    const content = contentRef.current
    if (!content) return
    const measure = () => onHeight(id, content.offsetHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(content)
    return () => observer.disconnect()
  }, [id, onHeight])

  React.useLayoutEffect(() => {
    if (!isPresent && ref.current?.contains(document.activeElement)) handOffFocus()
  }, [isPresent, handOffFocus])

  const leave = { duration: 0.2, ease: EASE }
  const exit = reduce
    ? { opacity: 0, transition: leave }
    : swipedTo
      ? { opacity: 0, x: swipedTo + Math.sign(swipedTo) * 120, transition: leave }
      : { opacity: 0, y: slot.y - grow * 24, transition: leave }

  return (
    <motion.li
      ref={ref}
      tabIndex={0}
      inert={slot.state === "hidden"}
      data-state={isPresent ? "open" : "closed"}
      data-type={item.type}
      style={{ zIndex, x }}
      className={cn(
        "absolute inset-x-0 overflow-hidden rounded-xl bg-popover text-popover-foreground shadow-lg ring-1 ring-border outline-none",
        "touch-pan-y select-none focus-visible:ring-[3px] focus-visible:ring-ring/50 data-hotkey-focus:ring-[3px] data-hotkey-focus:ring-ring/50 data-[state=closed]:pointer-events-none",
        grow === -1 ? "bottom-0 origin-top" : "top-0 origin-bottom"
      )}
      initial={reduce ? { opacity: 0 } : { opacity: 0, y: -grow * 24 }}
      animate={{
        y: slot.y,
        scale: slot.scale,
        height: slot.height ?? "auto",
        opacity: slot.state === "hidden" ? 0 : 1,
      }}
      exit={exit}
      transition={
        reduce
          ? { default: { duration: 0 }, opacity: { duration: 0.2 } }
          : { default: SPRING, opacity: { duration: 0.4, ease: EASE } }
      }
      drag={slot.state === "shown" ? "x" : false}
      dragControls={dragControls}
      dragListener={false}
      // Swipes start anywhere but on the buttons, so a swipe never also clicks Undo.
      onPointerDown={(event) => {
        if (slot.state === "shown" && !(event.target as Element).closest("button")) dragControls.start(event)
      }}
      dragMomentum={false}
      onDragStart={() => setDragging(true)}
      onDragEnd={(_, info) => {
        setDragging(false)
        if (Math.abs(info.offset.x + info.velocity.x * 0.2) < SWIPE) {
          animate(x, 0, reduce ? { duration: 0 } : SPRING)
          return
        }
        setSwipedTo(info.offset.x)
        toast.dismiss(id)
      }}
      // Safari's Tab reaches the toast but skips its buttons, so Escape closes the focused toast too.
      onKeyDown={(event) => {
        if (event.key === "Escape") toast.dismiss(id)
      }}
      onBlur={(event) => {
        delete event.currentTarget.dataset.hotkeyFocus
      }}
    >
      <motion.div
        ref={contentRef}
        className="flex items-start gap-3 p-4"
        initial={false}
        animate={{ opacity: slot.state === "stacked" ? 0 : 1 }}
        transition={{ duration: 0.2 }}
      >
        {icons[item.type]}
        <div className="min-w-0 flex-1 text-sm break-words">
          <div className="font-medium">{item.message}</div>
          {item.description ? <div className="mt-0.5 text-muted-foreground">{item.description}</div> : null}
        </div>
        {item.action ? (
          <button
            type="button"
            onClick={() => {
              item.action?.onClick()
              toast.dismiss(id)
            }}
            className="-my-1 inline-flex h-7 shrink-0 items-center rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground transition-colors outline-none hover:bg-primary/90 focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            {item.action.label}
          </button>
        ) : null}
        <button
          type="button"
          aria-label="Dismiss"
          onClick={() => toast.dismiss(id)}
          className="-my-1 -mr-1.5 grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <svg viewBox="0 0 16 16" fill="none" aria-hidden className="size-3.5">
            <path d="m4 4 8 8m0-8-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
      </motion.div>
    </motion.li>
  )
}
