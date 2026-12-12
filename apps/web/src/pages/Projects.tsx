import * as React from "react"

import { Button, Card, Dialog, EmptyState, TextField } from "@/components/gaps/primitives"
import { LoadError, PageHeader } from "@/components/page"
import { ProjectStatusBadge } from "@/components/status"
import { toast } from "@/components/ui/toast-stack"
import { api, type Me, type Project } from "@/lib/api"
import { useLoad } from "@/lib/hooks"
import { useI18n } from "@/i18n"

export function ProjectsPage({ me, onChanged }: { me: Me; onChanged: () => void }) {
  const { t } = useI18n()
  const { data, error, loading, reload } = useLoad(() => api<Project[]>("/projects"), [])
  const [creating, setCreating] = React.useState(false)

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-6">
      <PageHeader
        title={t("projects.title")}
        subtitle={t("projects.subtitle")}
        actions={
          me.isAdmin ? (
            <Button variant="primary" onClick={() => setCreating(true)}>
              {t("projects.new")}
            </Button>
          ) : null
        }
      />
      {error ? <LoadError error={error} onRetry={reload} /> : null}
      {loading && !data ? <div className="h-28 animate-pulse rounded-2xl bg-muted" /> : null}
      {data && data.length === 0 ? (
        <EmptyState
          title={t("projects.empty")}
          description={me.isAdmin ? t("projects.emptyAdmin") : t("projects.emptyApprover")}
          action={
            me.isAdmin ? (
              <Button variant="primary" onClick={() => setCreating(true)}>
                {t("projects.new")}
              </Button>
            ) : null
          }
        />
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {data?.map((p) => (
          <a key={p.id} href={`#/p/${p.id}/todo`} className="rounded-2xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
            <Card className="flex h-full flex-col gap-3 transition-colors hover:bg-muted/50">
              <div className="flex items-start justify-between gap-2">
                <h2 className="font-semibold">{p.name}</h2>
                <ProjectStatusBadge status={p.status} />
              </div>
              <p className="text-sm text-muted-foreground">{p.domain ?? "—"}</p>
            </Card>
          </a>
        ))}
      </div>
      <NewProjectDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(p) => {
          setCreating(false)
          toast(t("projects.created"), { type: "success" })
          onChanged()
          location.hash = `#/p/${p.id}/facts`
        }}
      />
    </div>
  )
}

function NewProjectDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (p: Project) => void }) {
  const { t } = useI18n()
  const [busy, setBusy] = React.useState(false)
  return (
    <Dialog open={open} onClose={onClose} title={t("projects.new")}>
      <form
        className="flex flex-col gap-4"
        onSubmit={async (e) => {
          e.preventDefault()
          const f = new FormData(e.currentTarget)
          setBusy(true)
          try {
            const budget = String(f.get("budget") || "")
            const p = await api<Project>("/projects", {
              method: "POST",
              body: {
                name: f.get("name"),
                domain: f.get("domain") || null,
                timezone: f.get("timezone") || "Asia/Shanghai",
                contentLanguage: f.get("language") || "zh-CN",
                monthlyBudgetUsd: budget ? Number(budget) : null,
                finance: f.get("finance") === "on",
              },
            })
            onCreated(p)
          } catch (err) {
            toast((err as Error).message, { type: "error" })
          } finally {
            setBusy(false)
          }
        }}
      >
        <TextField name="name" label={t("projects.name")} required autoFocus />
        <TextField name="domain" label={t("projects.domain")} placeholder="stableflow.ai" />
        <div className="grid grid-cols-2 gap-3">
          <TextField name="timezone" label={t("projects.timezone")} defaultValue="Asia/Shanghai" />
          <TextField name="language" label={t("projects.language")} defaultValue="zh-CN" />
        </div>
        <TextField name="budget" type="number" min="1" step="1" label={t("projects.budget")} />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="finance" className="size-4 accent-primary" />
          {t("projects.finance")}
        </label>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {t("common.save")}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
