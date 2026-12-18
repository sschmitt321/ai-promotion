
import * as React from "react"

import { cn } from "@/lib/utils"

export type Column<Row> = {
  /** Unique among the columns. A sort names its column by this id. */
  id: string
  /** The header text. Sort announcements name the column by it too. */
  header: string
  /** What the column shows for a row. */
  cell: (row: Row) => React.ReactNode
  /** Makes the column sortable by this value: numbers by size, strings in the locale's order. */
  sortValue?: (row: Row) => string | number
  /** "end" lines the column up at the end with tabular figures, for numbers. */
  align?: "start" | "end"
  /** Classes for the column's header and body cells, such as a width. */
  className?: string
  /** Hides the column on screens narrower than this breakpoint. */
  hideBelow?: "sm" | "md" | "lg"
}

export type DataTableSort = { id: string; direction: "asc" | "desc" }

export interface DataTableProps<Row> extends Omit<React.ComponentProps<"div">, "children"> {
  columns: Column<Row>[]
  rows: Row[]
  /** A stable id for each row, used as its key. */
  getRowId: (row: Row) => string
  /** Names the table for screen readers. It is not shown, so put a visible heading near the table. */
  caption: string
  /** Controlled sort. null keeps the rows in the order given. */
  sort?: DataTableSort | null
  /** The sort to start with when uncontrolled. */
  defaultSort?: DataTableSort | null
  /** Called when a header is pressed, with the sort it asks for. */
  onSortChange?: (sort: DataTableSort) => void
  /** Rows per page. Infinity puts every row on one page. */
  pageSize?: number
  /** Shown in place of the rows when there are none. */
  empty?: React.ReactNode
  /** Placeholder rows while the data loads. */
  loading?: boolean
  /** Opens a row. A click anywhere on the row calls it, and so does Enter on the button its first cell becomes. */
  onRowClick?: (row: Row) => void
  /** Keeps the first column in view while the table scrolls sideways. */
  pinFirstColumn?: boolean
  /** Past this height the rows scroll inside the table, under a header that stays put. */
  maxHeight?: number | string
  /** Locale for sorting text and for the row counts. */
  locale?: string
  /** Words the table prints itself, for interfaces in another language. */
  labels?: Partial<DataTableLabels>
}

export type DataTableLabels = {
  previous: string
  next: string
  /** Read after Previous / Next by screen readers, such as " page". */
  page: string
  /** "1–10 of 25": the row range shown under the table. */
  range: (from: string, to: string, total: string) => string
  /** The same range, spoken. */
  rows: (from: string, to: string, total: string) => string
  sortedBy: (column: string, direction: "asc" | "desc") => string
}

const DEFAULT_LABELS: DataTableLabels = {
  previous: "Previous",
  next: "Next",
  page: " page",
  range: (from, to, total) => `${from}–${to} of ${total}`,
  rows: (from, to, total) => `Rows ${from} to ${to} of ${total}`,
  sortedBy: (column, direction) => `Sorted by ${column}, ${direction === "asc" ? "ascending" : "descending"}`,
}

const HIDE_BELOW = { sm: "max-sm:hidden", md: "max-md:hidden", lg: "max-lg:hidden" } as const

const SKELETON_WIDTHS = ["w-24", "w-14", "w-20", "w-16"]

const PATHS = {
  asc: "M8 12.5v-9M4.5 7 8 3.5 11.5 7",
  desc: "M8 3.5v9M4.5 9 8 12.5 11.5 9",
  none: "M5.5 6 8 3.5 10.5 6M5.5 10 8 12.5 10.5 10",
  previous: "M10 4 6 8l4 4",
  next: "m6 4 4 4-4 4",
}

const focusRing = "outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"

// Rows read this colour, so the pinned cell, which must be opaque, changes with its row.
const rowSurface =
  "[--row-bg:var(--card)] bg-(--row-bg) hover:[--row-bg:color-mix(in_srgb,var(--muted)_70%,var(--card))] has-[:focus-visible]:[--row-bg:color-mix(in_srgb,var(--muted)_70%,var(--card))]"

