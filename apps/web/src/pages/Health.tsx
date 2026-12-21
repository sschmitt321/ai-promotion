import * as React from "react"

import { Button, Card, EmptyState, Select, StatusBadge, type BadgeTone } from "@/components/gaps/primitives"
import { LoadError, PageHeader } from "@/components/page"
import { AsyncButton } from "@/components/localized"
import { Sparkline } from "@/components/ui/sparkline"
import { toast } from "@/components/ui/toast-stack"
import { api, type CheckStatus, type CitationRuns, type Health, type MonitorResult, type Project, type SearchStats, type Task } from "@/lib/api"
import { formatDate, formatTime, useLoad } from "@/lib/hooks"
import { attempt } from "@/lib/run"
import { useI18n } from "@/i18n"

const TONE: Record<CheckStatus, BadgeTone> = { pass: "success", warn: "warning", fail: "danger" }

/** §7.1: checks, fix tasks, AI answers, watched pages and search numbers. */
export function HealthPage({ project }: { project: Project }) {
  const { t, tx } = useI18n()
  const base = `/projects/${project.id}`
  const health = useLoad(() => api<Health>(`${base}/health`), [base])
  const search = useLoad(() => api<MonitorResult<SearchStats>[]>(`${base}/search`), [base])

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t("health.title")}
        subtitle={t("health.subtitle")}
        actions={
          project.domain ? (
            <AsyncButton
              pendingLabel={t("health.running")}
              onClick={async () => {
                if (await attempt(() => api(`${base}/health/check`, { method: "POST" }))) health.reload()
              }}
            >
              {t("health.runNow")}
            </AsyncButton>
          ) : null
        }
      />
      {health.error ? <LoadError error={health.error} onRetry={health.reload} /> : null}
      {!project.domain ? <EmptyState title={t("health.noDomain")} action={<Button onClick={() => (location.hash = `#/p/${project.id}/settings`)}>{t("nav.settings")}</Button>} /> : null}
      {health.data ? (
        <>
          <Card className="p-0">
            <h2 className="px-5 pt-4 text-sm font-semibold">{t("health.checks")}</h2>
            <ul className="divide-y">
              {health.data.checks.map((c) => (
                <li key={c.key} className="flex flex-wrap items-start gap-3 px-5 py-3">
                  <div className="min-w-52 flex-1">
                    <div className="text-sm font-medium">{tx(`check.${c.key}`, c.label)}</div>
                    <div className="text-xs break-words text-muted-foreground">{c.latest?.summary ?? t("health.notChecked")}</div>
                  </div>
                  {c.latest ? <span className="text-xs text-muted-foreground">{t("health.lastChecked", { time: formatTime(c.latest.createdAt) })}</span> : null}
                  {c.latest?.status ? <StatusBadge tone={TONE[c.latest.status]}>{t(`health.${c.latest.status}`)}</StatusBadge> : <StatusBadge tone="neutral">—</StatusBadge>}
                </li>
              ))}
            </ul>
          </Card>
          <FoundationCard projectId={project.id} tasks={health.data.foundation} onChanged={health.reload} />
        </>
      ) : null}
      <CitationsCard projectId={project.id} />
      <div className="grid gap-4 md:grid-cols-2">
        <Card className="flex flex-col gap-3 p-5">
          <div>
            <h2 className="text-sm font-semibold">{t("health.pages")}</h2>
            <p className="text-xs text-muted-foreground">{t("health.pagesDesc")}</p>
          </div>
          {health.data && health.data.pages.length === 0 ? <p className="text-sm text-muted-foreground">{t("health.noPages")}</p> : null}
          <ul className="flex flex-col gap-2">
            {health.data?.pages.map((p) => (
              <li key={p.id} className="flex items-start gap-2 text-sm">
                <a href={p.subject} target="_blank" rel="noreferrer" className="min-w-0 flex-1 break-words underline-offset-2 hover:underline">
                  {p.summary}
                </a>
                {p.status ? <StatusBadge tone={TONE[p.status]}>{t(`health.${p.status}`)}</StatusBadge> : null}
              </li>
            ))}
          </ul>
        </Card>
        <SearchCard rows={search.data} />
      </div>
    </div>
  )
}

