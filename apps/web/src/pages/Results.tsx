import * as React from "react"

import { Button, Card, Dialog, EmptyState, StatusBadge } from "@/components/gaps/primitives"
import { LoadError, PageHeader } from "@/components/page"
import { StatCards, type StatCard } from "@/components/stat-cards"
import { AsyncButton } from "@/components/ui/async-button"
import { DataTable, type Column } from "@/components/ui/data-table"
import { toast } from "@/components/ui/toast-stack"
import { api, type Breakdown, type ContentRow, type MetricCard, type MonitorResult, type Results, type Trace, type WeeklyReport } from "@/lib/api"
import { formatDate, formatTime, useLoad } from "@/lib/hooks"
import { attempt } from "@/lib/run"
import { useI18n } from "@/i18n"

const num = (n: number | null | undefined, locale: string) => (n === null || n === undefined ? "—" : n.toLocaleString(locale))

function toStat(c: MetricCard, vsLabel: string): StatCard | null {
  if (c.value === null) return null
  const scale = c.unit === "percent" ? 100 : 1
  return {
    id: c.key,
    label: c.label,
    value: c.value / scale,
    format: c.unit === "usd" ? "currency" : c.unit === "percent" ? "percent" : "number",
    ...(c.previous ? { change: (c.value - c.previous) / c.previous, changeLabel: vsLabel } : {}),
  }
}

/** §7.2: metric cards, published content with trace, totals, weekly reports. */
export function ResultsPage({ projectId }: { projectId: string }) {
  const { t, locale } = useI18n()
  const base = `/projects/${projectId}`
  const { data, error, reload, loading } = useLoad(() => api<Results>(`${base}/results`), [base])
  const [trace, setTrace] = React.useState<string | null>(null)

  const stats = (data?.cards ?? []).map((c) => toStat(c, t("results.vsPrevious"))).filter((x): x is StatCard => !!x)
  const missing = (data?.cards ?? []).filter((c) => c.value === null)

  const columns: Column<ContentRow>[] = [
    { id: "sent", header: "Sent", cell: (r) => <span className="whitespace-nowrap">{formatDate(r.sentAt)}</span>, sortValue: (r) => r.sentAt ?? 0 },
    { id: "channel", header: "Channel", cell: (r) => <span className="text-xs uppercase">{r.channel}</span>, sortValue: (r) => r.channel },
    {
      id: "title",
      header: "Content",
      className: "w-full min-w-64 whitespace-normal",
      cell: (r) => (
        <span className="flex max-w-xl flex-col gap-0.5 whitespace-normal">
          {r.url && !r.url.startsWith("dry-run") ? (
            <a href={r.url} target="_blank" rel="noreferrer" className="line-clamp-2 underline-offset-2 hover:underline">
              {r.topicTitle ?? r.title}
            </a>
          ) : (
            <span className="line-clamp-2">{r.topicTitle ?? r.title}</span>
          )}
          <span className="text-xs text-muted-foreground">
            {r.draftType.replace("_", " ")} · {r.sourceCategory ? t(`topics.source.${r.sourceCategory}` as never) : "—"}
          </span>
        </span>
      ),
    },
    { id: "impressions", header: t("results.impressions"), align: "end", cell: (r) => num(r.impressions, locale), sortValue: (r) => r.impressions ?? -1 },
    { id: "clicks", header: t("results.clicks"), align: "end", hideBelow: "md", cell: (r) => num(r.clicks, locale), sortValue: (r) => r.clicks ?? -1 },
    { id: "engagements", header: t("results.engagements"), align: "end", cell: (r) => num(r.engagements, locale), sortValue: (r) => r.engagements ?? -1 },
    {
      id: "trace",
      header: "",
      align: "end",
      cell: (r) => (
        <Button size="sm" variant="ghost" onClick={() => setTrace(r.publicationId)}>
          {t("results.trace")}
        </Button>
      ),
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("results.title")} subtitle={t("results.subtitle")} />
      {error ? <LoadError error={error} onRetry={reload} /> : null}
      {stats.length ? <StatCards stats={stats} locale={locale} /> : null}
      {missing.length ? (
        <p className="-mt-3 text-xs text-muted-foreground">
          {missing.map((c) => c.label).join(", ")}: {t("results.notConnected")}
        </p>
      ) : null}
      <p className="rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground">{t("results.attribution")}</p>

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold">{t("results.content")}</h2>
        {data && data.rows.length === 0 ? (
          <EmptyState title={t("results.empty")} />
        ) : (
          <DataTable
            caption={t("results.content")}
            columns={columns}
            rows={data?.rows ?? []}
            getRowId={(r) => r.publicationId}
            loading={loading && !data}
            defaultSort={{ id: "sent", direction: "desc" }}
            pageSize={25}
            locale={locale}
            empty={t("results.empty")}
          />
        )}
      </section>

      {data && data.rows.length ? (
        <div className="grid gap-4 lg:grid-cols-3">
          <BreakdownCard title={t("results.bySource")} rows={data.bySource} label={(k) => (k === "manual" ? "Manual" : t(`topics.source.${k}` as never))} />
          <BreakdownCard title={t("results.byType")} rows={data.byType} label={(k) => { const x = k.replace("_", " "); return x.charAt(0).toUpperCase() + x.slice(1) }} />
          <BreakdownCard title={t("results.byChannel")} rows={data.byChannel} label={(k) => k.toUpperCase()} />
        </div>
      ) : null}

      <ReportsSection projectId={projectId} />
      <TraceDialog projectId={projectId} publicationId={trace} onClose={() => setTrace(null)} />
    </div>
  )
}

