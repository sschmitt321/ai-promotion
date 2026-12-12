import * as React from "react"

import { Button, Card, EmptyState, StatusBadge } from "@/components/gaps/primitives"
import { LoadError, PageHeader } from "@/components/page"
import { DraftStatusBadge } from "@/components/status"
import { api, type Publication, type Todo } from "@/lib/api"
import { useLoad } from "@/lib/hooks"
import { attempt } from "@/lib/run"
import { useI18n } from "@/i18n"
import { PackDialog } from "@/pages/Publishing"

/** A-2: everything waiting on the approver, in one place. */
export function TodoPage({ projectId }: { projectId: string }) {
  const { t } = useI18n()
  const base = `/projects/${projectId}`
  const { data, error, reload } = useLoad(() => api<Todo>(`${base}/todo`), [base])
  const pubs = useLoad(() => api<Publication[]>(`${base}/publications`), [base])
  const [pack, setPack] = React.useState<Publication | null>(null)
  const go = (page: string) => (location.hash = `#/p/${projectId}/${page}`)
  const total = data ? data.pendingFacts.length + data.candidateTopics.length + data.reviewDrafts.length + data.manualPosts.length + data.openTasks.length : 0

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("todo.title")} subtitle={t("todo.subtitle")} />
      {error ? <LoadError error={error} onRetry={reload} /> : null}
      {data && total === 0 ? <EmptyState title={t("todo.none")} description={t("todo.noneDesc")} /> : null}
      {data ? (
        <div className="grid gap-4 md:grid-cols-2">
          <Section title={t("todo.drafts")} count={data.reviewDrafts.length} onOpen={() => go("review")}>
            {data.reviewDrafts.slice(0, 6).map((d) => (
              <Row key={d.id} onClick={() => go(`review/${d.id}`)}>
                <span className="line-clamp-1 flex-1">{d.title || d.sentences[0]?.text}</span>
                {d.checks?.issues.some((i) => i.kind !== "fact_mismatch") ? (
                  <StatusBadge tone="danger">{d.checks.issues.filter((i) => i.kind !== "fact_mismatch").length}</StatusBadge>
                ) : null}
                <DraftStatusBadge status={d.status} />
              </Row>
            ))}
          </Section>
          <Section title={t("todo.topics")} count={data.candidateTopics.length} onOpen={() => go("topics")}>
            {data.candidateTopics.slice(0, 6).map((x) => (
              <Row key={x.id} onClick={() => go("topics")}>
                <span className="line-clamp-1">{x.title}</span>
              </Row>
            ))}
          </Section>
          <Section title={t("todo.manual")} count={data.manualPosts.length} onOpen={() => go("publishing")}>
            {data.manualPosts.slice(0, 6).map((d) => {
              const p = pubs.data?.find((x) => x.draftId === d.id && x.status === "scheduled")
              return (
                <Row key={d.id} onClick={() => p && setPack(p)}>
                  <span className="text-xs text-muted-foreground uppercase">{d.channel}</span>
                  <span className="line-clamp-1 flex-1">{d.title || d.sentences[0]?.text}</span>
                </Row>
              )
            })}
          </Section>
          <Section title={t("todo.pendingFacts")} count={data.pendingFacts.length} onOpen={() => go("facts")}>
            {data.pendingFacts.slice(0, 6).map((f) => (
              <Row key={f.id} onClick={() => go("facts")}>
                <span className="font-mono text-xs text-muted-foreground">F-{f.seq}</span>
                <span className="line-clamp-1">{f.statement}</span>
              </Row>
            ))}
          </Section>
          {data.openTasks.length ? (
            <Section title={t("todo.tasks")} count={data.openTasks.length} className="md:col-span-2">
              {data.openTasks.slice(0, 10).map((task) => (
                <li key={task.id} className="flex items-center gap-3 py-2 text-sm">
                  <StatusBadge tone={["publish_failed", "signal_alert", "source_failed", "check_failed", "correction"].includes(task.type) ? "danger" : "warning"}>{t(`task.${task.type}`)}</StatusBadge>
                  <span className="line-clamp-1 flex-1">{task.title}</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      if (await attempt(() => api(`${base}/tasks/${task.id}/done`, { method: "POST" }))) reload()
                    }}
                  >
                    {t("todo.done")}
                  </Button>
                </li>
              ))}
            </Section>
          ) : null}
        </div>
      ) : null}
      <PackDialog
        projectId={projectId}
        publication={pack}
        onClose={() => setPack(null)}
        onDone={() => {
          setPack(null)
          reload()
          pubs.reload()
        }}
      />
    </div>
  )
}

function Section({ title, count, onOpen, className, children }: { title: string; count: number; onOpen?: () => void; className?: string; children: React.ReactNode }) {
  const { t } = useI18n()
  if (!count) return null
  return (
    <Card className={`flex flex-col gap-2 ${className ?? ""}`}>
      <div className="flex items-center justify-between gap-4">
        <h2 className="font-semibold">
          {title} <span className="text-muted-foreground">{count}</span>
        </h2>
        {onOpen ? (
          <Button size="sm" variant="primary" onClick={onOpen}>
            {t("todo.open")}
          </Button>
        ) : null}
      </div>
      <ul className="flex flex-col divide-y">{children}</ul>
    </Card>
  )
}

function Row({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <li>
      <button type="button" onClick={onClick} className="flex w-full items-center gap-3 rounded-md py-2 text-left text-sm hover:bg-muted/60 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none">
        {children}
      </button>
    </li>
  )
}
