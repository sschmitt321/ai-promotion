import { LoadError, PageHeader } from "@/components/page"
import { DataTable, type Column } from "@/components/ui/data-table"
import { api, type LogEntry } from "@/lib/api"
import { formatTime, useLoad } from "@/lib/hooks"
import { useI18n } from "@/i18n"

export function LogsPage({ projectId }: { projectId: string }) {
  const { t, locale } = useI18n()
  const { data, error, loading, reload } = useLoad(() => api<LogEntry[]>(`/projects/${projectId}/logs`), [projectId])
  const columns: Column<LogEntry>[] = [
    { id: "time", header: t("logs.time"), cell: (l) => formatTime(l.createdAt, locale), sortValue: (l) => l.createdAt, className: "w-44" },
    { id: "actor", header: t("logs.actor"), cell: (l) => l.actor, sortValue: (l) => l.actor },
    { id: "action", header: t("logs.action"), cell: (l) => <span className="font-mono text-xs">{l.action}</span>, sortValue: (l) => l.action },
    { id: "detail", header: t("logs.detail"), cell: (l) => <span className="line-clamp-1 max-w-md whitespace-normal">{l.inputSummary ?? "—"}</span>, hideBelow: "md" },
    { id: "cost", header: t("logs.cost"), cell: (l) => (l.costUsd != null ? `$${l.costUsd.toFixed(4)}` : "—"), sortValue: (l) => l.costUsd ?? 0, align: "end", hideBelow: "sm" },
  ]
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("logs.title")} subtitle={t("logs.subtitle")} />
      {error ? <LoadError error={error} onRetry={reload} /> : null}
      <DataTable
        caption={t("logs.title")}
        columns={columns}
        rows={data ?? []}
        getRowId={(l) => l.id}
        loading={loading && !data}
        defaultSort={{ id: "time", direction: "desc" }}
        pageSize={50}
        locale={locale === "zh" ? "zh-CN" : "en-US"}
        empty={t("logs.empty")}
      />
    </div>
  )
}
