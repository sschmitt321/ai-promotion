
import * as React from "react"
import { motion, useReducedMotion } from "motion/react"

import { cn } from "@/lib/utils"

const EASE = [0.22, 1, 0.36, 1] as const

type TabsContextValue = {
  value: string | undefined
  select: (value: string) => void
  orientation: "horizontal" | "vertical"
  variant: "pill" | "underline"
  baseId: string
  /** False until the value first changes, so the first panel does not animate in. */
  ready: boolean
}

const TabsContext = React.createContext<TabsContextValue | null>(null)

function useTabs() {
  const context = React.useContext(TabsContext)
  if (!context) throw new Error("AnimatedTabs parts must be used inside <AnimatedTabs>.")
  return context
}

// Motion owns these event names on motion elements, so the native versions are left out.
type DivProps = Omit<React.ComponentProps<"div">, "onAnimationStart" | "onDrag" | "onDragStart" | "onDragEnd">

export interface AnimatedTabsProps extends Omit<DivProps, "defaultValue" | "onChange"> {
  /** Controlled value. */
  value?: string
  /** The tab shown first when uncontrolled. */
  defaultValue?: string
  onValueChange?: (value: string) => void
  orientation?: "horizontal" | "vertical"
  /** A pill that slides behind the active tab, or a line under it. */
  variant?: "pill" | "underline"
}

/**
 * Tabs whose indicator glides to the active tab and whose panels fade in as they change.
 * Inactive panels stay in the HTML (hidden), so their text is still indexed.
 */
export function AnimatedTabs({
  value,
  defaultValue,
  onValueChange,
  orientation = "horizontal",
  variant = "pill",
  className,
  children,
  ...props
}: AnimatedTabsProps) {
  const [internal, setInternal] = React.useState(defaultValue)
  const baseId = React.useId()
  const current = value ?? internal

  const [first] = React.useState(current)
  const [ready, setReady] = React.useState(false)
  if (!ready && current !== first) setReady(true)

  const select = React.useCallback(
    (next: string) => {
      if (value === undefined) setInternal(next)
      onValueChange?.(next)
    },
    [value, onValueChange]
  )

  return (
    <TabsContext.Provider value={{ value: current, select, orientation, variant, baseId, ready }}>
      <div
        data-slot="animated-tabs"
        data-orientation={orientation}
        className={cn(orientation === "vertical" ? "flex gap-6" : "flex flex-col gap-6", className)}
        {...props}
      >
        {children}
      </div>
    </TabsContext.Provider>
  )
}

/** The edges of a sideways-scrolling list that have tabs hidden past them, or null when none do. */
function hiddenEdges(list: HTMLElement) {
  const { overflowX, direction } = getComputedStyle(list)
  const room = list.scrollWidth - list.clientWidth
  if (!/auto|scroll/.test(overflowX) || room < 1) return null
  // scrollLeft counts from the start edge, negative in right-to-left, so the distance works for both.
  const scrolled = Math.abs(list.scrollLeft)
  const start = scrolled > 1
  const end = scrolled < room - 1
  const [left, right] = direction === "rtl" ? [end, start] : [start, end]
  return left && right ? "both" : left ? "left" : right ? "right" : null
}

/** Width of a faded edge, in rem. */
const FADE = 2
const MASKS = {
  left: `linear-gradient(to right, transparent, black ${FADE}rem)`,
  right: `linear-gradient(to left, transparent, black ${FADE}rem)`,
  both: `linear-gradient(to right, transparent, black ${FADE}rem, black calc(100% - ${FADE}rem), transparent)`,
}

