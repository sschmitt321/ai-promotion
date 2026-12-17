
import * as React from "react"

import { t } from "@/i18n"
import { cn } from "@/lib/utils"
import { AnimatedTooltip } from "@/components/ui/animated-tooltip"
import { CommandPalette, CommandPaletteTrigger, type CommandPaletteItem } from "@/components/ui/command-palette"

export type NavItem = {
  label: string
  href: string
  /** A 16px icon, such as an inline SVG. The collapsed sidebar shows only the icons. */
  icon?: React.ReactNode
  /** A short count or word after the label, such as "3" or "New". A dot stands in for it while collapsed. */
  badge?: string
}

/** Links that belong together. The label heads them in the sidebar and in search. */
export type NavGroup = { label?: string; items: NavItem[] }

export type ShellUser = {
  name: string
  email?: string
  /** Photo URL. Without one, or while it loads, the initials show. */
  image?: string
}

export type ShellBrand = {
  label: string
  href: string
  /** A mark about 32px square. Defaults to the first letter of the label on the primary colour. */
  logo?: React.ReactNode
}

/** A link or an action in the account menu. */
export type ShellMenuItem = { label: string; href?: string; onSelect?: () => void }

export type ShellNotification = {
  id: string
  title: string
  description?: string
  /** When it happened, written for people, such as "2h ago". */
  time?: string
  href?: string
  unread?: boolean
}

export type ShellSearch = {
  /** Text on the search button, and the name of the palette. */
  label?: string
  /** More to find besides the pages in nav, such as actions or recent records. */
  items?: CommandPaletteItem[]
}

export interface DashboardShellProps extends React.ComponentProps<"div"> {
  /** Name and mark at the top of the sidebar, and in the top bar on small screens. It links home. */
  brand: ShellBrand
  /** Groups of links in the sidebar, the drawer and search. */
  nav: NavGroup[]
  /** The href of the page shown. The link with this exact href gets aria-current="page". */
  current: string
  /** Shown at the foot of the sidebar and in the account menu. */
  user: ShellUser
  /** Links and actions in the account menu, under the name. */
  userMenu?: ShellMenuItem[]
  /** A search button that opens a Command Palette over the nav, and ⌘K. null hides it. */
  search?: ShellSearch | null
  /** A bell in the top bar, marked while any are unread, that opens these, newest first. Leave it out to hide the bell. */
  notifications?: ShellNotification[]
  /** More controls in the top bar, before the bell. */
  actions?: React.ReactNode
  /** Called with the href when one of the shell's links or a search result is chosen with a plain click or Enter. Pass router.push to move on the client. Without it, links load the page. */
  onNavigate?: (href: string) => void
}

// Whether the desktop sidebar is collapsed to icons. It lives in memory for the whole page, so it
// holds while pages that each render a shell come and go, and a reload starts expanded.
let collapsedNow = false
const listeners = new Set<() => void>()

function setCollapsed(next: boolean) {
  collapsedNow = next
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const getCollapsed = () => collapsedNow
// The static HTML always has the sidebar expanded.
const getServerCollapsed = () => false

const focusRing = "outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"

const iconButton = cn(
  "relative grid size-9 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
  focusRing
)

const menuRow = cn(
  "flex w-full items-center rounded-lg px-2.5 py-2 text-start text-sm transition-colors hover:bg-muted",
  focusRing
)

const ICONS = {
  menu: "M2.5 4.5h11M2.5 8h11M2.5 11.5h11",
  sidebar: "M4 2.75h8a2 2 0 0 1 2 2v6.5a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6.5a2 2 0 0 1 2-2ZM6.25 2.75v10.5",
  close: "m4 4 8 8M12 4l-8 8",
  bell: "M4.25 6.75a3.75 3.75 0 0 1 7.5 0v2.5l1.25 2H3l1.25-2v-2.5ZM6.5 13a1.5 1.5 0 0 0 3 0",
}

function Icon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden className="size-4">
      <path d={d} stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase()
}

