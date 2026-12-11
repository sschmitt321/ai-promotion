import * as React from "react"

/** Loads data and exposes a reload; enough for M0 without a data library. */
export function useLoad<T>(load: () => Promise<T>, deps: React.DependencyList) {
  const [state, setState] = React.useState<{ data?: T; error?: Error; loading: boolean }>({ loading: true })
  const run = React.useCallback(() => {
    setState((s) => ({ ...s, loading: true }))
    load().then(
      (data) => setState({ data, loading: false }),
      (error: Error) => setState({ error, loading: false }),
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  React.useEffect(run, [run])
  return { ...state, reload: run }
}

/** Hash routing: #/ and #/p/<projectId>/<page>. */
export function useHashRoute() {
  const [hash, setHash] = React.useState(() => (location.hash.startsWith("#/") ? location.hash : "#/"))
  React.useEffect(() => {
    // Only "#/..." hashes are routes; others (such as the shell's #main-content skip link) are anchors.
    const on = () => {
      const h = location.hash || "#/"
      if (h.startsWith("#/")) setHash(h)
    }
    window.addEventListener("hashchange", on)
    return () => window.removeEventListener("hashchange", on)
  }, [])
  const m = hash.match(/^#\/p\/([^/]+)\/?([\w-]*)/)
  return { hash, projectId: m?.[1] ?? null, page: m?.[2] || "todo", navigate: (h: string) => (location.hash = h) }
}

export function formatTime(ms: number | null | undefined, locale: string) {
  if (!ms) return "—"
  return new Date(ms).toLocaleString(locale === "zh" ? "zh-CN" : "en-US", { dateStyle: "medium", timeStyle: "short" })
}

export function formatDate(ms: number | null | undefined, locale: string) {
  if (!ms) return "—"
  return new Date(ms).toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", { dateStyle: "medium" })
}