function BreakdownCard({ title, rows, label }: { title: string; rows: Breakdown[]; label: (key: string) => string }) {
  const { t, locale } = useI18n()
  return (
    <Card className="p-5">
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-muted-foreground">
            <th className="py-1 font-normal" />
            <th className="py-1 text-right font-normal">{t("results.posts")}</th>
            <th className="py-1 text-right font-normal">{t("results.impressions")}</th>
            <th className="py-1 text-right font-normal">{t("results.engagements")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-t">
              <td className="py-1.5">{label(r.key)}</td>
              <td className="py-1.5 text-right tabular-nums">
                {r.posts}
                {r.measured < r.posts ? <span className="block text-[11px] text-muted-foreground">{t("results.measured", { n: r.measured })}</span> : null}
              </td>
              <td className="py-1.5 text-right tabular-nums">{r.impressions.toLocaleString(locale)}</td>
              <td className="py-1.5 text-right tabular-nums">{r.engagements.toLocaleString(locale)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  )
}

function TraceDialog({ projectId, publicationId, onClose }: { projectId: string; publicationId: string | null; onClose: () => void }) {
  const { t, locale } = useI18n()
  const { data, error } = useLoad(() => (publicationId ? api<Trace>(`/projects/${projectId}/results/${publicationId}`) : Promise.resolve(null)), [projectId, publicationId])
  return (
    <Dialog open={!!publicationId} onClose={onClose} title={t("results.traceTitle")}>
      {error ? <p className="text-sm text-destructive">{error.message}</p> : null}
      {data ? (
        <div className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto text-sm">
          <section>
            <h3 className="mb-1 text-xs font-semibold text-muted-foreground uppercase">{t("results.numbers")}</h3>
            {data.metrics.length === 0 ? (
              <p className="text-muted-foreground">{t("results.noNumbers")}</p>
            ) : (
              <ul className="flex flex-col gap-0.5 tabular-nums">
                {data.metrics.map((m) => (
                  <li key={m.at}>
                    {formatTime(m.at)}: {num(m.impressions, locale)} {t("results.impressions").toLowerCase()}, {num(m.clicks, locale)} {t("results.clicks").toLowerCase()}, {num(m.engagements, locale)}{" "}
                    {t("results.engagements").toLowerCase()}
                  </li>
                ))}
              </ul>
            )}
          </section>
          {data.draft ? (
            <section>
              <h3 className="mb-1 text-xs font-semibold text-muted-foreground uppercase">
                {t("results.draft")} · v{data.draft.version}
              </h3>
              <p className="whitespace-pre-wrap">{data.publication.body}</p>
            </section>
          ) : null}
          {data.facts.length ? (
            <section>
              <h3 className="mb-1 text-xs font-semibold text-muted-foreground uppercase">{t("results.facts")}</h3>
              <ul className="flex flex-col gap-1">
                {data.facts.map((f) => (
                  <li key={f.id}>
                    <span className="font-mono text-xs">F-{f.seq}</span> {f.statement} {f.status !== "verified" ? <StatusBadge tone="warning">{f.status}</StatusBadge> : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {data.topic ? (
            <section>
              <h3 className="mb-1 text-xs font-semibold text-muted-foreground uppercase">{t("results.topic")}</h3>
              <p className="font-medium">{data.topic.title}</p>
              {data.topic.angle ? <p className="text-muted-foreground">{data.topic.angle}</p> : null}
            </section>
          ) : null}
          {data.signals.length ? (
            <section>
              <h3 className="mb-1 text-xs font-semibold text-muted-foreground uppercase">{t("results.signals")}</h3>
              <ul className="flex flex-col gap-1">
                {data.signals.map((s) => (
                  <li key={s.id}>
                    <span className="text-xs uppercase text-muted-foreground">{s.source}</span>{" "}
                    {s.url ? (
                      <a href={s.url} target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">
                        {s.summary}
                      </a>
                    ) : (
                      s.summary
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  )
}

const WEIGHT_KEYS = ["relevance", "demand", "timeliness", "coverage"] as const

function ReportsSection({ projectId }: { projectId: string }) {
  const { t, locale } = useI18n()
  const base = `/projects/${projectId}`
  const { data, error, reload } = useLoad(() => api<MonitorResult<WeeklyReport>[]>(`${base}/reports`), [base])
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">{t("reports.title")}</h2>
          <p className="text-xs text-muted-foreground">{t("reports.desc")}</p>
        </div>
        <AsyncButton
          pendingLabel={t("reports.generating")}
          onClick={async () => {
            if (await attempt(() => api(`${base}/reports/generate`, { method: "POST" }))) reload()
          }}
        >
          {t("reports.generate")}
        </AsyncButton>
      </div>
      {error ? <LoadError error={error} onRetry={reload} /> : null}
      {data && data.length === 0 ? <EmptyState title={t("reports.empty")} /> : null}
      {data?.map((row, i) => {
        const r = row.result
        const s = r.stats
        return (
          <Card key={row.id} className="flex flex-col gap-3 p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-semibold">{t("reports.week", { date: formatDate(r.period.start) })}</h3>
              <span className="text-xs text-muted-foreground tabular-nums">
                {t("reports.stats", {
                  published: s.published,
                  impressions: s.impressions.toLocaleString(locale),
                  engagements: s.engagements.toLocaleString(locale),
                  pp: s.previousPublished,
                  pi: s.previousImpressions.toLocaleString(locale),
                  pe: s.previousEngagements.toLocaleString(locale),
                })}
              </span>
            </div>
            <p className="text-sm">{r.narrative.summary}</p>
            {i === 0 || r.suggestion?.status === "pending" ? (
              <>
                <div className="grid gap-4 md:grid-cols-2">
                  <ListBlock title={t("reports.wins")} items={r.narrative.wins} />
                  <ListBlock title={t("reports.issues")} items={r.narrative.issues} />
                </div>
                {r.best.length ? (
                  <div className="grid gap-4 md:grid-cols-2">
                    <ListBlock title={t("reports.best")} items={r.best.map((x) => `${x.topicTitle ?? x.title} · ${x.channel.toUpperCase()} · ${num(x.engagements, locale)}`)} />
                    {r.worst.length ? <ListBlock title={t("reports.worst")} items={r.worst.map((x) => `${x.topicTitle ?? x.title} · ${x.channel.toUpperCase()} · ${num(x.engagements, locale)}`)} /> : null}
                  </div>
                ) : null}
                <ListBlock
                  title={t("reports.next")}
                  items={r.narrative.nextTopics.map((n) => (
                    <>
                      {n.topic ? (
                        <a href={`#/p/${projectId}/topics`} className="font-medium underline-offset-2 hover:underline">
                          {n.title}
                        </a>
                      ) : (
                        <span className="font-medium">{n.title}</span>
                      )}{" "}
                      <span className="text-muted-foreground">— {n.why}</span>
                    </>
                  ))}
                />
                {r.suggestion ? (
                  <div className="flex flex-col gap-2 rounded-lg border p-3">
                    <div className="text-xs font-semibold">{t("reports.suggestion")}</div>
                    <div className="flex flex-wrap gap-4 text-sm tabular-nums">
                      {WEIGHT_KEYS.map((k) => (
                        <span key={k}>
                          {t(`weights.${k}`)}: {r.weightsBefore ? `${Math.round((r.weightsBefore[k] ?? 0) * 100)}% → ` : ""}
                          <strong>{Math.round(r.suggestion![k] * 100)}%</strong>
                        </span>
                      ))}
                    </div>
                    <p className="text-xs text-muted-foreground">{r.suggestion.reason}</p>
                    {r.suggestion.status === "pending" ? (
                      <div className="flex gap-2">
                        <AsyncButton
                          className="h-8 px-3 text-xs"
                          onClick={async () => {
                            if (await attempt(() => api(`${base}/reports/${row.id}/suggestion`, { method: "POST", body: { accept: true } }))) {
                              toast(t("reports.appliedToast"), { type: "success" })
                              reload()
                            }
                          }}
                        >
                          {t("reports.apply")}
                        </AsyncButton>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={async () => {
                            if (await attempt(() => api(`${base}/reports/${row.id}/suggestion`, { method: "POST", body: { accept: false } }))) reload()
                          }}
                        >
                          {t("reports.dismiss")}
                        </Button>
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground">{t(r.suggestion.status === "applied" ? "reports.applied" : "reports.dismissed", { who: r.suggestion.decidedBy ?? "" })}</p>
                    )}
                  </div>
                ) : null}
              </>
            ) : null}
          </Card>
        )
      })}
    </section>
  )
}

function ListBlock({ title, items }: { title: string; items: React.ReactNode[] }) {
  if (!items.length) return null
  return (
    <div>
      <div className="mb-1 text-xs font-semibold text-muted-foreground uppercase">{title}</div>
      <ul className="flex list-disc flex-col gap-1 pl-4 text-sm">
        {items.map((x, i) => (
          <li key={i}>{x}</li>
        ))}
      </ul>
    </div>
  )
}