/** The photo on a layer above the initials, so a missing photo shows the initials. */
function Avatar({ user, className }: { user: ShellUser; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "relative grid size-8 shrink-0 place-items-center overflow-hidden rounded-full bg-muted text-xs font-semibold text-muted-foreground",
        className
      )}
    >
      {initials(user.name)}
      {user.image ? (
        <span className="absolute inset-0 bg-cover bg-center" style={{ backgroundImage: `url("${user.image}")` }} />
      ) : null}
    </span>
  )
}

type Follow = (event: React.MouseEvent<HTMLAnchorElement>) => void

function BrandLink({
  brand,
  collapsed = false,
  onClick,
  className,
}: {
  brand: ShellBrand
  collapsed?: boolean
  onClick: Follow
  className?: string
}) {
  return (
    <a
      href={brand.href}
      onClick={onClick}
      className={cn("flex min-w-0 items-center gap-2.5 rounded-lg font-semibold tracking-tight", focusRing, className)}
    >
      <span aria-hidden className="grid size-8 shrink-0 place-items-center">
        {brand.logo ?? (
          <span className="grid size-8 place-items-center rounded-lg bg-primary text-sm text-primary-foreground">
            {brand.label.charAt(0)}
          </span>
        )}
      </span>
      <span className={collapsed ? "sr-only" : "truncate"}>{brand.label}</span>
    </a>
  )
}

function NavLink({
  item,
  here,
  collapsed,
  onClick,
}: {
  item: NavItem
  here: boolean
  collapsed: boolean
  onClick: Follow
}) {
  const link = (
    <a
      href={item.href}
      aria-current={here ? "page" : undefined}
      onClick={onClick}
      className={cn(
        "flex h-9 items-center gap-3 rounded-lg px-2.5 text-sm transition-colors",
        focusRing,
        here
          ? "bg-accent font-medium text-accent-foreground"
          : "text-muted-foreground hover:bg-muted hover:text-foreground"
      )}
    >
      <span aria-hidden className="relative grid size-4 shrink-0 place-items-center [&_svg]:size-4">
        {item.icon ?? (collapsed ? <span className="text-[0.6875rem] leading-none font-semibold">{item.label.charAt(0)}</span> : null)}
        {collapsed && item.badge ? <span className="absolute -end-1 -top-1 size-1.5 rounded-full bg-primary" /> : null}
      </span>
      <span className={collapsed ? "sr-only" : "min-w-0 flex-1 truncate"}>{item.label}</span>
      {item.badge ? (
        <span
          className={
            collapsed
              ? "sr-only"
              : "shrink-0 rounded-full bg-primary px-1.5 text-[0.6875rem] leading-[1.125rem] font-semibold text-primary-foreground tabular-nums"
          }
        >
          {item.badge}
        </span>
      ) : null}
    </a>
  )
  if (!collapsed) return link
  // Collapsed, the label shows beside the icon on hover and keyboard focus.
  return (
    <AnimatedTooltip
      side="right"
      content={
        item.badge ? (
          <span className="flex items-center gap-1.5">
            {item.label}
            <span className="rounded-full bg-background px-1.5 text-foreground tabular-nums">{item.badge}</span>
          </span>
        ) : (
          item.label
        )
      }
    >
      {link}
    </AnimatedTooltip>
  )
}

