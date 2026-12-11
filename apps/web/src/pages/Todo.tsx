import { Button, Card, EmptyState } from "@/components/gaps/primitives"
import { LoadError, PageHeader } from "@/components/page"
import { api, type Fact } from "@/lib/api"
import { useLoad } from "@/lib/hooks"
import { useI18n } from "@/i18n"

/** A-2: one list of everything waiting on the approver. M0 has facts; topics and drafts join in M1. */
export function TodoPage({ projectId }: { projectId: string }) {
  const { t } = useI18n()
  const { data, error, reload } = useLoad(() => api<Fact[]>(`/projects/${projectId}/facts?status=pending`), [projectId])
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("todo.title")} subtitle={t("todo.subtitle")} />
      {error ? <LoadError error={error} onRetry={reload} /> : null}
      {data && data.length === 0 ? <EmptyState title={t("todo.none")} description={t("todo.noneDesc")} /> : null}
      {data && data.length > 0 ? (
        <Card className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-4">
            <h2 className="font-semibold">
              {t("todo.pendingFacts")} <span className="text-muted-foreground">{data.length}</span>
            </h2>
            <Button size="sm" variant="primary" onClick={() => (location.hash = `#/p/${projectId}/facts`)}>
              {t("todo.open")}
            </Button>
          </div>
          <ul className="flex flex-col divide-y text-sm">
            {data.slice(0, 8).map((f) => (
              <li key={f.id} className="flex gap-3 py-2">
                <span className="font-mono text-xs text-muted-foreground">F-{f.seq}</span>
                <span className="line-clamp-2">{f.statement}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      <p className="text-sm text-muted-foreground">{t("todo.topicsSoon")}</p>
    </div>
  )
}
