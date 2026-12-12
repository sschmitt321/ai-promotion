import * as React from "react"

import { Button, Card, Dialog, EmptyState, TextField } from "@/components/gaps/primitives"
import { LoadError, PageHeader } from "@/components/page"
import { PublicationStatusBadge } from "@/components/status"
import { AsyncButton } from "@/components/ui/async-button"
import { CopyButton } from "@/components/ui/copy-button"
import { DataTable, type Column } from "@/components/ui/data-table"
import { api, type Channel, type ManualPack, type Project, type Publication } from "@/lib/api"
import { formatTime, useLoad } from "@/lib/hooks"
import { attempt } from "@/lib/run"
import { useI18n } from "@/i18n"

/** R-1 to R-4, R-8: everything approved, by time, with the manual posting pack. */
export function PublishingPage({ project }: { project: Project }) {
  const { t, locale } = useI18n()
  const base = `/projects/${project.id}`
  const { data, error, reload, loading } = useLoad(() => api<Publication[]>(`${base}/publications`), [base])
  const channels = useLoad(() => api<Channel[]>(`${base}/channels`), [base])
  const [pack, setPack] = React.useState<Publication | null>(null)
  const [withdrawing, setWithdrawing] = React.useState<Publication | null>(null)
  const channel = (id: string) => channels.data?.find((c) => c.id === id)
  const act = async (p: Publication, path: string, ok?: string) => {
    if (await attempt(() => api(`${base}/publications/${p.id}/${path}`, { method: "POST" }), ok)) reload()
  }

  const columns: Column<Publication>[] = [
    { id: "when", header: t("pub.when"), cell: (p) => <span className="whitespace-nowrap">{formatTime(p.sentAt ?? p.scheduledAt)}</span>, sortValue: (p) => p.sentAt ?? p.scheduledAt },
    { id: "channel", header: t("pub.channel"), cell: (p) => channel(p.channel)?.label ?? p.channel, sortValue: (p) => p.channel },
    {
      id: "content",
      header: t("pub.content"),
      className: "w-full min-w-64 whitespace-normal",
      cell: (p) => (
        <span className="flex max-w-xl flex-col gap-0.5 break-words whitespace-normal">
          {p.title ? <span className="font-medium">{p.title}</span> : null}
          <span className="line-clamp-2 text-muted-foreground">{p.body}</span>
          {p.lastError ? <span className="text-xs text-destructive">{p.lastError}</span> : null}
          {p.withdrawReason ? <span className="text-xs text-muted-foreground">{p.withdrawReason}</span> : null}
        </span>
      ),
    },
    { id: "status", header: t("pub.status"), cell: (p) => <PublicationStatusBadge status={p.status} />, sortValue: (p) => p.status },
    {
      id: "actions",
      header: t("pub.actions"),
      align: "end",
      cell: (p) => {
        const manual = channel(p.channel)?.mode === "manual"
        return (
          <div className="flex justify-end gap-1">
            {p.status === "scheduled" && manual ? (
              <Button size="sm" variant="primary" onClick={() => setPack(p)}>
                {t("pub.pack")}
              </Button>
            ) : null}
            {p.status === "scheduled" && !manual && project.status === "trial" && !p.confirmedBy ? (
              <Button size="sm" variant="primary" onClick={() => act(p, "confirm", t("pub.confirmed"))}>
                {t("pub.confirm")}
              </Button>
            ) : null}
            {p.status === "failed" ? (
              <Button size="sm" variant="primary" onClick={() => act(p, "retry")}>
                {t("pub.retry")}
              </Button>
            ) : null}
            {p.externalUrl && /^https?:/.test(p.externalUrl) ? (
              <a className="inline-flex h-8 items-center px-2.5 text-xs text-primary underline-offset-2 hover:underline" href={p.externalUrl} target="_blank" rel="noreferrer">
                {t("pub.open")}
              </a>
            ) : null}
            {["scheduled", "merging", "sent", "collecting"].includes(p.status) ? (
              <Button size="sm" variant="ghost" onClick={() => setWithdrawing(p)}>
                {t("pub.withdraw")}
              </Button>
            ) : null}
          </div>
        )
      },
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("pub.title")} subtitle={t("pub.subtitle")} />
      {project.status === "trial" ? <p className="rounded-xl border bg-accent/40 px-4 py-3 text-sm">{t("pub.trialNote")}</p> : null}
      {error ? <LoadError error={error} onRetry={reload} /> : null}
      {data && data.length === 0 ? (
        <EmptyState title={t("pub.empty")} description={t("pub.emptyDesc")} />
      ) : (
        <DataTable
          caption={t("pub.title")}
          columns={columns}
          rows={data ?? []}
          getRowId={(p) => p.id}
          loading={loading && !data}
          defaultSort={{ id: "when", direction: "desc" }}
          pageSize={50}
          locale={locale}
          empty={t("pub.empty")}
        />
      )}
      <p className="text-xs text-muted-foreground">{t("pub.dryRun")}</p>
      <PackDialog projectId={project.id} publication={pack} onClose={() => setPack(null)} onDone={() => (setPack(null), reload())} />
      <WithdrawDialog projectId={project.id} publication={withdrawing} onClose={() => setWithdrawing(null)} onDone={() => (setWithdrawing(null), reload())} />
    </div>
  )
}

