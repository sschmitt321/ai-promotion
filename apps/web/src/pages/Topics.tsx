import * as React from "react"

import { Button, Card, Dialog, EmptyState, SelectField, StatusBadge, TextArea, TextField } from "@/components/gaps/primitives"
import { LoadError, PageHeader } from "@/components/page"
import { TopicStatusBadge } from "@/components/status"
import { AsyncButton } from "@/components/ui/async-button"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { toast } from "@/components/ui/toast-stack"
import { api, type Channel, type Draft, type Evidence, type MixRow, type Topic, type TopicStatus } from "@/lib/api"
import { formatDate, formatTime, useLoad } from "@/lib/hooks"
import { attempt, fromLocalInput } from "@/lib/run"
import { useI18n, type MessageKey } from "@/i18n"

type Filter = "candidate" | "approved" | "done" | "all"
const SOURCES = ["internal", "user_need", "external_trend", "performance"] as const
const pct = (n: number) => `${Math.round(n * 100)}%`

export function TopicsPage({ projectId }: { projectId: string }) {
  const { t } = useI18n()
  const base = `/projects/${projectId}`
  const [filter, setFilter] = React.useState<Filter>("candidate")
  const [sort, setSort] = React.useState<"score" | "new">("score")
  const [adding, setAdding] = React.useState(false)
  const [writing, setWriting] = React.useState<Topic | null>(null)
  const [merging, setMerging] = React.useState<Topic | null>(null)
  const { data, error, reload } = useLoad(() => api<Topic[]>(`${base}/topics`), [base])
  const channels = useLoad(() => api<Channel[]>(`${base}/channels`), [base])
  const mix = useLoad(() => api<MixRow[]>(`${base}/topics/mix`), [base])
  const ids = (data ?? []).filter((x) => x.status !== "merged").map((x) => x.id).slice(0, 100).join(",")
  const evidence = useLoad(() => (ids ? api<Evidence[]>(`${base}/topics/evidence?ids=${ids}`) : Promise.resolve([] as Evidence[])), [base, ids])

  const match = (s: TopicStatus) =>
    filter === "all" ? s !== "merged" : filter === "approved" ? s === "approved" || s === "writing" : filter === "done" ? s === "done" : s === filter
  const rows = (data ?? [])
    .filter((x) => match(x.status))
    .sort((a, b) => (sort === "score" ? (b.score ?? -1) - (a.score ?? -1) || b.createdAt - a.createdAt : b.createdAt - a.createdAt))
  const count = (f: Filter) => (data ?? []).filter((x) => (f === "approved" ? x.status === "approved" || x.status === "writing" : x.status === f)).length
  const reloadAll = () => {
    reload()
    mix.reload()
  }

  async function decide(topic: Topic, decision: "approve" | "reject") {
    if (await attempt(() => api(`${base}/topics/${topic.id}/decision`, { method: "POST", body: { decision } }))) reloadAll()
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t("topics.title")}
        subtitle={t("topics.subtitle")}
        actions={
          <>
            <AsyncButton
              pendingLabel={t("topics.planning")}
              onClick={async () => {
                const r = await attempt(() => api<{ created: Topic[]; merged: number }>(`${base}/topics/plan`, { method: "POST" }))
                if (!r) throw new Error("failed")
                toast(t("topics.planned", { n: r.created.length, m: r.merged }), { type: "success" })
                setFilter("candidate")
                reloadAll()
              }}
            >
              {t("topics.plan")}
            </AsyncButton>
            <Button variant="primary" onClick={() => setAdding(true)}>
              {t("topics.new")}
            </Button>
          </>
        }
      />
      {mix.data ? <MixBar rows={mix.data} /> : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          aria-label={t("topics.title")}
          value={filter}
          onValueChange={(v) => setFilter(v as Filter)}
          options={[
            { value: "candidate", label: `${t("topics.status.candidate")} ${count("candidate")}` },
            { value: "approved", label: `${t("topics.status.approved")} ${count("approved")}` },
            { value: "done", label: `${t("topics.status.done")} ${count("done")}` },
            { value: "all", label: t("facts.all") },
          ]}
        />
        <SegmentedControl
          aria-label={t("topics.score")}
          size="sm"
          value={sort}
          onValueChange={(v) => setSort(v as "score" | "new")}
          options={[
            { value: "score", label: t("topics.sortScore") },
            { value: "new", label: t("topics.sortNew") },
          ]}
        />
      </div>
      {error ? <LoadError error={error} onRetry={reload} /> : null}
      {data && rows.length === 0 ? (
        <EmptyState
          title={t("topics.empty")}
          description={t("topics.emptyDesc")}
          action={
            <Button variant="primary" onClick={() => setAdding(true)}>
              {t("topics.new")}
            </Button>
          }
        />
      ) : null}
      <div className="flex flex-col gap-3">
        {rows.map((topic) => (
          <TopicCard
            key={topic.id}
            topic={topic}
            evidence={(evidence.data ?? []).filter((e) => e.topicId === topic.id)}
            onDecide={(d) => decide(topic, d)}
            onWrite={() => setWriting(topic)}
            onMerge={() => setMerging(topic)}
          />
        ))}
      </div>

      <NewTopicDialog
        projectId={projectId}
        open={adding}
        onClose={() => setAdding(false)}
        onSaved={() => {
          setAdding(false)
          setFilter("candidate")
          reloadAll()
        }}
      />
      <WriteDialog
        projectId={projectId}
        topic={writing}
        channels={channels.data ?? []}
        onClose={() => setWriting(null)}
        onDone={(d) => {
          setWriting(null)
          reloadAll()
          location.hash = `#/p/${projectId}/review/${d.id}`
        }}
      />
      <MergeDialog
        projectId={projectId}
        topic={merging}
        targets={(data ?? []).filter((x) => x.id !== merging?.id && (x.status === "candidate" || x.status === "approved"))}
        onClose={() => setMerging(null)}
        onDone={() => {
          setMerging(null)
          reloadAll()
        }}
      />
    </div>
  )
}

