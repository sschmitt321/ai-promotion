import * as React from "react"

import { Button, Card, StatusBadge, TextField } from "@/components/gaps/primitives"
import { AsyncButton } from "@/components/ui/async-button"
import { attempt } from "@/lib/run"
import { LoadError, PageHeader } from "@/components/page"
import { ProjectStatusBadge } from "@/components/status"
import { HoldButton } from "@/components/ui/hold-button"
import { toast } from "@/components/ui/toast-stack"
import { api, type Connection, type Me, type Member, type Project, type ProjectStatus } from "@/lib/api"
import { useLoad } from "@/lib/hooks"
import { useI18n } from "@/i18n"

const NEXT: Record<ProjectStatus, ProjectStatus[]> = {
  draft: ["trial", "archived"],
  trial: ["running", "archived"],
  running: ["paused", "archived"],
  paused: ["running", "archived"],
  archived: [],
}

export function SettingsPage({ projectId, me, onChanged }: { projectId: string; me: Me; onChanged: () => void }) {
  const { t } = useI18n()
  const project = useLoad(() => api<Project>(`/projects/${projectId}`), [projectId])
  const members = useLoad(() => api<Member[]>(`/projects/${projectId}/members`), [projectId])
  const [email, setEmail] = React.useState("")

  async function run(fn: () => Promise<unknown>) {
    try {
      await fn()
      project.reload()
      members.reload()
      onChanged()
    } catch (e) {
      toast((e as Error).message, { type: "error" })
    }
  }

  const p = project.data
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("settings.title")} subtitle={me.isAdmin ? undefined : t("settings.readOnly")} />
      {project.error ? <LoadError error={project.error} onRetry={project.reload} /> : null}
      {p ? (
        <Card className="flex flex-col gap-4">
          <div className="flex items-center justify-between gap-4">
            <h2 className="font-semibold">{t("settings.status")}</h2>
            <ProjectStatusBadge status={p.status} />
          </div>
          <p className="text-sm text-muted-foreground">{t("settings.statusDesc")}</p>
          {me.isAdmin ? (
            <div className="flex flex-wrap gap-2">
              {NEXT[p.status].map((s) =>
                s === "archived" ? (
                  <HoldButton key={s} variant="destructive" onConfirm={() => run(() => api(`/projects/${projectId}/status`, { method: "POST", body: { status: s } }))}>
                    {t("settings.archiveConfirm")}
                  </HoldButton>
                ) : (
                  <Button key={s} variant={s === "running" || s === "trial" ? "primary" : "secondary"} onClick={() => run(() => api(`/projects/${projectId}/status`, { method: "POST", body: { status: s } }))}>
                    {t("settings.moveTo", { s: t(`status.${s}`) })}
                  </Button>
                ),
              )}
            </div>
          ) : null}
        </Card>
      ) : null}

      {p?.budget ? (
        <Card className="flex flex-col gap-2">
          <h2 className="font-semibold">{t("settings.budget")}</h2>
          <p className="text-sm text-muted-foreground">
            {p.budget.limit != null
              ? t("settings.spent", { spent: p.budget.spent.toFixed(2), limit: p.budget.limit })
              : t("settings.noLimit", { spent: p.budget.spent.toFixed(2) })}
          </p>
          {p.budget.limit ? (
            <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={Math.round(p.budget.ratio * 100)} aria-valuemin={0} aria-valuemax={100}>
              <div className={p.budget.warn ? "h-full bg-destructive" : "h-full bg-primary"} style={{ width: `${Math.min(100, p.budget.ratio * 100)}%` }} />
            </div>
          ) : null}
        </Card>
      ) : null}

      <Card className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 className="font-semibold">{t("settings.members")}</h2>
          <p className="text-sm text-muted-foreground">{t("settings.membersDesc")}</p>
        </div>
        {members.data?.length === 0 ? <p className="text-sm text-muted-foreground">{t("settings.noMembers")}</p> : null}
        <ul className="flex flex-col divide-y">
          {members.data?.map((m) => (
            <li key={m.id} className="flex items-center justify-between py-2 text-sm">
              {m.email}
              {me.isAdmin ? (
                <Button size="sm" variant="ghost" onClick={() => run(() => api(`/projects/${projectId}/members/${m.id}`, { method: "DELETE" }))}>
                  {t("settings.remove")}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        {me.isAdmin ? (
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              run(() => api(`/projects/${projectId}/members`, { method: "POST", body: { email } })).then(() => setEmail(""))
            }}
          >
            <input
              type="email"
              required
              aria-label={t("settings.addMember")}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@example.com"
              className="h-9 flex-1 rounded-lg border border-input bg-background px-3 text-sm shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            />
            <Button type="submit">{t("settings.addMember")}</Button>
          </form>
        ) : null}
      </Card>
      <ConnectionsCard projectId={projectId} isAdmin={me.isAdmin} />
    </div>
  )
}

const FIELD_LABEL: Record<string, string> = { apiKey: "API key", apiSecret: "API key secret", accessToken: "Access token", accessSecret: "Access token secret" }

/** Channel credentials (§9.3). Write-only from the browser: the server never sends them back. */
function ConnectionsCard({ projectId, isAdmin }: { projectId: string; isAdmin: boolean }) {
  const { t } = useI18n()
  const base = `/projects/${projectId}/connections`
  const { data, error, reload } = useLoad(() => api<{ adapters: Record<string, string[]>; connections: Connection[] }>(base), [base])
  const [values, setValues] = React.useState<Record<string, string>>({})
  if (error) return <LoadError error={error} onRetry={reload} />
  if (!data) return null
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="font-semibold">{t("conn.title")}</h2>
        <p className="text-sm text-muted-foreground">{t("conn.desc")}</p>
      </div>
      {Object.entries(data.adapters).map(([adapter, fields]) => {
        const conn = data.connections.find((c) => c.adapter === adapter)
        const filled = fields.every((f) => values[`${adapter}.${f}`]?.trim())
        return (
          <div key={adapter} className="flex flex-col gap-3 rounded-xl border p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium">{adapter === "x" ? "X" : adapter}</span>
              <StatusBadge tone={conn?.hasCredentials ? "success" : "neutral"}>{conn?.hasCredentials ? t("conn.set") : t("conn.unset")}</StatusBadge>
            </div>
            {isAdmin ? (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  {fields.map((f) => (
                    <TextField
                      key={f}
                      label={FIELD_LABEL[f] ?? f}
                      type="password"
                      autoComplete="off"
                      value={values[`${adapter}.${f}`] ?? ""}
                      onChange={(e) => setValues((v) => ({ ...v, [`${adapter}.${f}`]: e.target.value }))}
                    />
                  ))}
                </div>
                <div className="flex justify-end gap-2">
                  {conn?.hasCredentials ? (
                    <AsyncButton onClick={async () => {
                      const r = await attempt(() => api(`${base}/${adapter}/test`, { method: "POST" }), t("conn.testOk"))
                      if (!r) throw new Error("failed")
                    }}>
                      {t("conn.test")}
                    </AsyncButton>
                  ) : null}
                  <AsyncButton
                    disabled={!filled}
                    onClick={async () => {
                      const credentials = Object.fromEntries(fields.map((f) => [f, values[`${adapter}.${f}`]!.trim()]))
                      const r = await attempt(() => api(`${base}/${adapter}`, { method: "PUT", body: { credentials } }), t("conn.saved"))
                      if (!r) throw new Error("failed")
                      setValues({})
                      reload()
                    }}
                  >
                    {t("conn.save")}
                  </AsyncButton>
                </div>
              </>
            ) : null}
          </div>
        )
      })}
      <p className="text-xs text-muted-foreground">{t("conn.manualNote")}</p>
    </Card>
  )
}
