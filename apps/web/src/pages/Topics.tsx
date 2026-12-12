import * as React from "react"

import { Button, Card, Dialog, EmptyState, SelectField, TextArea, TextField } from "@/components/gaps/primitives"
import { LoadError, PageHeader } from "@/components/page"
import { TopicStatusBadge } from "@/components/status"
import { AsyncButton } from "@/components/ui/async-button"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { api, type Channel, type Draft, type Topic, type TopicStatus } from "@/lib/api"
import { formatDate, useLoad } from "@/lib/hooks"
import { attempt, fromLocalInput } from "@/lib/run"
import { useI18n, type MessageKey } from "@/i18n"

type Filter = "candidate" | "approved" | "done" | "all"
const SOURCES = ["internal", "user_need", "external_trend", "performance"] as const

export function TopicsPage({ projectId }: { projectId: string }) {
  const { t } = useI18n()
  const [filter, setFilter] = React.useState<Filter>("candidate")
  const [adding, setAdding] = React.useState(false)
  const [writing, setWriting] = React.useState<Topic | null>(null)
  const { data, error, reload } = useLoad(() => api<Topic[]>(`/projects/${projectId}/topics`), [projectId])
  const channels = useLoad(() => api<Channel[]>(`/projects/${projectId}/channels`), [projectId])

  const match = (s: TopicStatus) =>
    filter === "all" || (filter === "approved" ? s === "approved" || s === "writing" : filter === "done" ? s === "done" : s === filter)
  const rows = (data ?? []).filter((x) => match(x.status))
  const count = (f: Filter) => (data ?? []).filter((x) => (f === "approved" ? x.status === "approved" || x.status === "writing" : x.status === f)).length

  async function decide(topic: Topic, decision: "approve" | "reject") {
    if (await attempt(() => api(`/projects/${projectId}/topics/${topic.id}/decision`, { method: "POST", body: { decision } }))) reload()
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t("topics.title")}
        subtitle={t("topics.subtitle")}
        actions={
          <Button variant="primary" onClick={() => setAdding(true)}>
            {t("topics.new")}
          </Button>
        }
      />
      <SegmentedControl
        aria-label={t("topics.title")}
        className="self-start"
        value={filter}
        onValueChange={(v) => setFilter(v as Filter)}
        options={[
          { value: "candidate", label: `${t("topics.status.candidate")} ${count("candidate")}` },
          { value: "approved", label: `${t("topics.status.approved")} ${count("approved")}` },
          { value: "done", label: `${t("topics.status.done")} ${count("done")}` },
          { value: "all", label: t("facts.all") },
        ]}
      />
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
          <Card key={topic.id} className="flex flex-col gap-2 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex min-w-0 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-semibold">{topic.title}</h2>
                  <TopicStatusBadge status={topic.status} />
                </div>
                <p className="text-xs text-muted-foreground">
                  {t(`topics.source.${topic.sourceCategory}`)}
                  {topic.contentType ? ` · ${topic.contentType}` : ""} · {topic.createdBy} · {formatDate(topic.createdAt)}
                </p>
              </div>
              <div className="flex gap-1.5">
                {topic.status === "candidate" ? (
                  <>
                    <Button size="sm" variant="ghost" onClick={() => decide(topic, "reject")}>
                      {t("topics.reject")}
                    </Button>
                    <Button size="sm" variant="primary" onClick={() => decide(topic, "approve")}>
                      {t("topics.approve")}
                    </Button>
                  </>
                ) : null}
                {["approved", "writing", "done"].includes(topic.status) ? (
                  <Button size="sm" variant={topic.status === "approved" ? "primary" : "secondary"} onClick={() => setWriting(topic)}>
                    {t("topics.write")}
                  </Button>
                ) : null}
              </div>
            </div>
            {topic.angle ? <p className="text-sm text-muted-foreground">{topic.angle}</p> : null}
            {topic.evidenceUrls?.length ? (
              <ul className="flex flex-wrap gap-x-3 text-xs">
                {topic.evidenceUrls.map((u) => (
                  <li key={u}>
                    <a className="text-primary underline-offset-2 hover:underline" href={u} target="_blank" rel="noreferrer">
                      {new URL(u).hostname}
                    </a>
                  </li>
                ))}
              </ul>
            ) : null}
          </Card>
        ))}
      </div>

      <NewTopicDialog
        projectId={projectId}
        open={adding}
        onClose={() => setAdding(false)}
        onSaved={() => {
          setAdding(false)
          setFilter("candidate")
          reload()
        }}
      />
      <WriteDialog
        projectId={projectId}
        topic={writing}
        channels={channels.data ?? []}
        onClose={() => setWriting(null)}
        onDone={(d) => {
          setWriting(null)
          reload()
          location.hash = `#/p/${projectId}/review/${d.id}`
        }}
      />
    </div>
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
