
import * as React from "react"
import { flushSync } from "react-dom"

import { cn } from "@/lib/utils"

export interface CommandPaletteItem {
  label: string
  /** Makes the item a link. Enter and a plain click call onNavigate; a modifier click opens a new tab. */
  href?: string
  /** Runs when the item is chosen, after the palette has closed. */
  onSelect?: () => void
  /** Items with the same group sit together under its heading. */
  group?: string
  /** A quieter second line. Searched after the label and the keywords. */
  description?: string
  /** Words that match but are not shown, such as synonyms. */
  keywords?: string
  icon?: React.ReactNode
  /** Shown at the end of the row, such as "⌘N". The palette does not bind it. */
  shortcut?: string
}

/** An item and its position in `items`, which keys it while the results change. */
type Entry = { item: CommandPaletteItem; key: number }
type Section = { group: string; entries: Entry[] }

/** Lower case without accents, so "cafe" finds "Café". */
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()

/** 0 when a word matches nowhere. A word counts most in the label, then the keywords, then the description. */
function score(item: CommandPaletteItem, words: string[]) {
  const label = fold(item.label)
  const keywords = fold(item.keywords ?? "")
  const description = fold(item.description ?? "")
  let total = 0
  for (const word of words) {
    const points = label.startsWith(word)
      ? 8
      : label.includes(` ${word}`)
        ? 6
        : label.includes(word)
          ? 4
          : keywords.includes(word)
            ? 2
            : description.includes(word)
              ? 1
              : 0
    if (!points) return 0
    total += points
  }
  return total
}

/** The matches, grouped. Groups come in the order of their best match and keep the ranking inside. */
function search(items: CommandPaletteItem[], query: string): Section[] {
  const words = fold(query).split(/\s+/).filter(Boolean)
  const ranked = items
    .map((item, key) => ({ item, key, score: words.length ? score(item, words) : 1 }))
    .filter((match) => match.score > 0)
    .sort((a, b) => b.score - a.score || a.key - b.key)
  const groups = new Map<string, Entry[]>()
  for (const { item, key } of ranked) {
    const group = item.group ?? ""
    const entries = groups.get(group)
    if (entries) entries.push({ item, key })
    else groups.set(group, [{ item, key }])
  }
  return Array.from(groups, ([group, entries]) => ({ group, entries }))
}

function isTyping(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
  )
}

function SearchIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden className={className}>
      <circle cx="7" cy="7" r="4.75" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="m10.5 10.5 3.25 3.25"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  )
}

const kbd =
  "inline-flex h-5 min-w-5 items-center justify-center rounded border bg-background px-1 font-sans text-[0.6875rem] text-muted-foreground"

type PaletteContextValue = { show: () => void; hotkey: boolean }

const PaletteContext = React.createContext<PaletteContextValue | null>(null)

export interface CommandPaletteProps extends Omit<
  React.ComponentProps<"dialog">,
  "open" | "children" | "ref"
> {
  /** What the palette lists, in this order until a search ranks them. */
  items: CommandPaletteItem[]
  /** Controlled open state. */
  open?: boolean
  /** Open on first render when uncontrolled. */
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  /** ⌘K or Ctrl+K toggles the palette, and / opens it when focus is not in a text field. */
  hotkey?: boolean
  placeholder?: string
  /** Shown when nothing matches. */
  emptyMessage?: React.ReactNode
  /** Called with an item's href on Enter or a plain click. Defaults to a full page load. */
  onNavigate?: (href: string) => void
  /** Where the trigger goes. A CommandPaletteTrigger anywhere inside opens this palette. */
  children?: React.ReactNode
}

/**
 * A search dialog for pages and actions. A native modal dialog keeps focus inside, closes on
 * Escape and hands focus back. The input is a combobox over grouped results: every word must
 * match, the label counts most, the arrows wrap and Enter runs the active item.
 */