function FoundationCard({ projectId, tasks, onChanged }: { projectId: string; tasks: Task[]; onChanged: () => void }) {
  const { t } = useI18n()
  const open = tasks.filter((x) => x.status !== "done")
  const done = tasks.filter((x) => x.status === "done").slice(0, 5)
  const patch = async (id: string, body: Partial<Pick<Task, "owner" | "status">>) => {
    if (await attempt(() => api(`/projects/${projectId}/tasks/${id}`, { method: "PATCH", body: body }))) onChanged()
  }
  return (
    <Card className="flex flex-col gap-3 p-5">
      <div>
        <h2 className="text-sm font-semibold">{t("health.foundation")}</h2>
        <p className="text-xs text-muted-foreground">{t("health.foundationDesc")}</p>
      </div>
      {open.length === 0 ? <p className="text-sm text-muted-foreground">{t("health.noFoundation")}</p> : null}
      <ul className="flex flex-col divide-y">
        {[...open, ...done].map((task) => (
          <li key={task.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
            <span className={task.status === "done" ? "min-w-0 flex-1 text-muted-foreground line-through" : "min-w-0 flex-1"}>{task.title}</span>
            {task.status !== "done" ? (
              <>
                <input
                  aria-label={t("health.owner")}
                  placeholder={t("health.owner")}
                  defaultValue={task.owner ?? ""}
                  onBlur={(e) => e.target.value !== (task.owner ?? "") && patch(task.id, { owner: e.target.value })}
                  className="h-8 w-40 rounded-lg border border-input bg-background px-2 text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                />
                <Select
                  aria-label={t("health.foundation")}
                  value={task.status}
                  onChange={(e) => patch(task.id, { status: e.target.value as Task["status"] })}
                  className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                >
                  <option value="open">{t("health.open")}</option>
                  <option value="in_progress">{t("health.inProgress")}</option>
                  <option value="done">{t("health.done")}</option>
                </Select>
              </>
            ) : (
              <StatusBadge tone="success">{t("health.done")}</StatusBadge>
            )}
          </li>
        ))}
      </ul>
    </Card>
  )
}

function SearchCard({ rows }: { rows: MonitorResult<SearchStats>[] | undefined }) {
  const { t, locale } = useI18n()
  const weeks = [...(rows ?? [])].reverse()
  const latest = weeks.at(-1)?.result
  const fmt = (n: number) => n.toLocaleString(locale)
  const metric = (label: string, pick: (s: SearchStats) => number) => (
    <div className="flex items-end justify-between gap-3">
      <div>
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className="text-lg font-semibold tabular-nums">{latest ? fmt(pick(latest)) : "—"}</div>
      </div>
      {weeks.length > 1 ? <Sparkline values={weeks.map((w) => pick(w.result))} className="h-8 w-28" label={label} /> : null}
    </div>
  )
  return (
    <Card className="flex flex-col gap-3 p-5">
      <div>
        <h2 className="text-sm font-semibold">{t("health.search")}</h2>
        <p className="text-xs text-muted-foreground">{t("health.searchDesc")}</p>
      </div>
      {rows && rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("health.noSearch")}</p>
      ) : (
        <>
          {metric(t("health.pagesInSearch"), (s) => s.pagesWithImpressions)}
          {metric(t("health.nonBrand"), (s) => s.nonBrandImpressions)}
          {metric(t("health.nonBrandClicks"), (s) => s.nonBrandClicks)}
          {latest ? <p className="text-xs text-muted-foreground">{`${latest.start} – ${latest.end}`}</p> : null}
        </>
      )}
    </Card>
  )
}