export function AnimatedTabsList({
  className,
  children,
  onKeyDown,
  style,
  ref,
  ...props
}: React.ComponentProps<"div">) {
  const { value, orientation, variant, ready } = useTabs()
  const reduce = useReducedMotion()
  const list = React.useRef<HTMLDivElement>(null)
  React.useImperativeHandle(ref, () => list.current!, [])
  // A row given overflow-x auto that is too narrow for its tabs scrolls, and fades the edges tabs
  // are hidden past, so people can tell there are more.
  const [edges, setEdges] = React.useState<keyof typeof MASKS | null>(null)
  const fade = orientation === "horizontal" && edges ? MASKS[edges] : undefined

  React.useEffect(() => {
    const element = list.current
    if (!element || orientation === "vertical") return
    const update = () => setEdges(hiddenEdges(element))
    // Each tab is watched as well as the row: a label that changes, a font that loads or a tab that
    // comes or goes can change what fits while the row keeps its size.
    const resizes = new ResizeObserver(update)
    const observe = () => [element, ...element.children].forEach((node) => resizes.observe(node))
    const mutations = new MutationObserver(() => {
      observe()
      update()
    })
    // A dir changed anywhere on the page swaps the sides of the row without a resize or a scroll.
    const directions = new MutationObserver(update)
    observe()
    mutations.observe(element, { childList: true })
    directions.observe(document.documentElement, { subtree: true, attributeFilter: ["dir"] })
    element.addEventListener("scroll", update, { passive: true })
    return () => {
      resizes.disconnect()
      mutations.disconnect()
      directions.disconnect()
      element.removeEventListener("scroll", update)
    }
  }, [orientation])

  // The selected tab scrolls fully into view, clear of the faded edges. Focus does not scroll a tab
  // that is only partly hidden, so one chosen by keyboard could stay half under the fade.
  React.useEffect(() => {
    const element = list.current
    const tab = element?.querySelector('[role="tab"][aria-selected="true"]')
    if (!element || !tab || orientation === "vertical" || !hiddenEdges(element)) return
    const inset = FADE * parseFloat(getComputedStyle(document.documentElement).fontSize)
    const row = element.getBoundingClientRect()
    const start = row.left + element.clientLeft + inset
    const end = row.left + element.clientLeft + element.clientWidth - inset
    const { left, right } = tab.getBoundingClientRect()
    const by = left < start ? left - start : right > end ? right - end : 0
    if (by) element.scrollBy({ left: by, behavior: ready && !reduce ? "smooth" : "instant" })
  }, [value, orientation, ready, reduce])

  // Arrow keys, Home and End move between tabs and select them, as in the WAI-ARIA tabs pattern.
  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    onKeyDown?.(event)
    const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)'))
    const index = tabs.indexOf(document.activeElement as HTMLButtonElement)
    if (index === -1) return
    const next = orientation === "vertical" ? "ArrowDown" : "ArrowRight"
    const previous = orientation === "vertical" ? "ArrowUp" : "ArrowLeft"
    const moves: Record<string, number> = { [next]: index + 1, [previous]: index - 1, Home: 0, End: tabs.length - 1 }
    const move = moves[event.key]
    if (move === undefined) return
    event.preventDefault()
    const tab = tabs[(move + tabs.length) % tabs.length]
    tab?.focus()
    tab?.click()
  }

  return (
    <div
      ref={list}
      role="tablist"
      aria-orientation={orientation}
      data-slot="animated-tabs-list"
      onKeyDown={handleKeyDown}
      style={fade ? { ...style, maskImage: fade } : style}
      className={cn(
        variant === "pill" ? "inline-flex w-fit items-center gap-1 rounded-full bg-muted p-1" : "flex gap-6 border-b",
        orientation === "vertical" &&
          (variant === "pill" ? "flex-col items-stretch rounded-2xl" : "flex-col gap-1 border-b-0 border-l"),
        className
      )}
      {...props}
    >
      {children}
    </div>
  )
}

export interface AnimatedTabsTriggerProps extends React.ComponentProps<"button"> {
  value: string
}

export function AnimatedTabsTrigger({ value, className, children, onClick, ...props }: AnimatedTabsTriggerProps) {
  const { value: current, select, orientation, variant, baseId } = useTabs()
  const reduce = useReducedMotion()
  const active = current === value

  return (
    <button
      type="button"
      role="tab"
      id={`${baseId}tab-${value}`}
      aria-selected={active}
      aria-controls={`${baseId}panel-${value}`}
      tabIndex={active || current === undefined ? 0 : -1}
      data-slot="animated-tabs-trigger"
      data-state={active ? "active" : "inactive"}
      onClick={(event) => {
        onClick?.(event)
        if (!event.defaultPrevented) select(value)
      }}
      className={cn(
        "relative inline-flex items-center gap-2 text-sm font-medium whitespace-nowrap transition-colors outline-none",
        "focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50",
        variant === "pill" ? "h-8 justify-center rounded-full px-4" : "rounded-sm pt-1 pb-3",
        orientation === "vertical" && (variant === "pill" ? "justify-start rounded-xl" : "px-4 py-2"),
        active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
        className
      )}
      {...props}
    >
      {active ? (
        <motion.span
          layoutId={`${baseId}indicator`}
          aria-hidden
          className={cn(
            "absolute",
            variant === "pill"
              ? "inset-0 rounded-[inherit] bg-background shadow-sm ring-1 ring-black/5 dark:ring-white/10"
              : orientation === "vertical"
                ? "inset-y-0 -left-px w-0.5 rounded-full bg-foreground"
                : "inset-x-0 -bottom-px h-0.5 rounded-full bg-foreground"
          )}
          transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 420, damping: 34 }}
        />
      ) : null}
      <span className="relative">{children}</span>
    </button>
  )
}

export interface AnimatedTabsContentProps extends DivProps {
  value: string
}

export function AnimatedTabsContent({ value, className, children, ...props }: AnimatedTabsContentProps) {
  const { value: current, baseId, ready } = useTabs()
  const reduce = useReducedMotion()
  const active = current === value
  const shared = {
    id: `${baseId}panel-${value}`,
    role: "tabpanel",
    "aria-labelledby": `${baseId}tab-${value}`,
    tabIndex: 0,
    "data-slot": "animated-tabs-content",
    "data-state": active ? "active" : "inactive",
  } as const

  if (!active) {
    return (
      <div {...shared} hidden className={className} {...props}>
        {children}
      </div>
    )
  }

  return (
    <motion.div
      {...shared}
      initial={ready && !reduce ? { opacity: 0, y: 8, filter: "blur(4px)" } : false}
      animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
      transition={{ duration: 0.4, ease: EASE }}
      className={cn("rounded-xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50", className)}
      {...props}
    >
      {children}
    </motion.div>
  )
}
