import * as React from "react"

import { Button, Card, Dialog, EmptyState, StatusBadge, TextArea, TextField } from "@/components/gaps/primitives"
import { LoadError, PageHeader } from "@/components/page"
import { DraftStatusBadge } from "@/components/status"
import { AsyncButton } from "@/components/ui/async-button"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { api, type Channel, type Draft, type DraftDetail, type DraftSentence, type Fact } from "@/lib/api"
import { formatTime, useLoad } from "@/lib/hooks"
import { attempt, fromLocalInput, toLocalInput } from "@/lib/run"
import { cn } from "@/lib/utils"
import { useI18n, type MessageKey } from "@/i18n"

const QUEUE = "in_review,deferred"
/** Advice for the approver; these do not block approval (mirrors the server's WARNING_KINDS). */
const WARNING_KINDS = ["fact_mismatch"]
const blocking = (issues: { kind: string }[] | undefined) => (issues ?? []).filter((i) => !WARNING_KINDS.includes(i.kind))
const ALL = "in_review,deferred,returned,scheduled,awaiting_manual,published"

/**
 * A-1, D-3, D-4: the review queue. One draft at a time, sentence by sentence, with its
 * citations and checks. Keyboard: j/k move through the queue, e edits, a approves, r returns.
 */
export function ReviewPage({ projectId, draftId, onSelect }: { projectId: string; draftId: string | null; onSelect: (id: string | null) => void }) {
  const { t } = useI18n()
  const [scope, setScope] = React.useState<"queue" | "all">("queue")
  const list = useLoad(() => api<Draft[]>(`/projects/${projectId}/drafts?status=${scope === "queue" ? QUEUE : ALL}`), [projectId, scope])
  const channels = useLoad(() => api<Channel[]>(`/projects/${projectId}/channels`), [projectId])
  const rows = React.useMemo(() => [...(list.data ?? [])].sort((a, b) => b.updatedAt - a.updatedAt), [list.data])
  const selected = draftId ?? rows[0]?.id ?? null
  const label = (id: string) => channels.data?.find((c) => c.id === id)?.label ?? id

  const move = React.useCallback(
    (step: number) => {
      if (!rows.length) return
      const i = rows.findIndex((r) => r.id === selected)
      const next = rows[Math.min(rows.length - 1, Math.max(0, (i < 0 ? 0 : i) + step))]
      if (next) onSelect(next.id)
    },
    [rows, selected, onSelect],
  )

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("review.title")} subtitle={t("review.subtitle")} />
      {list.error ? <LoadError error={list.error} onRetry={list.reload} /> : null}
      <div className="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <div className="flex flex-col gap-3">
          <SegmentedControl
            aria-label={t("review.title")}
            size="sm"
            value={scope}
            onValueChange={(v) => setScope(v as "queue" | "all")}
            options={[
              { value: "queue", label: t("review.queue") },
              { value: "all", label: t("review.all") },
            ]}
          />
          {list.data && rows.length === 0 ? <EmptyState title={t("review.empty")} description={t("review.emptyDesc")} /> : null}
          <ul className="flex flex-col gap-1.5" aria-label={t("review.queue")}>
            {rows.map((d) => {
              const issues = blocking(d.checks?.issues).length
              return (
                <li key={d.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(d.id)}
                    aria-current={d.id === selected ? "true" : undefined}
                    className={cn(
                      "flex w-full flex-col gap-1 rounded-xl border px-3 py-2.5 text-left text-sm transition-colors outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50",
                      d.id === selected ? "border-primary/50 bg-muted" : "bg-card",
                    )}
                  >
                    <span className="line-clamp-2 font-medium">{d.title || d.sentences[0]?.text || "—"}</span>
                    <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      {label(d.channel)} · v{d.version}
                      <DraftStatusBadge status={d.status} />
                      {issues ? <StatusBadge tone="danger">{issues}</StatusBadge> : null}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
          <p className="text-xs text-muted-foreground">{t("review.shortcuts")}</p>
        </div>
        {selected ? (
          <DraftPanel
            key={selected}
            projectId={projectId}
            draftId={selected}
            channelLabel={label}
            onMove={move}
            onChanged={list.reload}
          />
        ) : (
          <Card className="text-sm text-muted-foreground">{t("review.pick")}</Card>
        )}
      </div>
    </div>
  )
}

function isTyping(e: KeyboardEvent) {
  const el = e.target as HTMLElement | null
  return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || !!el.closest("dialog[open]"))
}

function DraftPanel({
  projectId,
  draftId,
  channelLabel,
  onMove,
  onChanged,
}: {
  projectId: string
  draftId: string
  channelLabel: (id: string) => string
  onMove: (step: number) => void
  onChanged: () => void
}) {
  const { t } = useI18n()
  const base = `/projects/${projectId}/drafts/${draftId}`
  const { data: d, error, reload, loading } = useLoad(() => api<DraftDetail>(base), [base])
  const verified = useLoad(() => api<Fact[]>(`/projects/${projectId}/facts?status=verified`), [projectId])
  const [editing, setEditing] = React.useState(false)
  const [returning, setReturning] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [schedule, setSchedule] = React.useState("")
  React.useEffect(() => setSchedule(toLocalInput(d?.scheduledAt)), [d?.scheduledAt])

  const reviewable = !!d && ["in_review", "deferred", "returned"].includes(d.status)
  const issues = d?.checks?.issues ?? []
  const canApprove = reviewable && !!d?.checks && blocking(issues).length === 0

  const refresh = () => {
    reload()
    onChanged()
  }
  async function approve() {
    if (!canApprove || busy) return
    setBusy(true)
    const r = await attempt(() => api(`${base}/approve`, { method: "POST", body: { scheduledAt: fromLocalInput(schedule) } }), t("review.approved"))
    setBusy(false)
    if (r) refresh()
  }

  React.useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e)) return
      if (e.key === "j") onMove(1)
      else if (e.key === "k") onMove(-1)
      else if (e.key === "e" && reviewable) setEditing(true)
      else if (e.key === "r" && reviewable) setReturning(true)
      else if (e.key === "a") approve()
      else return
      e.preventDefault()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  })

  if (error) return <LoadError error={error} onRetry={reload} />
  if (!d) return <Card className="text-sm text-muted-foreground">{loading ? t("common.loading") : null}</Card>

  const factById = new Map(d.facts.map((f) => [f.id, f]))
  const issueAt = (i: number) => issues.filter((x) => x.sentence === i)

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Card className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {channelLabel(d.channel)} · {t(`type.${d.type}` as MessageKey)} · {t("review.version", { n: d.version })}
              <DraftStatusBadge status={d.status} />
            </p>
            {d.title ? <h2 className="text-lg font-semibold">{d.title}</h2> : null}
            {d.meta?.subreddit ? (
              <p className="text-xs text-muted-foreground">
                {t("review.subreddit")}: {d.meta.subreddit}
              </p>
            ) : null}
          </div>
          {reviewable && !editing ? (
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                {t("write.planned")}
                <input
                  type="datetime-local"
                  value={schedule}
                  onChange={(e) => setSchedule(e.target.value)}
                  className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                />
              </label>
              <Button size="sm" onClick={() => setEditing(true)}>
                {t("review.edit")}
              </Button>
              <Button size="sm" onClick={() => setReturning(true)}>
                {t("review.return")}
              </Button>
              <Button size="sm" variant="primary" disabled={!canApprove || busy} onClick={approve}>
                {t("review.approve")}
              </Button>
            </div>
          ) : null}
        </div>

        {d.returnReason && reviewable ? (
          <p className="rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">{t("review.lastReturn", { reason: d.returnReason })}</p>
        ) : null}

        <section aria-label={t("review.checks")} className="flex flex-col gap-1.5">
          <h3 className="text-sm font-medium">{t("review.checks")}</h3>
          {!d.checks ? (
            <StatusBadge tone="warning" className="self-start">{t("review.notChecked")}</StatusBadge>
          ) : issues.length === 0 ? (
            <StatusBadge tone="success" className="self-start">{t("review.checksOk")}</StatusBadge>
          ) : (
            <ul className="flex flex-col gap-1 text-sm">
              {issues.map((x, i) => (
                <li key={i} className="flex flex-wrap items-center gap-2">
                  <StatusBadge tone={WARNING_KINDS.includes(x.kind) ? "warning" : "danger"}>{t(`review.issue.${x.kind}`)}</StatusBadge>
                  {x.sentence !== undefined ? <span className="font-mono text-xs text-muted-foreground">#{x.sentence + 1}</span> : null}
                  <span>{x.message}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </Card>

      {editing ? (
        <SentenceEditor
          draft={d}
          verified={verified.data ?? []}
          onCancel={() => setEditing(false)}
          onSave={async (patch) => {
            const r = await attempt(() => api<Draft>(base, { method: "PATCH", body: patch }))
            if (r) {
              setEditing(false)
              refresh()
              await attempt(async () => r, t("review.saved", { n: r.version }))
            }
          }}
        />
      ) : (
        <Card className="flex flex-col gap-1">
          <h3 className="mb-2 text-sm font-medium">{t("review.sentences")}</h3>
          <ol className="flex flex-col">
            {d.sentences.map((s, i) => {
              const own = issueAt(i)
              return (
                <li
                  key={i}
                  className={cn(
                    "flex gap-3 rounded-lg px-2 py-1.5 text-sm leading-relaxed",
                    s.para && i > 0 && "mt-3",
                    blocking(own).length > 0 ? "bg-destructive/10" : own.length > 0 && "bg-chart-3/15",
                  )}
                >
                  <span className="w-6 shrink-0 pt-0.5 text-right font-mono text-xs text-muted-foreground">{i + 1}</span>
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span>{s.text}</span>
                    {s.factIds.length || s.needsFact || own.length ? (
                      <span className="flex flex-wrap gap-1.5">
                        {s.factIds.map((id) => {
                          const f = factById.get(id)
                          return (
                            <span
                              key={id}
                              title={f?.statement}
                              className={cn(
                                "rounded-md px-1.5 py-0.5 font-mono text-[11px]",
                                f?.status === "verified" ? "bg-chart-2/15 text-chart-2" : "bg-destructive/15 text-destructive",
                              )}
                            >
                              {f ? `F-${f.seq}` : "?"}
                            </span>
                          )
                        })}
                        {s.needsFact && s.factIds.length === 0 ? <StatusBadge tone="danger">{t("review.needsFact")}</StatusBadge> : null}
                      </span>
                    ) : null}
                  </span>
                </li>
              )
            })}
          </ol>
        </Card>
      )}

      {d.facts.length ? (
        <Card className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{t("review.factsCited")}</h3>
          <ul className="flex flex-col gap-1.5 text-sm">
            {[...d.facts]
              .sort((a, b) => a.seq - b.seq)
              .map((f) => (
                <li key={f.id} className="flex gap-3">
                  <span className="font-mono text-xs text-muted-foreground">F-{f.seq}</span>
                  <span className={cn(f.status !== "verified" && "text-destructive line-through")}>{f.statement}</span>
                  {f.sourceUrl ? (
                    <a href={f.sourceUrl} target="_blank" rel="noreferrer" className="shrink-0 text-xs text-primary underline-offset-2 hover:underline">
                      {new URL(f.sourceUrl).hostname}
                    </a>
                  ) : null}
                </li>
              ))}
          </ul>
        </Card>
      ) : null}

      {d.versions.length > 1 ? (
        <Card className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{t("review.history")}</h3>
          <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
            {d.versions.map((v) => (
              <li key={v.version}>
                v{v.version} · {v.author} · {formatTime(v.createdAt)}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <ReturnDialog
        open={returning}
        onClose={() => setReturning(false)}
        onSubmit={async (reason) => {
          const r = await attempt(() => api<Draft>(`${base}/return`, { method: "POST", body: { reason } }))
          if (r) {
            setReturning(false)
            refresh()
            await attempt(async () => r, t("review.returned", { n: r.version }))
          } else throw new Error("failed")
        }}
      />
    </div>
  )
}

/**
 * Temporary sentence editor (gap list: SentenceEditor). Each sentence keeps its own
 * citations, so editing never silently detaches a claim from its fact.
 */
function SentenceEditor({
  draft,
  verified,
  onCancel,
  onSave,
}: {
  draft: DraftDetail
  verified: Fact[]
  onCancel: () => void
  onSave: (patch: { title?: string | null; sentences: DraftSentence[]; meta?: Record<string, string> | null }) => Promise<void>
}) {
  const { t } = useI18n()
  const seqOf = new Map([...verified, ...draft.facts].map((f) => [f.id, f.seq]))
  const idOf = new Map(verified.map((f) => [f.seq, f.id]))
  const [title, setTitle] = React.useState(draft.title ?? "")
  const [subreddit, setSubreddit] = React.useState(draft.meta?.subreddit ?? "")
  const [rows, setRows] = React.useState(() =>
    draft.sentences.map((s) => ({ ...s, refs: s.factIds.map((id) => (seqOf.has(id) ? `F-${seqOf.get(id)}` : id)).join(", ") })),
  )
  const update = (i: number, patch: Partial<(typeof rows)[number]>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)))

  function toSentences(): DraftSentence[] {
    return rows
      .filter((r) => r.text.trim())
      .map((r) => {
        const factIds = r.refs
          .split(/[\s,]+/)
          .filter(Boolean)
          .map((ref) => {
            const m = ref.match(/^F-?(\d+)$/i)
            return m ? idOf.get(Number(m[1])) : ref
          })
          .filter((x): x is string => !!x)
        return { text: r.text.trim(), factIds: [...new Set(factIds)], needsFact: r.needsFact, para: r.para }
      })
  }

  return (
    <Card className="flex flex-col gap-4">
      {draft.title !== null || draft.channel !== "x" ? (
        <TextField label={t("topics.titleField")} value={title} onChange={(e) => setTitle(e.target.value)} />
      ) : null}
      {draft.channel === "reddit" ? (
        <TextField label={t("review.subreddit")} placeholder="r/..." value={subreddit} onChange={(e) => setSubreddit(e.target.value)} />
      ) : null}
      <ol className="flex flex-col gap-3">
        {rows.map((r, i) => (
          <li key={i} className="flex flex-col gap-1.5 rounded-xl border p-3">
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="font-mono">#{i + 1}</span>
              <span className="flex items-center gap-3">
                <label className="flex items-center gap-1">
                  <input type="checkbox" checked={!!r.para} onChange={(e) => update(i, { para: e.target.checked })} />
                  {t("review.newPara")}
                </label>
                <label className="flex items-center gap-1">
                  <input type="checkbox" checked={r.needsFact} onChange={(e) => update(i, { needsFact: e.target.checked })} />
                  {t("review.needsFact")}
                </label>
                <Button size="sm" variant="ghost" onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>
                  {t("review.remove")}
                </Button>
              </span>
            </div>
            <textarea
              aria-label={`#${i + 1}`}
              value={r.text}
              onChange={(e) => update(i, { text: e.target.value })}
              className="min-h-14 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm leading-relaxed outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            />
            <input
              aria-label={t("review.chooseFacts")}
              placeholder={t("review.chooseFacts")}
              value={r.refs}
              onChange={(e) => update(i, { refs: e.target.value })}
              list="verified-facts"
              className="h-8 w-full rounded-lg border border-input bg-background px-2 font-mono text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            />
          </li>
        ))}
      </ol>
      <datalist id="verified-facts">
        {verified.map((f) => (
          <option key={f.id} value={`F-${f.seq}`}>
            {f.statement}
          </option>
        ))}
      </datalist>
      <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground">{t("review.factsCited")} ({verified.length})</summary>
        <ul className="mt-2 flex max-h-48 flex-col gap-1 overflow-auto">
          {verified.map((f) => (
            <li key={f.id} className="flex gap-2">
              <span className="font-mono text-xs text-muted-foreground">F-{f.seq}</span>
              <span>{f.statement}</span>
            </li>
          ))}
        </ul>
      </details>
      <div className="flex flex-wrap justify-between gap-2">
        <Button size="sm" onClick={() => setRows((x) => [...x, { text: "", factIds: [], needsFact: false, refs: "" }])}>
          {t("review.addSentence")}
        </Button>
        <div className="flex gap-2">
          <Button onClick={onCancel}>{t("common.cancel")}</Button>
          <AsyncButton
            onClick={() =>
              onSave({
                title: draft.title === null && !title.trim() ? undefined : title.trim() || null,
                sentences: toSentences(),
                ...(draft.channel === "reddit" ? { meta: { ...(draft.meta ?? {}), subreddit: subreddit.trim() } } : {}),
              })
            }
          >
            {t("review.save")}
          </AsyncButton>
        </div>
      </div>
    </Card>
  )
}

function ReturnDialog({ open, onClose, onSubmit }: { open: boolean; onClose: () => void; onSubmit: (reason: string) => Promise<void> }) {
  const { t } = useI18n()
  const [reason, setReason] = React.useState("")
  React.useEffect(() => {
    if (open) setReason("")
  }, [open])
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("review.returnTitle")}
      description={t("review.returnDesc")}
      footer={
        <>
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <AsyncButton disabled={!reason.trim()} onClick={() => onSubmit(reason.trim())} pendingLabel={t("write.running")}>
            {t("review.return")}
          </AsyncButton>
        </>
      }
    >
      <TextArea label={t("review.reason")} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
    </Dialog>
  )
}
