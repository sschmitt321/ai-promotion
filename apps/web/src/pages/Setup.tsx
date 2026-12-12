import * as React from "react"

import { Button, Card, TextArea } from "@/components/gaps/primitives"
import { LoadError, PageHeader } from "@/components/page"
import { FactStatusBadge } from "@/components/status"
import { AsyncButton } from "@/components/ui/async-button"
import { toast } from "@/components/ui/toast-stack"
import { api, type Fact, type ListItem, type Member, type Project } from "@/lib/api"
import { useLoad } from "@/lib/hooks"
import { useI18n } from "@/i18n"
import { ListEditor } from "@/pages/Lists"
import { BudgetCard, ConnectionsCard, MembersCard, MetricCardsCard, SourcesCard, WeightsCard } from "@/pages/Settings"

const STEPS = [1, 2, 3, 4, 5, 6] as const

/**
 * P-2: the six-step setup for a new project. Step 1 (basics, template or copy) happens in
 * the create dialog; this page covers steps 2-6 and ends with "Start trial".
 */
export function SetupPage({ project, step, onStep, onChanged }: { project: Project; step: number; onStep: (n: number) => void; onChanged: () => void }) {
  const { t } = useI18n()
  const pid = project.id
  const current = Math.min(6, Math.max(2, step || 2))
  const full = useLoad(() => api<Project>(`/projects/${pid}`), [pid, current])
  const facts = useLoad(() => api<Fact[]>(`/projects/${pid}/facts`), [pid, current])
  const members = useLoad(() => api<Member[]>(`/projects/${pid}/members`), [pid, current])
  const lists = useLoad(() => api<ListItem[]>(`/projects/${pid}/lists`), [pid])

  const missing = [members.data?.length ? null : t("setup.needApprover"), facts.data?.length ? null : t("setup.needFact")].filter(Boolean) as string[]

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("setup.title", { name: project.name })} subtitle={t("setup.subtitle")} />

      <nav aria-label={t("projects.setup")}>
        <ol className="grid grid-cols-3 gap-2 sm:grid-cols-6">
          {STEPS.map((n) => {
            const done = n < current
            const active = n === current
            return (
              <li key={n}>
                <button
                  type="button"
                  disabled={n === 1}
                  aria-current={active ? "step" : undefined}
                  onClick={() => onStep(n)}
                  className={[
                    "flex w-full flex-col items-start gap-1 rounded-xl border px-3 py-2 text-left text-xs outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50",
                    active ? "border-primary bg-primary/5" : "hover:bg-muted disabled:hover:bg-transparent",
                  ].join(" ")}
                >
                  <span className={done || n === 1 ? "text-primary" : "text-muted-foreground"}>{done || n === 1 ? "✓" : n}</span>
                  <span className={active ? "font-medium" : "text-muted-foreground"}>{t(`setup.s${n}`)}</span>
                </button>
              </li>
            )
          })}
        </ol>
      </nav>
      <p className="text-sm text-muted-foreground">{t("setup.step", { n: current })}</p>

      {current === 2 ? <FactsStep projectId={pid} facts={facts.data} error={facts.error} onImported={facts.reload} /> : null}
      {current === 3 ? (
        <>
          <p className="text-sm text-muted-foreground">{t("setup.channelsDesc")}</p>
          <ConnectionsCard projectId={pid} isAdmin />
          <SourcesCard projectId={pid} isAdmin />
        </>
      ) : null}
      {current === 4 ? (
        <>
          <p className="text-sm text-muted-foreground">{t("setup.approversDesc")}</p>
          <MembersCard projectId={pid} isAdmin onChanged={members.reload} />
        </>
      ) : null}
      {current === 5 && full.data ? (
        <>
          <p className="text-sm text-muted-foreground">{t("setup.mixDesc")}</p>
          <WeightsCard project={full.data} isAdmin onSaved={full.reload} />
          {(["banned_phrase", "banned_topic"] as const).map((type) => (
            <div key={type} className="flex flex-col gap-2">
              <h2 className="font-semibold">{t(`lists.${type}`)}</h2>
              <ListEditor projectId={pid} type={type} items={lists.data?.filter((i) => i.type === type) ?? []} onChanged={lists.reload} />
            </div>
          ))}
        </>
      ) : null}
      {current === 6 && full.data ? (
        <>
          <p className="text-sm text-muted-foreground">{t("setup.metricsDesc")}</p>
          <MetricCardsCard key={`m-${full.data.id}`} project={full.data} isAdmin onSaved={full.reload} />
          <BudgetCard key={`b-${full.data.id}`} project={full.data} isAdmin onSaved={full.reload} />
        </>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
        <Button disabled={current <= 2} onClick={() => onStep(current - 1)}>
          {t("setup.back")}
        </Button>
        {current < 6 ? (
          <Button variant="primary" onClick={() => onStep(current + 1)}>
            {t("setup.next")}
          </Button>
        ) : (
          <div className="flex flex-col items-end gap-1">
            <AsyncButton
              disabled={missing.length > 0}
              onClick={async () => {
                try {
                  await api(`/projects/${pid}/status`, { method: "POST", body: { status: "trial" } })
                  toast(t("setup.started"), { type: "success" })
                  onChanged()
                  location.hash = `#/p/${pid}/todo`
                } catch (e) {
                  toast((e as Error).message, { type: "error" })
                  throw e
                }
              }}
            >
              {t("setup.startTrial")}
            </AsyncButton>
            <span className="text-xs text-muted-foreground">{missing.length ? t("setup.missing", { items: missing.join(", ") }) : t("setup.trialNote")}</span>
          </div>
        )}
      </div>
    </div>
  )
}

function FactsStep({ projectId, facts, error, onImported }: { projectId: string; facts?: Fact[]; error?: Error; onImported: () => void }) {
  const { t } = useI18n()
  const [text, setText] = React.useState("")
  const verified = facts?.filter((f) => f.status === "verified").length ?? 0
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="font-semibold">{t("setup.s2")}</h2>
        <p className="text-sm text-muted-foreground">{t("setup.factsDesc")}</p>
      </div>
      {error ? <LoadError error={error} onRetry={onImported} /> : null}
      <TextArea label={t("facts.importText")} value={text} onChange={(e) => setText(e.target.value)} className="min-h-48 font-mono text-xs" />
      <div className="flex justify-end">
        <AsyncButton
          disabled={!text.trim()}
          pendingLabel={t("facts.importRunning")}
          onClick={async () => {
            try {
              const rows = await api<Fact[]>(`/projects/${projectId}/facts/import`, { method: "POST", body: { text } })
              setText("")
              toast(t("facts.importDone", { n: rows.length }), { type: "success" })
              onImported()
            } catch (err) {
              toast((err as Error).message, { type: "error" })
              throw err
            }
          }}
        >
          {t("facts.importRun")}
        </AsyncButton>
      </div>
      {facts ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="text-muted-foreground">{t("setup.factsCount", { total: facts.length, verified })}</span>
            <a className="text-primary underline-offset-2 hover:underline" href={`#/p/${projectId}/facts`}>
              {t("setup.factsOpen")}
            </a>
          </div>
          <ul className="flex max-h-64 flex-col divide-y overflow-auto">
            {facts.slice(0, 50).map((f) => (
              <li key={f.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span className="line-clamp-1">{f.statement}</span>
                <FactStatusBadge status={f.status} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Card>
  )
}
