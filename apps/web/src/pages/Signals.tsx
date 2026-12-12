import * as React from "react"

import { Button, Dialog, EmptyState, StatusBadge, TextArea, type BadgeTone } from "@/components/gaps/primitives"
import { LoadError, PageHeader } from "@/components/page"
import { AsyncButton } from "@/components/ui/async-button"
import { DataTable, type Column } from "@/components/ui/data-table"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { toast } from "@/components/ui/toast-stack"
import { api, type Signal, type SignalStatus } from "@/lib/api"
import { formatTime, useLoad } from "@/lib/hooks"
import { attempt } from "@/lib/run"
import { useI18n } from "@/i18n"

type Filter = SignalStatus | "all"
const TONE: Record<SignalStatus, BadgeTone> = { new: "info", used: "success", skipped: "neutral", alerted: "danger" }

/** §9.1: everything the input sources picked up, and the support-log import. */
export function SignalsPage({ projectId }: { projectId: string }) {
  const { t, locale } = useI18n()
  const base = `/projects/${projectId}`
  const [filter, setFilter] = React.useState<Filter>("all")
  const [importing, setImporting] = React.useState(false)
  const { data, error, reload, loading } = useLoad(() => api<Signal[]>(`${base}/signals${filter === "all" ? "" : `?status=${filter}`}`), [base, filter])

  const columns: Column<Signal>[] = [
    { id: "when", header: "Time", cell: (s) => <span className="whitespace-nowrap">{formatTime(s.occurredAt)}</span>, sortValue: (s) => s.occurredAt },
    { id: "source", header: "Source", cell: (s) => <span className="text-xs uppercase">{s.source}</span>, sortValue: (s) => s.source },
    {
      id: "summary",
      header: "Summary",
      className: "w-full min-w-64 whitespace-normal",
      cell: (s) => (
        <span className="flex max-w-2xl flex-col gap-0.5 break-words whitespace-normal">
          {s.url ? (
            <a href={s.url} target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">
              {s.summary}
            </a>
          ) : (
            <span>{s.summary}</span>
          )}
          {s.bannedTopic ? <span className="text-xs text-destructive">{t("signals.offLimits", { topic: s.bannedTopic })}</span> : null}
        </span>
      ),
    },
    { id: "status", header: "Status", cell: (s) => <StatusBadge tone={TONE[s.status]}>{t(`signals.${s.status}`)}</StatusBadge>, sortValue: (s) => s.status },
    {
      id: "actions",
      header: "",
      align: "end",
      cell: (s) =>
        s.status === "new" ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={async () => {
              if (await attempt(() => api(`${base}/signals/${s.id}/skip`, { method: "POST" }))) reload()
            }}
          >
            {t("signals.skip")}
          </Button>
        ) : null,
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t("signals.title")}
        subtitle={t("signals.subtitle")}
        actions={<Button onClick={() => setImporting(true)}>{t("signals.support")}</Button>}
      />
      <SegmentedControl
        aria-label={t("signals.title")}
        className="self-start"
        value={filter}
        onValueChange={(v) => setFilter(v as Filter)}
        options={(["all", "new", "used", "skipped", "alerted"] as const).map((v) => ({ value: v, label: t(`signals.${v}`) }))}
      />
      {error ? <LoadError error={error} onRetry={reload} /> : null}
      {data && data.length === 0 && filter === "all" ? (
        <EmptyState
          title={t("signals.empty")}
          description={t("signals.emptyDesc")}
          action={<Button onClick={() => (location.hash = `#/p/${projectId}/settings`)}>{t("nav.settings")}</Button>}
        />
      ) : (
        <DataTable
          caption={t("signals.title")}
          columns={columns}
          rows={data ?? []}
          getRowId={(s) => s.id}
          loading={loading && !data}
          defaultSort={{ id: "when", direction: "desc" }}
          pageSize={50}
          locale={locale}
          empty={t("signals.empty")}
        />
      )}
      <SupportDialog
        projectId={projectId}
        open={importing}
        onClose={() => setImporting(false)}
        onDone={() => {
          setImporting(false)
          reload()
        }}
      />
    </div>
  )
}

function SupportDialog({ projectId, open, onClose, onDone }: { projectId: string; open: boolean; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n()
  const [text, setText] = React.useState("")
  React.useEffect(() => {
    if (open) setText("")
  }, [open])
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("signals.supportTitle")}
      description={t("signals.supportDesc")}
      footer={
        <>
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <AsyncButton
            disabled={!text.trim()}
            pendingLabel={t("topics.planning")}
            onClick={async () => {
              const r = await attempt(() => api<Signal[]>(`/projects/${projectId}/signals/support`, { method: "POST", body: { text } }))
              if (!r) throw new Error("failed")
              toast(t("signals.supportDone", { n: r.length }), { type: "success" })
              onDone()
            }}
          >
            {t("signals.supportRun")}
          </AsyncButton>
        </>
      }
    >
      <TextArea label={t("signals.supportText")} value={text} onChange={(e) => setText(e.target.value)} className="min-h-48 font-mono text-xs" />
    </Dialog>
  )
}