function Icon({ d, className }: { d: string; className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden className={cn("size-3.5 shrink-0", className)}>
      <path
        d={d}
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/**
 * Numbers by size and text in the locale's order, reversed when sign is -1. NaN, such as a
 * missing number, sorts last in both directions.
 */
function compare(a: string | number, b: string | number, collator: Intl.Collator, sign: number) {
  const aMissing = Number.isNaN(a)
  const bMissing = Number.isNaN(b)
  if (aMissing || bMissing) return Number(aMissing) - Number(bMissing)
  return (
    sign *
    (typeof a === "number" && typeof b === "number" ? a - b : collator.compare(String(a), String(b)))
  )
}

/**
 * A data table: sortable columns, pages, loading and empty states, and rows that open. On narrow
 * screens it scrolls sideways inside its own frame, with the header and the first column in view.
 */
export function DataTable<Row>({
  columns,
  rows,
  getRowId,
  caption,
  sort: controlledSort,
  defaultSort = null,
  onSortChange,
  pageSize = 10,
  empty = "No results.",
  loading = false,
  onRowClick,
  pinFirstColumn = false,
  maxHeight,
  locale = "en-US",
  labels: labelOverrides,
  className,
  ...props
}: DataTableProps<Row>) {
  const labels = { ...DEFAULT_LABELS, ...labelOverrides }
  const captionId = React.useId()
  const emptyId = React.useId()
  const scrollerRef = React.useRef<HTMLDivElement>(null)
  const tableRef = React.useRef<HTMLTableElement>(null)
  const [uncontrolledSort, setUncontrolledSort] = React.useState(defaultSort)
  const sort = controlledSort === undefined ? uncontrolledSort : controlledSort
  const sortColumn = columns.find((column) => column.id === sort?.id && column.sortValue)
  const sortKey = sort && sortColumn ? `${sort.id} ${sort.direction}` : ""

  // The page, and what screen readers last heard. A new sort, from a header or from the sort prop,
  // returns to the first page and highlights its column once.
  const [view, setView] = React.useState({ sortKey, page: 0, highlights: 0, message: "" })
  if (view.sortKey !== sortKey) {
    setView({
      sortKey,
      page: 0,
      highlights: view.highlights + 1,
      message:
        sort && sortColumn
          ? labels.sortedBy(sortColumn.header, sort.direction)
          : "",
    })
  }

  const collator = new Intl.Collator(locale, { numeric: true })
  const count = new Intl.NumberFormat(locale)
  const sortValue = sortColumn?.sortValue
  const sign = sort?.direction === "desc" ? -1 : 1
  // Array sort is stable, so rows with equal values keep their given order, in both directions.
  const sorted = sortValue
    ? [...rows].sort((a, b) => compare(sortValue(a), sortValue(b), collator, sign))
    : rows

  const size = Math.max(1, Math.floor(pageSize))
  const pageCount = Math.max(1, Math.ceil(sorted.length / size))
  const page = Math.min(view.page, pageCount - 1)
  // The page is always 0 when size is Infinity, and 0 * Infinity is NaN.
  const offset = page === 0 ? 0 : page * size
  const shown = sorted.slice(offset, offset + size)

  // Whether there is more table than fits, so keyboards need to reach the scroller.
  const [scrollable, setScrollable] = React.useState(false)
  React.useEffect(() => {
    const scroller = scrollerRef.current
    const table = tableRef.current
    if (!scroller || !table) return
    const observer = new ResizeObserver(() =>
      setScrollable(
        scroller.scrollWidth > scroller.clientWidth || scroller.scrollHeight > scroller.clientHeight
      )
    )
    observer.observe(scroller)
    observer.observe(table)
    return () => observer.disconnect()
  }, [])

  // The sorted column's cells light up and fade, so the eye finds what changed. It plays once per
  // sort. A page that Activity hides and shows again runs this effect again, and must not replay it.
  const highlighted = React.useRef(view.highlights)
  React.useLayoutEffect(() => {
    if (highlighted.current === view.highlights) return
    highlighted.current = view.highlights
    const table = tableRef.current
    const header = table?.querySelector<HTMLTableCellElement>("th[aria-sort]")
    if (!table || !header) return
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return
    const style = getComputedStyle(table)
    const tint = `color-mix(in srgb, ${style.getPropertyValue("--primary")} 10%, ${style.getPropertyValue("--card")})`
    const width = header.parentElement?.children.length
    // With no closing keyframe, each cell fades back to its own background. Reading that colour
    // instead would recalculate style once per row, after each animate() call.
    for (const row of table.rows) {
      const cell = row.cells[header.cellIndex]
      if (!cell || row.cells.length !== width) continue
      cell.animate([{ backgroundColor: tint }, { backgroundColor: tint, offset: 0.2 }], {
        duration: 900,
        easing: "ease-out",
      })
    }
  }, [view.highlights])

  function sortBy(column: Column<Row>) {
    const current = sortColumn?.id === column.id ? sort?.direction : undefined
    // Numbers start high to low and text from A to Z, as in a file browser.
    const start =
      rows.length > 0 && typeof column.sortValue?.(rows[0]!) === "number" ? "desc" : "asc"
    const next: DataTableSort = {
      id: column.id,
      direction: current ? (current === "asc" ? "desc" : "asc") : start,
    }
    if (controlledSort === undefined) setUncontrolledSort(next)
    onSortChange?.(next)
    scrollerRef.current?.scrollTo({ top: 0 })
  }

  function goToPage(next: number) {
    if (next < 0 || next >= pageCount || next === page) return
    const from = next * size + 1
    const to = Math.min(next * size + size, sorted.length)
    setView({
      ...view,
      page: next,
      message: labels.rows(count.format(from), count.format(to), count.format(sorted.length)),
    })
    scrollerRef.current?.scrollTo({ top: 0 })
  }

  // Keyboard focus lands clear of the sticky header and the pinned column. Browsers scroll focus
  // into view without minding them, and Chromium not at all for a control inside a sticky cell.
  function keepFocusInView(event: React.FocusEvent<HTMLDivElement>) {
    const scroller = event.currentTarget
    const target = event.target
    const head = tableRef.current?.tHead
    if (target === scroller || !head || !target.matches(":focus-visible")) return
    const frame = scroller.getBoundingClientRect()
    const box = target.getBoundingClientRect()
    const left = frame.left + scroller.clientLeft
    const top = frame.top + scroller.clientTop
    const rtl = getComputedStyle(scroller).direction === "rtl"
    const inPin = pinFirstColumn && target.closest("td, th")?.matches(":first-child")
    const pin = pinFirstColumn && !inPin ? (head.rows[0]?.cells[0]?.offsetWidth ?? 0) : 0
    const start = left + (rtl ? 0 : pin)
    const end = left + scroller.clientWidth - (rtl ? pin : 0)
    const under = head.contains(target) ? top : top + head.offsetHeight
    const bottom = top + scroller.clientHeight
    const x = box.left < start ? box.left - start : box.right > end ? box.right - end : 0
    const y = box.top < under ? box.top - under : box.bottom > bottom ? box.bottom - bottom : 0
    if (x || y) scroller.scrollBy(x, y)
  }

  function openRow(event: React.MouseEvent<HTMLTableRowElement>, row: Row) {
    // Links, buttons and fields in the row handle their own clicks, the row's own button too.
    const control = (event.target as Element).closest(
      "a, button, input, select, textarea, label, summary, [tabindex]"
    )
    if (control && event.currentTarget.contains(control)) return
    // Letting go after selecting text is not a click on the row.
    if (window.getSelection()?.isCollapsed === false) return
    onRowClick?.(row)
  }

  const pinned = (index: number) => pinFirstColumn && index === 0

  const cellClass = (column: Column<Row>, index: number) =>
    cn(
      "border-b px-3 whitespace-nowrap sm:px-4",
      column.align === "end" ? "text-end tabular-nums" : "text-start",
      column.hideBelow && HIDE_BELOW[column.hideBelow],
      pinned(index) &&
        "sticky start-0 after:pointer-events-none after:absolute after:inset-y-0 after:end-0 after:w-px after:bg-border after:opacity-0 group-data-[scrolled]/scroll:after:opacity-100",
      column.className
    )

  const bodyCellClass = (column: Column<Row>, index: number) =>
    cn(cellClass(column, index), "py-3", pinned(index) && "z-[1] bg-(--row-bg)")

  const body = loading
    ? Array.from({ length: Math.min(pageSize, 10) }, (_, row) => (
        <tr key={row} aria-hidden className="[--row-bg:var(--card)]">
          {columns.map((column, index) => (
            <td key={column.id} className={bodyCellClass(column, index)}>
              {/* A bar in a line of text's height, so a placeholder row is as tall as a row of text. */}
              <span className="flex h-5 items-center">
                <span
                  className={cn(
                    "h-3 rounded-full bg-muted-foreground/15",
                    SKELETON_WIDTHS[(row + index * 3) % SKELETON_WIDTHS.length],
                    column.align === "end" && "ms-auto"
                  )}
                />
              </span>
            </td>
          ))}
        </tr>
      ))
    : shown.map((row) => (
        <tr
          key={getRowId(row)}
          onClick={onRowClick ? (event) => openRow(event, row) : undefined}
          className={cn(rowSurface, onRowClick && "cursor-pointer")}
        >
          {columns.map((column, index) => {
            const content = column.cell(row)
            if (index > 0)
              return (
                <td key={column.id} className={bodyCellClass(column, index)}>
                  {content}
                </td>
              )
            // The first cell names the row. When rows open, it holds the row's button: one native
            // control per row that keyboards and screen readers reach, inside a real row header.
            return (
              <th
                key={column.id}
                scope="row"
                className={cn(bodyCellClass(column, index), "font-normal")}
              >
                {onRowClick ? (
                  <button
                    type="button"
                    onClick={() => onRowClick(row)}
                    className={cn(
                      "-mx-2 -my-1 cursor-pointer rounded-md px-2 py-1 text-start",
                      focusRing
                    )}
                  >
                    {content}
                  </button>
                ) : (
                  content
                )}
              </th>
            )
          })}
        </tr>
      ))
  const isEmpty = !loading && shown.length === 0

  return (
    <div
      data-slot="data-table"
      className={cn(
        // One column of minmax(0, 1fr) keeps the table's width out of the frame's minimum width, so
        // a card or grid cell around the frame never widens to fit the table. It scrolls inside.
        "grid grid-cols-[minmax(0,1fr)] overflow-hidden rounded-xl border bg-card text-sm text-card-foreground",
        "has-[>[data-scroller]:focus-visible]:ring-[3px] has-[>[data-scroller]:focus-visible]:ring-ring/50",
        className
      )}
      {...props}
    >
      <div
        ref={scrollerRef}
        data-scroller=""
        // Focusable and named only while it scrolls, so a table that fits adds no tab stop.
        role={scrollable ? "region" : undefined}
        aria-labelledby={scrollable ? captionId : undefined}
        tabIndex={scrollable ? 0 : undefined}
        onScroll={(event) =>
          event.currentTarget.toggleAttribute("data-scrolled", event.currentTarget.scrollLeft !== 0)
        }
        onFocus={keepFocusInView}
        // relative keeps screen-reader-only text in cells, which is absolutely positioned, inside the scroller.
        className="group/scroll relative overflow-auto overscroll-x-contain outline-none"
        style={{ maxHeight }}
      >
        <table
          ref={tableRef}
          aria-busy={loading || undefined}
          aria-describedby={isEmpty ? emptyId : undefined}
          className="w-full border-separate border-spacing-0"
        >
          <caption id={captionId} className="sr-only">
            {loading ? `${caption}, loading` : caption}
          </caption>
          <thead>
            <tr>
              {columns.map((column, index) => {
                const direction = sortColumn?.id === column.id ? sort?.direction : undefined
                return (
                  <th
                    key={column.id}
                    scope="col"
                    aria-sort={
                      direction ? (direction === "asc" ? "ascending" : "descending") : undefined
                    }
                    className={cn(
                      cellClass(column, index),
                      "sticky top-0 h-10 bg-card font-medium text-muted-foreground",
                      pinned(index) ? "z-20" : "z-10"
                    )}
                  >
                    {column.sortValue ? (
                      <button
                        type="button"
                        onClick={() => sortBy(column)}
                        className={cn(
                          "group/sort -mx-2 inline-flex h-8 items-center gap-1.5 rounded-md px-2 font-medium transition-colors hover:bg-muted hover:text-foreground",
                          column.align === "end" && "flex-row-reverse",
                          direction && "text-foreground",
                          focusRing
                        )}
                      >
                        {column.header}
                        <Icon
                          d={PATHS[direction ?? "none"]}
                          className={
                            direction ? undefined : "opacity-50 group-hover/sort:opacity-100"
                          }
                        />
                      </button>
                    ) : (
                      column.header
                    )}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody className="[&>tr:last-child>*]:border-b-0">{body}</tbody>
        </table>
      </div>

      {/* Outside the scroller, so it stays in view however wide the columns are. The table points
          at it with aria-describedby. */}
      {isEmpty ? (
        <div id={emptyId} className="px-3 py-12 text-center text-muted-foreground sm:px-4">
          {empty}
        </div>
      ) : null}

      {pageCount > 1 && !loading ? (
        <div className="flex items-center justify-between gap-3 border-t px-3 py-2.5 sm:px-4">
          <p className="text-muted-foreground tabular-nums">
            <span aria-hidden>{labels.range(count.format(offset + 1), count.format(offset + shown.length), count.format(sorted.length))}</span>
            <span className="sr-only">{labels.rows(count.format(offset + 1), count.format(offset + shown.length), count.format(sorted.length))}</span>
          </p>
          <div className="flex gap-2">
            {(["previous", "next"] as const).map((to) => {
              const disabled = to === "previous" ? page === 0 : page === pageCount - 1
              return (
                <button
                  key={to}
                  type="button"
                  // aria-disabled rather than disabled keeps focus on the button at the first or last page.
                  aria-disabled={disabled || undefined}
                  onClick={() => goToPage(to === "previous" ? page - 1 : page + 1)}
                  className={cn(
                    "inline-flex h-8 min-w-8 items-center justify-center gap-1 rounded-lg border bg-background font-medium shadow-xs transition-colors hover:bg-muted sm:px-2.5",
                    "aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-background",
                    to === "next" && "flex-row-reverse",
                    focusRing
                  )}
                >
                  <Icon d={PATHS[to]} className="rtl:-scale-x-100" />
                  {/* Arrows alone on phones. The words stay for screen readers. */}
                  <span className="max-sm:sr-only">
                    {to === "previous" ? labels.previous : labels.next}
                    <span className="sr-only">{labels.page}</span>
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      ) : null}

      <p role="status" className="sr-only">
        {view.message}
      </p>
    </div>
  )
}