function CitationsCard({ projectId }: { projectId: string }) {
  const { t } = useI18n()
  const base = `/projects/${projectId}`
  const { data, error, reload } = useLoad(() => api<CitationRuns>(`${base}/citations`), [base])
  const run = data?.runs[0]
  const tested = run?.results.filter((r) => !r.result.error) ?? []
  const rate = tested.length ? Math.round((tested.filter((r) => r.result.mentioned).length / tested.length) * 100) : null
  const [open, setOpen] = React.useState<string | null>(null)
  return (
    <Card className="flex flex-col gap-3 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <h2 className="text-sm font-semibold">{t("citations.title")}</h2>
          <p className="text-xs text-muted-foreground">{t("citations.desc", { provider: data?.provider.label ?? "DeepSeek" })}</p>
        </div>
        <AsyncButton
          pendingLabel={t("citations.running")}
          onClick={async () => {
            const r = await attempt(() => api<{ asked: number; mentioned: number }>(`${base}/citations/run`, { method: "POST" }))
            if (!r) return
            toast(r.asked ? t("citations.done", { asked: r.asked, mentioned: r.mentioned }) : t("citations.noQuestions"), { type: r.asked ? "success" : "default" })
            reload()
          }}
        >
          {t("citations.run")}
        </AsyncButton>
      </div>
      {error ? <LoadError error={error} onRetry={reload} /> : null}
      {data && !run ? <p className="text-sm text-muted-foreground">{t("citations.empty")}</p> : null}
      {run ? (
        <>
          <p className="text-sm">
            {rate !== null ? t("citations.rate", { rate }) : null} <span className="text-xs text-muted-foreground">· {formatDate(run.at)}</span>
          </p>
          <ul className="flex flex-col divide-y">
            {run.results.map((r) => {
              const res = r.result
              const tone: BadgeTone = res.error ? "neutral" : !res.mentioned ? "warning" : res.errors?.length ? "danger" : "success"
              const label = res.error ? t("citations.error") : !res.mentioned ? t("citations.notMentioned") : res.errors?.length ? t("citations.wrong") : t("citations.mentioned")
              const expanded = open === r.id
              return (
                <li key={r.id} className="flex flex-col gap-2 py-2">
                  <button type="button" onClick={() => setOpen(expanded ? null : r.id)} className="flex items-start gap-2 text-left text-sm" aria-expanded={expanded}>
                    <span className="min-w-0 flex-1">{r.subject}</span>
                    {res.ourSiteCited ? <StatusBadge tone="info">{t("citations.oursCited")}</StatusBadge> : null}
                    <StatusBadge tone={tone}>{label}</StatusBadge>
                  </button>
                  {expanded ? (
                    <div className="flex flex-col gap-2 rounded-lg bg-muted/50 p-3 text-xs">
                      {res.error ? <p>{r.summary}</p> : null}
                      {res.answer ? (
                        <div>
                          <div className="font-medium">{t("citations.answer")}</div>
                          <p className="whitespace-pre-wrap text-muted-foreground">{res.answer}</p>
                        </div>
                      ) : null}
                      {res.errors?.length ? (
                        <div>
                          <div className="font-medium text-destructive">{t("citations.errors")}</div>
                          <ul className="list-disc pl-4">
                            {res.errors.map((e, i) => (
                              <li key={i}>
                                “{e.claim}” → {e.correction} {e.fact ? <span className="text-muted-foreground">({e.fact})</span> : null}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                      {res.sources?.length ? (
                        <div>
                          <div className="font-medium">{t("citations.sources")}</div>
                          <ul className="flex flex-col gap-0.5">
                            {res.sources.map((s, i) => (
                              <li key={i} className="break-all">
                                {s.url ? (
                                  <a href={s.url} target="_blank" rel="noreferrer" className={s.ours ? "font-medium underline-offset-2 hover:underline" : "underline-offset-2 hover:underline"}>
                                    {s.title}
                                  </a>
                                ) : (
                                  s.title
                                )}
                                {s.cited ? <span className="text-muted-foreground"> · {t("citations.cited")}</span> : null}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </>
      ) : null}
    </Card>
  )
}