/** T-4: how the last 30 days compare with the target mix. */
function MixBar({ rows }: { rows: MixRow[] }) {
  const { t } = useI18n()
  return (
    <Card className="flex flex-col gap-3 p-4">
      <h2 className="text-sm font-medium">{t("topics.mix")}</h2>
      <ul className="grid gap-3 sm:grid-cols-4">
        {rows.map((m) => (
          <li key={m.category} className="flex flex-col gap-1.5 text-sm">
            <span className="flex items-center justify-between gap-2">
              <span>{t(`mix.${m.category}`)}</span>
              {m.state !== "ok" ? <StatusBadge tone={m.state === "short" ? "warning" : "info"}>{t(m.state === "short" ? "topics.mixShort" : "topics.mixOver")}</StatusBadge> : null}
            </span>
            <span className="relative h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
              <span className="absolute inset-y-0 left-0 rounded-full bg-primary" style={{ width: pct(Math.min(1, m.actual)) }} />
              <span className="absolute inset-y-[-2px] w-0.5 bg-foreground/60" style={{ left: pct(m.target) }} />
            </span>
            <span className="text-xs text-muted-foreground tabular-nums">
              {pct(m.actual)} of {pct(m.target)} · {m.count}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  )
}

function TopicCard({
  topic,
  evidence,
  onDecide,
  onWrite,
  onMerge,
}: {
  topic: Topic
  evidence: Evidence[]
  onDecide: (d: "approve" | "reject") => void
  onWrite: () => void
  onMerge: () => void
}) {
  const { t } = useI18n()
  const p = topic.scoreParts
  return (
    <Card className="flex flex-col gap-2.5 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 gap-3">
          {topic.score !== null ? (
            <span
              className="flex size-11 shrink-0 flex-col items-center justify-center rounded-xl bg-muted text-sm font-semibold tabular-nums"
              title={p ? t("topics.scoreParts", { r: pct(p.relevance), d: pct(p.demand), t: pct(p.timeliness), c: pct(p.coverage) }) : undefined}
              aria-label={`${t("topics.score")} ${Math.round(topic.score)}`}
            >
              {Math.round(topic.score)}
            </span>
          ) : null}
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-semibold">{topic.title}</h2>
              <TopicStatusBadge status={topic.status} />
              {topic.expiresAt && topic.status === "candidate" ? <StatusBadge tone="warning">{t("topics.expires", { time: formatTime(topic.expiresAt) })}</StatusBadge> : null}
            </div>
            <p className="text-xs text-muted-foreground">
              {t(`topics.source.${topic.sourceCategory}`)}
              {topic.mixCategory ? ` · ${t(`mix.${topic.mixCategory}`)}` : ""}
              {topic.contentType ? ` · ${topic.contentType}` : ""} · {topic.createdBy} · {formatDate(topic.createdAt)}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {topic.status === "candidate" ? (
            <>
              <Button size="sm" variant="ghost" onClick={onMerge}>
                {t("topics.merge")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => onDecide("reject")}>
                {t("topics.reject")}
              </Button>
              <Button size="sm" variant="primary" onClick={() => onDecide("approve")}>
                {t("topics.approve")}
              </Button>
            </>
          ) : null}
          {["approved", "writing", "done"].includes(topic.status) ? (
            <Button size="sm" variant={topic.status === "approved" ? "primary" : "secondary"} onClick={onWrite}>
              {t("topics.write")}
            </Button>
          ) : null}
        </div>
      </div>
      {topic.angle ? <p className="text-sm text-muted-foreground">{topic.angle}</p> : null}
      {p ? <p className="text-xs text-muted-foreground tabular-nums">{t("topics.scoreParts", { r: pct(p.relevance), d: pct(p.demand), t: pct(p.timeliness), c: pct(p.coverage) })}</p> : null}
      {topic.factCoverage ? (
        <p className="flex flex-wrap gap-2 text-xs">
          <StatusBadge tone={topic.factCoverage.factIds.length ? "success" : "neutral"}>{t("topics.facts", { n: topic.factCoverage.factIds.length })}</StatusBadge>
          {topic.factCoverage.missing.length ? <span className="text-muted-foreground">{t("topics.missing", { list: topic.factCoverage.missing.join("; ") })}</span> : null}
        </p>
      ) : null}
      {evidence.length ? (
        <details className="text-sm">
          <summary className="cursor-pointer text-xs text-muted-foreground">
            {t("topics.evidenceList")} ({evidence.length})
          </summary>
          <ul className="mt-2 flex flex-col gap-1">
            {evidence.map((e) => (
              <li key={e.id} className="flex gap-2 text-xs">
                <span className="w-16 shrink-0 text-muted-foreground uppercase">{e.source}</span>
                {e.url ? (
                  <a className="text-primary underline-offset-2 hover:underline" href={e.url} target="_blank" rel="noreferrer">
                    {e.summary}
                  </a>
                ) : (
                  <span>{e.summary}</span>
                )}
              </li>
            ))}
          </ul>
        </details>
      ) : topic.evidenceUrls?.length ? (
        <ul className="flex flex-wrap gap-x-3 text-xs">
          {topic.evidenceUrls.map((u) => (
            <li key={u}>
              <a className="text-primary underline-offset-2 hover:underline" href={u} target="_blank" rel="noreferrer">
                {hostOf(u)}
              </a>
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  )
}

function hostOf(u: string) {
  try {
    return new URL(u).hostname
  } catch {
    return u
  }
}

function MergeDialog({ projectId, topic, targets, onClose, onDone }: { projectId: string; topic: Topic | null; targets: Topic[]; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n()
  const [into, setInto] = React.useState("")
  React.useEffect(() => setInto(targets[0]?.id ?? ""), [topic?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Dialog
      open={!!topic}
      onClose={onClose}
      title={t("topics.mergeTitle")}
      description={topic ? `${topic.title}. ${t("topics.mergeDesc")}` : undefined}
      footer={
        <>
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <AsyncButton
            disabled={!into}
            onClick={async () => {
              const r = await attempt(() => api(`/projects/${projectId}/topics/${topic?.id}/merge`, { method: "POST", body: { into } }), t("topics.merged"))
              if (r) onDone()
              else throw new Error("failed")
            }}
          >
            {t("topics.merge").replace("…", "")}
          </AsyncButton>
        </>
      }
    >
      <SelectField label={t("topics.mergeInto")} value={into} onChange={(e) => setInto(e.target.value)} options={targets.map((x) => ({ value: x.id, label: x.title }))} />
    </Dialog>
  )
}

function NewTopicDialog({ projectId, open, onClose, onSaved }: { projectId: string; open: boolean; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n()
  const [form, setForm] = React.useState({ title: "", angle: "", contentType: "", sourceCategory: "internal", evidence: "" })
  React.useEffect(() => {
    if (open) setForm({ title: "", angle: "", contentType: "", sourceCategory: "internal", evidence: "" })
  }, [open])
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }))
  async function save() {
    const body = {
      title: form.title.trim(),
      angle: form.angle.trim() || null,
      contentType: form.contentType.trim() || null,
      sourceCategory: form.sourceCategory,
      evidenceUrls: form.evidence.split(/\s+/).filter(Boolean),
    }
    if (await attempt(() => api(`/projects/${projectId}/topics`, { method: "POST", body }), t("topics.created"))) onSaved()
  }
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("topics.new")}
      footer={
        <>
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <AsyncButton disabled={!form.title.trim()} onClick={save}>
            {t("common.save")}
          </AsyncButton>
        </>
      }
    >
      <TextField label={t("topics.titleField")} value={form.title} onChange={set("title")} required autoFocus />
      <TextArea label={t("topics.angle")} hint={t("topics.angleHint")} value={form.angle} onChange={set("angle")} />
      <div className="grid grid-cols-2 gap-3">
        <SelectField
          label={t("topics.source")}
          value={form.sourceCategory}
          onChange={set("sourceCategory")}
          options={SOURCES.map((s) => ({ value: s, label: t(`topics.source.${s}`) }))}
        />
        <TextField label={t("topics.contentType")} value={form.contentType} onChange={set("contentType")} />
      </div>
      <TextArea label={t("topics.evidence")} hint={t("topics.evidenceHint")} value={form.evidence} onChange={set("evidence")} className="min-h-16" />
    </Dialog>
  )
}

function WriteDialog({
  projectId,
  topic,
  channels,
  onClose,
  onDone,
}: {
  projectId: string
  topic: Topic | null
  channels: Channel[]
  onClose: () => void
  onDone: (d: Draft) => void
}) {
  const { t } = useI18n()
  const [channel, setChannel] = React.useState("x")
  const [type, setType] = React.useState("short_post")
  const [subreddit, setSubreddit] = React.useState("")
  const [planned, setPlanned] = React.useState("")
  const def = channels.find((c) => c.id === channel)
  React.useEffect(() => {
    if (def && !def.types.includes(type)) setType(def.types[0] ?? "")
  }, [def, type])

  async function run() {
    if (!topic) return
    const body = {
      channel,
      type,
      meta: channel === "reddit" && subreddit.trim() ? { subreddit: subreddit.trim() } : null,
      scheduledAt: fromLocalInput(planned),
    }
    const d = await attempt(() => api<Draft>(`/projects/${projectId}/topics/${topic.id}/drafts`, { method: "POST", body }), t("write.done"))
    if (d) onDone(d)
    else throw new Error("failed")
  }

  return (
    <Dialog
      open={!!topic}
      onClose={onClose}
      title={t("write.title")}
      description={topic ? `${topic.title}. ${t("write.desc")}` : undefined}
      footer={
        <>
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <AsyncButton onClick={run} pendingLabel={t("write.running")}>
            {t("write.run")}
          </AsyncButton>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-3">
        <SelectField
          label={t("write.channel")}
          value={channel}
          onChange={(e) => setChannel(e.target.value)}
          options={channels.map((c) => ({ value: c.id, label: c.label }))}
        />
        <SelectField
          label={t("write.type")}
          value={type}
          onChange={(e) => setType(e.target.value)}
          options={(def?.types ?? []).map((x) => ({ value: x, label: t(`type.${x}` as MessageKey) }))}
        />
      </div>
      {channel === "reddit" ? (
        <TextField label={t("write.subreddit")} placeholder="r/..." value={subreddit} onChange={(e) => setSubreddit(e.target.value)} />
      ) : null}
      <TextField label={t("write.planned")} type="datetime-local" value={planned} onChange={(e) => setPlanned(e.target.value)} />
    </Dialog>
  )
}