function SidebarNav({
  nav,
  current,
  collapsed,
  onFollow,
}: {
  nav: NavGroup[]
  current: string
  collapsed: boolean
  onFollow: Follow
}) {
  const id = React.useId()
  return (
    <nav aria-label={t("common.mainNav")} className="flex flex-col gap-5">
      {nav.map((group, index) => (
        <div key={`${index}${group.label ?? ""}`}>
          {/* The label names its list, so screen readers hear it once, with the list. */}
          {group.label ? (
            <p
              id={`${id}${index}`}
              aria-hidden
              className="flex h-7 items-center px-2.5 text-xs font-medium text-muted-foreground"
            >
              <span className={collapsed ? "sr-only" : "truncate"}>{group.label}</span>
              {collapsed ? <span aria-hidden className="mx-auto h-px w-4 bg-border" /> : null}
            </p>
          ) : null}
          <ul aria-labelledby={group.label ? `${id}${index}` : undefined} className="flex flex-col gap-0.5">
            {group.items.map((item) => (
              <li key={`${item.label}${item.href}`}>
                <NavLink item={item} here={item.href === current} collapsed={collapsed} onClick={onFollow} />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  )
}

/** Brand, links and the user, in the desktop sidebar and in the drawer. */
function SidebarBody({
  brand,
  nav,
  current,
  user,
  collapsed,
  onFollow,
  onClose,
}: {
  brand: ShellBrand
  nav: NavGroup[]
  current: string
  user: ShellUser
  collapsed: boolean
  onFollow: Follow
  /** Adds a close button, for the drawer. */
  onClose?: () => void
}) {
  return (
    <div className="flex h-full flex-col bg-muted/40">
      {/* The brand sits inside the page's scroll padding but never moves, so focusing it must not
          scroll the page. Its scroll margins move the area the browser brings into view past the padding. */}
      <div className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
        <BrandLink brand={brand} collapsed={collapsed} onClick={onFollow} className="-scroll-mt-20 scroll-mb-20" />
        {onClose ? (
          <button type="button" aria-label={t("common.closeMenu")} onClick={onClose} className={cn(iconButton, "-me-2 ms-auto")}>
            <Icon d={ICONS.close} />
          </button>
        ) : null}
      </div>
      {/* The links start 1.75rem below the brand, under the page's scroll padding, and the list keeps
          a focused link that far inside its edges, so Tab and Shift+Tab never scroll the page. */}
      <div className="min-h-0 flex-1 scroll-py-7 overflow-x-hidden overflow-y-auto overscroll-contain px-3.5 py-7">
        <SidebarNav nav={nav} current={current} collapsed={collapsed} onFollow={onFollow} />
      </div>
      <div className="shrink-0 border-t p-3">
        <div className="flex items-center gap-3 p-1">
          <Avatar user={user} />
          <span className={collapsed ? "sr-only" : "min-w-0 flex-1"}>
            <span className="block truncate text-sm font-medium">{user.name}</span>
            {user.email ? <span className="block truncate text-xs text-muted-foreground">{user.email}</span> : null}
          </span>
        </div>
      </div>
    </div>
  )
}

/**
 * A button in the top bar with a panel under it. Choosing a link or a button in the panel, or
 * Escape, closes it and hands focus back to the button. A press or focus outside closes it too.
 */
function BarMenu({
  label,
  trigger,
  triggerClassName,
  panelClassName,
  children,
}: {
  label: string
  trigger: React.ReactNode
  triggerClassName: string
  panelClassName: string
  children: React.ReactNode
}) {
  const [open, setOpen] = React.useState(false)
  const rootRef = React.useRef<HTMLDivElement>(null)
  const buttonRef = React.useRef<HTMLButtonElement>(null)
  const panelId = React.useId()

  React.useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      setOpen(false)
      buttonRef.current?.focus()
    }
    const onOutside = (event: Event) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener("keydown", onKeyDown)
    document.addEventListener("pointerdown", onOutside)
    document.addEventListener("focusin", onOutside)
    return () => {
      document.removeEventListener("keydown", onKeyDown)
      document.removeEventListener("pointerdown", onOutside)
      document.removeEventListener("focusin", onOutside)
    }
  }, [open])

  return (
    // Below sm the panel hangs from the header and spans the bar. From sm it hangs from its button.
    <div ref={rootRef} className="sm:relative">
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen(!open)}
        className={triggerClassName}
      >
        {trigger}
      </button>
      {open ? (
        <div
          id={panelId}
          data-panel=""
          // Runs after the link or button's own handler, such as onNavigate.
          onClick={(event) => {
            if (!(event.target as Element).closest("a, button")) return
            setOpen(false)
            buttonRef.current?.focus()
          }}
          className={cn(
            "absolute inset-x-4 top-full mt-2 overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-lg sm:inset-x-auto sm:end-0",
            "transition-[opacity,translate] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] starting:opacity-0 motion-safe:starting:[translate:0_-0.25rem] motion-reduce:transition-none",
            panelClassName
          )}
        >
          {children}
        </div>
      ) : null}
    </div>
  )
}

function Notifications({ items, onFollow }: { items: ShellNotification[]; onFollow: Follow }) {
  const titleId = React.useId()
  const unread = items.filter((item) => item.unread).length

  return (
    <BarMenu
      label={unread ? `Notifications, ${unread} unread` : "Notifications"}
      trigger={
        <>
          <Icon d={ICONS.bell} />
          {unread ? <span aria-hidden className="absolute end-1.5 top-1.5 size-2 rounded-full bg-primary ring-2 ring-background" /> : null}
        </>
      }
      triggerClassName={iconButton}
      panelClassName="sm:w-80"
    >
      <div className="flex items-center justify-between gap-3 border-b px-4 py-3">
        <h2 id={titleId} className="text-sm font-semibold">
          Notifications
        </h2>
        {unread ? <span className="text-xs text-muted-foreground">{unread} new</span> : null}
      </div>
      {items.length ? (
        <ul
          aria-labelledby={titleId}
          className="flex max-h-[min(26rem,calc(100dvh-8rem))] flex-col gap-0.5 overflow-y-auto overscroll-contain p-1.5"
        >
          {items.map((item) => {
            const body = (
              <>
                <span
                  aria-hidden
                  className={cn("mt-1.5 size-2 shrink-0 rounded-full", item.unread ? "bg-primary" : "bg-transparent")}
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">
                    {item.title}
                    {item.unread ? <span className="sr-only"> (unread)</span> : null}
                  </span>
                  {item.description ? <span className="block text-sm text-muted-foreground">{item.description}</span> : null}
                  {item.time ? <span className="mt-0.5 block text-xs text-muted-foreground">{item.time}</span> : null}
                </span>
              </>
            )
            return (
              <li key={item.id}>
                {item.href ? (
                  <a
                    href={item.href}
                    onClick={onFollow}
                    className={cn("flex gap-3 rounded-lg px-2.5 py-2 transition-colors hover:bg-muted", focusRing)}
                  >
                    {body}
                  </a>
                ) : (
                  <div className="flex gap-3 px-2.5 py-2">{body}</div>
                )}
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="px-4 py-8 text-center text-sm text-muted-foreground">You&apos;re all caught up.</p>
      )}
    </BarMenu>
  )
}

function AccountMenu({ user, items, onFollow }: { user: ShellUser; items: ShellMenuItem[]; onFollow: Follow }) {
  return (
    <BarMenu
      label={t("common.accountMenu")}
      trigger={<Avatar user={user} />}
      triggerClassName={cn("grid size-9 shrink-0 place-items-center rounded-full", focusRing)}
      panelClassName="sm:w-64"
    >
      <div className="flex items-center gap-3 px-4 py-3">
        <Avatar user={user} className="size-10" />
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{user.name}</p>
          {user.email ? <p className="truncate text-xs text-muted-foreground">{user.email}</p> : null}
        </div>
      </div>
      {items.length ? (
        <ul className="flex flex-col gap-0.5 border-t p-1.5">
          {items.map((item) => (
            <li key={`${item.label}${item.href ?? ""}`}>
              {item.href ? (
                <a
                  href={item.href}
                  onClick={(event) => {
                    item.onSelect?.()
                    onFollow(event)
                  }}
                  className={menuRow}
                >
                  {item.label}
                </a>
              ) : (
                <button type="button" onClick={item.onSelect} className={menuRow}>
                  {item.label}
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </BarMenu>
  )
}

/**
 * The frame of an app's dashboard: a sidebar of grouped links that collapses to icons, a sticky top
 * bar with search, notifications and the account menu, and the page. Below lg the sidebar is a
 * drawer opened from the top bar.
 */
export function DashboardShell({
  brand,
  nav,
  current,
  user,
  userMenu = [],
  search = {},
  notifications,
  actions,
  onNavigate,
  className,
  children,
  ...props
}: DashboardShellProps) {
  const collapsed = React.useSyncExternalStore(subscribe, getCollapsed, getServerCollapsed)
  const id = React.useId()
  const drawerRef = React.useRef<HTMLDialogElement>(null)
  const menuButtonRef = React.useRef<HTMLButtonElement>(null)
  const pressedBackdrop = React.useRef(false)

  // A plain click on one of the shell's links goes through onNavigate. Modifier and middle clicks,
  // and clicks a handler further out already took, keep the browser's way.
  const follow: Follow = (event) => {
    if (!onNavigate || event.defaultPrevented || event.button !== 0) return
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    onNavigate(event.currentTarget.getAttribute("href") ?? "")
  }

  const closeDrawer = () => drawerRef.current?.close()

  function openDrawer() {
    const drawer = drawerRef.current
    if (!drawer || drawer.open) return
    drawer.showModal()
    // Focus starts on the page being shown.
    drawer.querySelector<HTMLElement>('[aria-current="page"]')?.focus()
  }

  // Close the drawer when the page changes, and when Next.js hides the page with Activity, which
  // keeps the DOM. A modal drawer left open would make the page shown next inert.
  React.useLayoutEffect(() => {
    const drawer = drawerRef.current
    drawer?.close()
    return () => drawer?.close()
  }, [current])

  // Left open while the window grows past lg, the drawer would sit over the sidebar.
  React.useEffect(() => {
    const wide = window.matchMedia("(min-width: 64rem)")
    const onChange = () => {
      if (wide.matches) drawerRef.current?.close()
    }
    wide.addEventListener("change", onChange)
    return () => wide.removeEventListener("change", onChange)
  }, [])

  const searchLabel = search?.label ?? "Search"
  const pages: CommandPaletteItem[] = nav.flatMap((group) =>
    group.items.map((item) => ({ label: item.label, href: item.href, icon: item.icon, group: group.label }))
  )

  return (
    <div
      data-slot="dashboard-shell"
      className={cn("flex min-h-dvh bg-background text-foreground", className)}
      {...props}
    >
      <a
        href="#main-content"
        className="fixed start-3 top-3 z-50 -translate-y-16 rounded-lg bg-background px-4 py-2 text-sm font-medium shadow-md ring-1 ring-border transition-transform outline-none focus:translate-y-0 focus-visible:ring-[3px] focus-visible:ring-ring/50 motion-reduce:transition-none"
      >
        {t("common.skipToContent")}
      </a>

      <aside
        id={`${id}sidebar`}
        className={cn(
          "sticky top-0 hidden h-dvh shrink-0 overflow-clip border-e lg:block",
          "transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
          collapsed ? "w-16" : "w-64"
        )}
      >
        <SidebarBody brand={brand} nav={nav} current={current} user={user} collapsed={collapsed} onFollow={follow} />
      </aside>

      <dialog
        ref={drawerRef}
        id={`${id}drawer`}
        aria-label={t("common.menu")}
        onClose={() => menuButtonRef.current?.focus()}
        // A press that starts in the drawer and ends outside, such as selecting text, is not a click outside.
        onPointerDown={(event) => {
          pressedBackdrop.current = event.target === event.currentTarget
        }}
        onClick={(event) => {
          if (pressedBackdrop.current && event.target === event.currentTarget) event.currentTarget.close()
        }}
        // Logical sides put the drawer, and the edge it slides in from, on the start side in either
        // direction, with its border on the inside. end-auto drops the end inset dialogs get by
        // default, which would otherwise decide the side from html's direction alone.
        className={cn(
          "fixed inset-y-0 start-0 end-auto z-50 m-0 h-dvh max-h-none w-72 max-w-[calc(100%-3rem)] overflow-hidden border-0 border-e bg-background p-0 text-foreground shadow-xl",
          "backdrop:bg-black/40 backdrop:transition-opacity backdrop:duration-300 not-open:backdrop:opacity-0 starting:open:backdrop:opacity-0",
          "transition-[translate,display,overlay] transition-discrete duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] not-open:-translate-x-full starting:open:-translate-x-full rtl:not-open:translate-x-full rtl:starting:open:translate-x-full motion-reduce:transition-none motion-reduce:backdrop:transition-none"
        )}
      >
        <SidebarBody
          brand={brand}
          nav={nav}
          current={current}
          user={user}
          collapsed={false}
          onFollow={(event) => {
            closeDrawer()
            follow(event)
          }}
          onClose={closeDrawer}
        />
      </dialog>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* html gets scroll padding of the bar's height plus 1.5rem, so anchor jumps, Skip to content
            and keyboard focus land below the bar instead of under it. The bar's own links and buttons
            sit inside that padding but never move, so focusing one must not scroll the page. Their
            scroll margins move the area the browser brings into view 5rem down, past the padding. The
            palette and the open panels sit lower or in the top layer and keep their own. */}
        <header className="sticky top-0 z-30 border-b bg-background/85 backdrop-blur-md [html:has(&)]:scroll-pt-20 [&_:is(a,button):not(dialog_*,[popover]_*,[data-panel]_*)]:-scroll-mt-20 [&_:is(a,button):not(dialog_*,[popover]_*,[data-panel]_*)]:scroll-mb-20">
          <div className="flex h-14 items-center gap-2 px-4 sm:px-6 lg:px-8">
            <button
              ref={menuButtonRef}
              type="button"
              aria-label={t("common.menu")}
              aria-haspopup="dialog"
              aria-controls={`${id}drawer`}
              onClick={openDrawer}
              className={cn(iconButton, "-ms-2 lg:hidden")}
            >
              <Icon d={ICONS.menu} />
            </button>
            <button
              type="button"
              aria-label={collapsed ? t("common.expandSidebar") : t("common.collapseSidebar")}
              aria-expanded={!collapsed}
              aria-controls={`${id}sidebar`}
              onClick={() => setCollapsed(!collapsed)}
              className={cn(iconButton, "-ms-2 hidden lg:grid")}
            >
              <Icon d={ICONS.sidebar} />
            </button>
            <BrandLink brand={brand} onClick={follow} className="lg:hidden" />

            <div className="ms-auto flex min-w-0 items-center justify-end gap-1 sm:gap-2 lg:ms-0 lg:flex-1">
              {search ? (
                <CommandPalette
                  items={[...pages, ...(search.items ?? [])]}
                  onNavigate={onNavigate}
                  placeholder={`${searchLabel}…`}
                  aria-label={searchLabel}
                >
                  <CommandPaletteTrigger
                    label={searchLabel}
                    className="max-sm:size-9 max-sm:justify-center max-sm:px-0 max-sm:[&>kbd]:hidden max-sm:[&>span]:sr-only sm:w-56 lg:me-auto lg:w-72"
                  />
                </CommandPalette>
              ) : null}
              {actions}
              {notifications ? <Notifications items={notifications} onFollow={follow} /> : null}
              <AccountMenu user={user} items={userMenu} onFollow={follow} />
            </div>
          </div>
        </header>

        <main
          id="main-content"
          tabIndex={-1}
          className="mx-auto w-full max-w-7xl min-w-0 flex-1 px-4 py-6 outline-none sm:px-6 lg:px-8 lg:py-8"
        >
          {children}
        </main>
      </div>
    </div>
  )
}