export function CommandPalette({
  items,
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  hotkey = true,
  placeholder = "Type a command or search…",
  emptyMessage = "No results found.",
  onNavigate,
  children,
  className,
  onCancel,
  onClose,
  onClick,
  onPointerDown,
  ...props
}: CommandPaletteProps) {
  const [internalOpen, setInternalOpen] = React.useState(defaultOpen)
  const open = openProp ?? internalOpen
  const [query, setQuery] = React.useState("")
  // null follows the best match. A key stays on its item while that item is still listed.
  const [activeKey, setActiveKey] = React.useState<number | null>(null)
  // Each opening starts from an empty query.
  const [wasOpen, setWasOpen] = React.useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setQuery("")
      setActiveKey(null)
    }
  }
  const dialogRef = React.useRef<HTMLDialogElement>(null)
  const inputRef = React.useRef<HTMLInputElement>(null)
  const listRef = React.useRef<HTMLDivElement>(null)
  const pressedBackdrop = React.useRef(false)
  const pointer = React.useRef("")
  const id = React.useId()

  const sections = React.useMemo(() => search(items, query), [items, query])
  const results = sections.flatMap((section) => section.entries)
  const active = results.find((entry) => entry.key === activeKey) ?? results[0]
  const optionId = (key: number) => `${id}-option-${key}`
  const count = results.length

  const setOpen = React.useCallback(
    (next: boolean) => {
      if (openProp === undefined) setInternalOpen(next)
      onOpenChange?.(next)
    },
    [openProp, onOpenChange]
  )

  // Every close goes through state and commits before close() returns. Focus is back where it was
  // before an action runs, and an action or a shortcut that reopens the palette reopens it.
  const close = () => flushSync(() => setOpen(false))

  // The dialog follows the open state. Next.js can hide a page with Activity, which cleans up
  // effects but keeps the DOM; the cleanup closes the modal then, or the page shown next is inert.
  React.useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
      inputRef.current?.focus()
      // The list is kept between openings; start it from the top with the first result in view.
      listRef.current?.scrollTo(0, 0)
    } else if (!open && dialog.open) {
      dialog.close()
    }
    return () => {
      if (open) dialog.close()
    }
  }, [open])

  React.useEffect(() => {
    if (!hotkey) return
    function onKeyDown(event: KeyboardEvent) {
      const dialog = dialogRef.current
      // A handler that ran first, such as an editor's own ⌘K, keeps the key.
      if (!dialog || event.defaultPrevented || event.repeat || event.isComposing) return
      // While another modal dialog is open, such as a second palette, the key is not ours.
      const modal = document.querySelector("dialog:modal")
      if (modal && modal !== dialog) return
      // Layouts without Latin letters report another character, so fall back to the key's position.
      const k =
        event.key.toLowerCase() === "k" || (event.code === "KeyK" && !/^[a-z]$/i.test(event.key))
      const toggle = k && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey
      const slash =
        event.key === "/" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !dialog.open &&
        !isTyping(event.target)
      if (!toggle && !slash) return
      event.preventDefault()
      setOpen(!dialog.open)
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [hotkey, setOpen])

  function choose(item: CommandPaletteItem) {
    close()
    item.onSelect?.()
    if (!item.href) return
    if (onNavigate) onNavigate(item.href)
    else window.location.assign(item.href)
  }

  function onInputKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    // An input method uses Enter and the arrows for its own candidates. Safari reports keyCode 229, not isComposing.
    if (event.nativeEvent.isComposing || event.keyCode === 229 || !active) return
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      const step = event.key === "ArrowDown" ? 1 : -1
      const next = results[(results.indexOf(active) + step + count) % count]!
      setActiveKey(next.key)
      document.getElementById(optionId(next.key))?.scrollIntoView({ block: "nearest" })
    } else if (event.key === "Enter") {
      event.preventDefault()
      choose(active.item)
    }
  }

  return (
    <PaletteContext.Provider value={{ show: () => setOpen(true), hotkey }}>
      {children}
      <dialog
        ref={dialogRef}
        data-slot="command-palette"
        aria-label="Command palette"
        {...props}
        // Escape closes through state too, instead of natively with a close event that arrives later.
        onCancel={(event) => {
          onCancel?.(event)
          event.preventDefault()
          close()
        }}
        onClose={(event) => {
          onClose?.(event)
          if (open && !event.currentTarget.open) setOpen(false)
        }}
        // A press that starts in the panel and ends outside, such as selecting text, is not a click outside.
        onPointerDown={(event) => {
          onPointerDown?.(event)
          pressedBackdrop.current = event.target === event.currentTarget
        }}
        onClick={(event) => {
          onClick?.(event)
          if (pressedBackdrop.current && event.target === event.currentTarget) close()
        }}
        className={cn(
          "bg-popover text-popover-foreground m-auto mt-4 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-xl flex-col overflow-hidden rounded-2xl border p-0 shadow-2xl open:flex sm:mt-[12vh] sm:max-h-[min(34rem,76dvh)]",
          "backdrop:bg-black/40 backdrop:transition-opacity backdrop:duration-200 starting:open:backdrop:opacity-0",
          // Safari ignores translate-y-2's var() chain inside @starting-style, so the offset is a literal.
          "transition-[opacity,translate] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] starting:open:opacity-0 motion-safe:starting:open:[translate:0_0.5rem]",
          className
        )}
      >
        <div className="flex shrink-0 items-center gap-3 border-b px-4">
          <SearchIcon className="text-muted-foreground size-4 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-label={placeholder}
            aria-expanded={count > 0}
            aria-controls={count ? `${id}-list` : undefined}
            aria-autocomplete="list"
            aria-activedescendant={active ? optionId(active.key) : undefined}
            placeholder={placeholder}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            enterKeyHint="go"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setActiveKey(null)
              listRef.current?.scrollTo(0, 0)
            }}
            onKeyDown={onInputKeyDown}
            className="placeholder:text-muted-foreground h-12 min-w-0 flex-1 bg-transparent text-base outline-none sm:text-sm"
          />
          <button
            type="button"
            onClick={close}
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 shrink-0 rounded-md border px-1.5 py-0.5 text-xs transition-colors outline-none focus-visible:ring-[3px]"
          >
            Esc<span className="sr-only"> to close</span>
          </button>
        </div>

        {count ? (
          <div
            ref={listRef}
            id={`${id}-list`}
            role="listbox"
            aria-label="Results"
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2"
          >
            {sections.map(({ group, entries }, sectionIndex) => (
              <div
                key={group}
                role={group ? "group" : undefined}
                aria-labelledby={group ? `${id}-group-${sectionIndex}` : undefined}
              >
                {group ? (
                  <div
                    id={`${id}-group-${sectionIndex}`}
                    aria-hidden
                    className="text-muted-foreground px-2 pt-2 pb-1 text-xs font-medium"
                  >
                    {group}
                  </div>
                ) : null}
                {entries.map(({ item, key }, index) => {
                  const selected = key === active?.key
                  const option = {
                    id: optionId(key),
                    role: "option",
                    "aria-selected": selected,
                    tabIndex: -1,
                    // Keeps focus, and the caret, in the input.
                    onMouseDown: (event: React.MouseEvent) => event.preventDefault(),
                    // WebKit sends mousemove when the list scrolls under a resting pointer. Only a real move picks.
                    onMouseMove: (event: React.MouseEvent) => {
                      const at = `${event.clientX},${event.clientY}`
                      if (at === pointer.current) return
                      pointer.current = at
                      setActiveKey(key)
                    },
                    className: cn(
                      "flex cursor-pointer scroll-mb-2 items-center gap-3 rounded-lg px-2 py-2 text-sm outline-none select-none",
                      // Scrolling up to a group's first item brings its heading along.
                      group && index === 0 ? "scroll-mt-9" : "scroll-mt-2",
                      selected && "bg-accent text-accent-foreground"
                    ),
                  }
                  const content = (
                    <>
                      {item.icon ? (
                        <span
                          aria-hidden
                          className="bg-background text-muted-foreground grid size-8 shrink-0 place-items-center rounded-md border [&_svg]:size-4"
                        >
                          {item.icon}
                        </span>
                      ) : null}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{item.label}</span>
                        {item.description ? (
                          <span className="text-muted-foreground block truncate text-xs">
                            {item.description}
                          </span>
                        ) : null}
                      </span>
                      {item.shortcut ? <kbd className={kbd}>{item.shortcut}</kbd> : null}
                    </>
                  )
                  return item.href ? (
                    <a
                      key={key}
                      {...option}
                      href={item.href}
                      onClick={(event) => {
                        // A modifier click opens the link the browser's way, in a new tab or window.
                        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
                          close()
                          return
                        }
                        event.preventDefault()
                        choose(item)
                      }}
                      onAuxClick={(event) => {
                        if (event.button === 1) close()
                      }}
                    >
                      {content}
                    </a>
                  ) : (
                    <div key={key} {...option} onClick={() => choose(item)}>
                      {content}
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
        ) : (
          <p className="text-muted-foreground px-4 py-10 text-center text-sm">{emptyMessage}</p>
        )}

        <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
          {query.trim()
            ? count === 1
              ? "1 result"
              : count
                ? `${count} results`
                : "No results"
            : ""}
        </p>

        <div
          aria-hidden
          className="text-muted-foreground hidden shrink-0 items-center gap-4 border-t px-4 py-2 text-xs sm:flex"
        >
          <span className="flex items-center gap-1">
            <kbd className={kbd}>↑</kbd>
            <kbd className={kbd}>↓</kbd> to move
          </span>
          <span className="flex items-center gap-1">
            <kbd className={kbd}>↵</kbd> to select
          </span>
        </div>
      </dialog>
    </PaletteContext.Provider>
  )
}

const subscribeNothing = () => () => {}
const isApple = () => /Mac|iPhone|iPad|iPod/.test(navigator.userAgent)

export interface CommandPaletteTriggerProps extends Omit<
  React.ComponentProps<"button">,
  "children"
> {
  /** The visible text. */
  label?: React.ReactNode
}

/** A search button that opens the palette it sits in and shows the shortcut for this platform. */
export function CommandPaletteTrigger({
  label = "Search",
  type = "button",
  className,
  onClick,
  ...props
}: CommandPaletteTriggerProps) {
  const palette = React.useContext(PaletteContext)
  // null on the server and while hydrating, so the static HTML never names the wrong key.
  const apple = React.useSyncExternalStore(subscribeNothing, isApple, () => null)
  if (!palette) throw new Error("CommandPaletteTrigger must be used inside <CommandPalette>.")

  return (
    <button
      type={type}
      data-slot="command-palette-trigger"
      aria-haspopup="dialog"
      aria-keyshortcuts={palette.hotkey ? "Meta+K Control+K /" : undefined}
      onClick={(event) => {
        onClick?.(event)
        if (!event.defaultPrevented) palette.show()
      }}
      className={cn(
        "bg-muted/50 text-muted-foreground inline-flex h-9 min-w-0 items-center gap-2 rounded-full border px-3 text-sm shadow-xs transition-colors outline-none",
        "hover:bg-muted hover:text-foreground focus-visible:ring-ring/50 focus-visible:ring-[3px] disabled:pointer-events-none disabled:opacity-50",
        className
      )}
      {...props}
    >
      <SearchIcon className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      {palette.hotkey ? (
        <kbd
          aria-hidden
          className={cn(
            "bg-background -mr-1.5 inline-flex h-6 shrink-0 items-center rounded-full border px-2 font-sans text-xs pointer-coarse:hidden",
            apple === null && "invisible"
          )}
        >
          {apple === false ? "Ctrl K" : "⌘K"}
        </kbd>
      ) : null}
    </button>
  )
}