export function PackDialog({ projectId, publication, onClose, onDone }: { projectId: string; publication: Publication | null; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n()
  const id = publication?.id
  const { data } = useLoad(() => (id ? api<ManualPack>(`/projects/${projectId}/publications/${id}/pack`) : Promise.resolve(null)), [projectId, id])
  const [url, setUrl] = React.useState("")
  React.useEffect(() => setUrl(""), [id])
  const valid = /^https?:\/\/\S+$/.test(url.trim())
  return (
    <Dialog
      open={!!publication}
      onClose={onClose}
      title={`${t("pub.pack")}${data ? ` · ${data.channelLabel}` : ""}`}
      description={t("pub.packDesc")}
      footer={
        <>
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <AsyncButton
            disabled={!valid}
            onClick={async () => {
              const r = await attempt(() => api(`/projects/${projectId}/publications/${id}/link`, { method: "POST", body: { url: url.trim() } }))
              if (r) onDone()
              else throw new Error("failed")
            }}
          >
            {t("pub.saveLink")}
          </AsyncButton>
        </>
      }
    >
      {data ? (
        <div className="flex flex-col gap-3 text-sm">
          {Object.keys(data.target).length ? (
            <p>
              <span className="text-muted-foreground">{t("pub.target")}: </span>
              {Object.values(data.target).join(", ")}
            </p>
          ) : null}
          {data.title ? (
            <div className="flex items-start justify-between gap-2 rounded-lg border p-3">
              <p className="font-medium">{data.title}</p>
              <CopyButton value={data.title} label={t("pub.copyTitle")} />
            </div>
          ) : null}
          <div className="flex flex-col gap-2 rounded-lg border p-3">
            <p className="max-h-56 overflow-auto whitespace-pre-wrap">{data.body}</p>
            <CopyButton value={data.body} label={t("pub.copyBody")} className="self-end" />
          </div>
          {data.hints.length ? (
            <ul className="list-disc pl-5 text-xs text-muted-foreground">
              {data.hints.map((h) => (
                <li key={h}>{h}</li>
              ))}
            </ul>
          ) : null}
          <TextField label={t("pub.link")} type="url" placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} />
        </div>
      ) : null}
    </Dialog>
  )
}

function WithdrawDialog({ projectId, publication, onClose, onDone }: { projectId: string; publication: Publication | null; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n()
  const [reason, setReason] = React.useState("")
  const [remote, setRemote] = React.useState(false)
  React.useEffect(() => {
    setReason("")
    setRemote(false)
  }, [publication?.id])
  return (
    <Dialog
      open={!!publication}
      onClose={onClose}
      title={t("pub.withdrawTitle")}
      description={t("pub.withdrawDesc")}
      footer={
        <>
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <AsyncButton
            disabled={!reason.trim()}
            onClick={async () => {
              const r = await attempt(() =>
                api(`/projects/${projectId}/publications/${publication?.id}/withdraw`, { method: "POST", body: { reason: reason.trim(), deleteRemote: remote } }),
              )
              if (r) onDone()
              else throw new Error("failed")
            }}
          >
            {t("pub.withdraw")}
          </AsyncButton>
        </>
      }
    >
      <TextField label={t("review.reason")} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
      {publication?.status !== "scheduled" && publication?.channel === "x" ? (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={remote} onChange={(e) => setRemote(e.target.checked)} />
          {t("pub.deleteRemote")}
        </label>
      ) : null}
    </Dialog>
  )
}

