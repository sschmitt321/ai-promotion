import * as React from "react"

import { Button, Card, SelectField, StatusBadge, TextArea, TextField } from "@/components/gaps/primitives"
import { AsyncButton } from "@/components/localized"
import { attempt } from "@/lib/run"
import { LoadError, PageHeader } from "@/components/page"
import { ProjectStatusBadge } from "@/components/status"
import { HoldButton } from "@/components/localized"
import { toast } from "@/components/ui/toast-stack"
import { api, type Connection, type Me, type Member, type MixCategory, type ScoreParts, type SourceDef, type Project, type WatchPage, type MetricDef, type ProjectStatus } from "@/lib/api"
import { formatTime, useLoad } from "@/lib/hooks"
import { t, useI18n, type MessageKey } from "@/i18n"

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

  async function run(fn: () => Promise<unknown>) {
    try {
      await fn()
      project.reload()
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

      {p ? <BudgetCard key={`b-${p.id}`} project={p} isAdmin={me.isAdmin} onSaved={() => project.reload()} /> : null}

      <MembersCard projectId={projectId} isAdmin={me.isAdmin} onChanged={onChanged} />
      <ConnectionsCard projectId={projectId} isAdmin={me.isAdmin} />
      <SourcesCard projectId={projectId} isAdmin={me.isAdmin} />
      {p ? <WeightsCard project={p} isAdmin={me.isAdmin} onSaved={() => project.reload()} /> : null}
      {p ? <MetricCardsCard key={`m-${p.id}`} project={p} isAdmin={me.isAdmin} onSaved={() => project.reload()} /> : null}
      {p ? <WatchPagesCard key={`w-${p.id}`} project={p} isAdmin={me.isAdmin} onSaved={() => project.reload()} /> : null}
    </div>
  )
}

/** P-2 step 4 and Settings: the project's approvers. */
export function MembersCard({ projectId, isAdmin, onChanged }: { projectId: string; isAdmin: boolean; onChanged?: () => void }) {
  const { t } = useI18n()
  const members = useLoad(() => api<Member[]>(`/projects/${projectId}/members`), [projectId])
  const [email, setEmail] = React.useState("")
  async function run(fn: () => Promise<unknown>) {
    try {
      await fn()
      members.reload()
      onChanged?.()
    } catch (e) {
      toast((e as Error).message, { type: "error" })
    }
  }
  const me = { isAdmin }
  return (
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
  )
}

/** P-9: monthly limit and what is spent. */
export function BudgetCard({ project, isAdmin, onSaved }: { project: Project; isAdmin: boolean; onSaved: () => void }) {
  const { t } = useI18n()
  const [limit, setLimit] = React.useState(project.monthlyBudgetUsd != null ? String(project.monthlyBudgetUsd) : "")
  const b = project.budget
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 className="font-semibold">{t("settings.budget")}</h2>
        <p className="text-sm text-muted-foreground">{t("budget.desc")}</p>
      </div>
      {b ? (
        <>
          <p className="text-sm text-muted-foreground">
            {b.limit != null ? t("settings.spent", { spent: b.spent.toFixed(2), limit: b.limit }) : t("settings.noLimit", { spent: b.spent.toFixed(2) })}
          </p>
          {b.limit ? (
            <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={Math.round(b.ratio * 100)} aria-valuemin={0} aria-valuemax={100}>
              <div className={b.warn ? "h-full bg-destructive" : "h-full bg-primary"} style={{ width: `${Math.min(100, b.ratio * 100)}%` }} />
            </div>
          ) : null}
        </>
      ) : null}
      {isAdmin ? (
        <div className="flex items-end gap-2">
          <TextField className="max-w-48" label={t("projects.budget")} type="number" min="1" step="1" value={limit} onChange={(e) => setLimit(e.target.value)} />
          <AsyncButton
            onClick={async () => {
              const r = await attempt(() => api(`/projects/${project.id}`, { method: "PATCH", body: { monthlyBudgetUsd: limit ? Number(limit) : null } }), t("budget.saved"))
              if (!r) throw new Error("failed")
              onSaved()
            }}
          >
            {t("common.save")}
          </AsyncButton>
        </div>
      ) : null}
    </Card>
  )
}

const FIELD_LABEL: Record<string, MessageKey> = {
  token: "conn.field.token",
  apiKey: "conn.field.apiKey",
  apiSecret: "conn.field.apiSecret",
  accessToken: "conn.field.accessToken",
  accessSecret: "conn.field.accessSecret",
}

const PARAM_LABEL: Record<string, MessageKey> = {
  repo: "conn.param.repo",
  branch: "conn.param.branch",
  path: "conn.param.path",
  format: "conn.param.format",
  urlPattern: "conn.param.urlPattern",
  mergeMode: "conn.param.mergeMode",
}
const PARAM_PLACEHOLDER: Record<string, string> = { repo: "acme/website", path: "content/blog", urlPattern: "https://example.com/blog/{slug}" }
const PARAM_OPTIONS: Record<string, () => { value: string; label: string }[]> = {
  format: () => [
    { value: "md", label: "Markdown (.md)" },
    { value: "mdx", label: "MDX (.mdx)" },
  ],
  mergeMode: () => [
    { value: "auto", label: t("conn.mergeAuto") },
    { value: "manual", label: t("conn.mergeManual") },
  ],
}
const ADAPTER_LABEL: Record<string, () => string> = { x: () => "X", website: () => t("conn.adapter.website") }

/**
 * Channel connections (§9.3). Credentials are write-only from the browser: the server
 * never sends them back. Website also takes its repository settings (M4).
 */
export function ConnectionsCard({ projectId, isAdmin }: { projectId: string; isAdmin: boolean }) {
  const { t } = useI18n()
  const base = `/projects/${projectId}/connections`
  const { data, error, reload } = useLoad(() => api<{ adapters: Record<string, string[]>; params?: Record<string, string[]>; connections: Connection[] }>(base), [base])
  const [values, setValues] = React.useState<Record<string, string>>({})
  const [params, setParams] = React.useState<Record<string, Record<string, string>>>({})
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
        const paramKeys = data.params?.[adapter] ?? []
        const saved = Object.fromEntries(paramKeys.map((k) => [k, String(conn?.params?.[k] ?? "")]))
        const current = { ...saved, ...(params[adapter] ?? {}) }
        const paramsChanged = paramKeys.some((k) => current[k] !== saved[k])
        const anyCred = fields.some((f) => values[`${adapter}.${f}`]?.trim())
        const filled = fields.every((f) => values[`${adapter}.${f}`]?.trim())
        const connected = conn?.hasCredentials && (adapter !== "website" || !!saved.repo)
        return (
          <div key={adapter} className="flex flex-col gap-3 rounded-xl border p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium">{ADAPTER_LABEL[adapter]?.() ?? adapter}</span>
              <StatusBadge tone={connected ? "success" : "neutral"}>{connected ? t("conn.set") : t("conn.unset")}</StatusBadge>
            </div>
            {adapter === "website" ? <p className="text-sm text-muted-foreground">{t("conn.websiteDesc")}</p> : null}
            {isAdmin ? (
              <>
                {paramKeys.length ? (
                  <div className="grid gap-3 sm:grid-cols-2">
                    {paramKeys.map((k) =>
                      PARAM_OPTIONS[k] ? (
                        <SelectField
                          key={k}
                          label={PARAM_LABEL[k] ? t(PARAM_LABEL[k]) : k}
                          options={PARAM_OPTIONS[k]!()}
                          value={current[k] || PARAM_OPTIONS[k]!()[0]!.value}
                          onChange={(e) => setParams((p) => ({ ...p, [adapter]: { ...(p[adapter] ?? {}), [k]: e.target.value } }))}
                        />
                      ) : (
                        <TextField
                          key={k}
                          label={PARAM_LABEL[k] ? t(PARAM_LABEL[k]) : k}
                          placeholder={PARAM_PLACEHOLDER[k]}
                          value={current[k] ?? ""}
                          onChange={(e) => setParams((p) => ({ ...p, [adapter]: { ...(p[adapter] ?? {}), [k]: e.target.value } }))}
                        />
                      ),
                    )}
                  </div>
                ) : null}
                <div className="grid gap-3 sm:grid-cols-2">
                  {fields.map((f) => (
                    <TextField
                      key={f}
                      label={FIELD_LABEL[f] ? t(FIELD_LABEL[f]) : f}
                      type="password"
                      autoComplete="off"
                      placeholder={conn?.hasCredentials ? t("conn.keep") : undefined}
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
                    disabled={(anyCred && !filled) || (!filled && !paramsChanged)}
                    onClick={async () => {
                      const body: Record<string, unknown> = {}
                      if (filled) body.credentials = Object.fromEntries(fields.map((f) => [f, values[`${adapter}.${f}`]!.trim()]))
                      if (paramKeys.length) {
                        const withDefaults = { ...current }
                        for (const [k, opts] of Object.entries(PARAM_OPTIONS)) if (paramKeys.includes(k) && !withDefaults[k]) withDefaults[k] = opts()[0]!.value
                        body.params = withDefaults
                      }
                      const r = await attempt(() => api(`${base}/${adapter}`, { method: "PUT", body }), t("conn.saved"))
                      if (!r) throw new Error("failed")
                      setValues({})
                      setParams((p) => ({ ...p, [adapter]: {} }))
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

const every = (ms: number) =>
  ms >= 7 * 86400_000
    ? t("sources.week")
    : ms >= 86400_000
      ? t("sources.day")
      : ms >= 3600_000
        ? t("sources.hours", { n: Math.round(ms / 3600_000) })
        : t("sources.minutes", { n: Math.round(ms / 60_000) })
const FIELD: Record<string, MessageKey> = {
  token: "sources.field.token",
  serviceAccountJson: "sources.field.serviceAccountJson",
  email: "sources.field.email",
  apiToken: "sources.field.apiToken",
}

/** §9.1/§9.3: one card per input source with its parameters, credentials, run-now and last result. */
export function SourcesCard({ projectId, isAdmin }: { projectId: string; isAdmin: boolean }) {
  const { t } = useI18n()
  const base = `/projects/${projectId}`
  const defs = useLoad(() => api<SourceDef[]>(`${base}/sources`), [base])
  const conns = useLoad(() => api<{ connections: Connection[] }>(`${base}/connections`), [base])
  if (defs.error) return <LoadError error={defs.error} onRetry={defs.reload} />
  if (!defs.data || !conns.data) return null
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="font-semibold">{t("sources.title")}</h2>
        <p className="text-sm text-muted-foreground">{t("sources.desc")}</p>
      </div>
      {defs.data.map((d) => (
        <SourceRow key={d.id} projectId={projectId} def={d} conn={conns.data!.connections.find((c) => c.adapter === d.id)} isAdmin={isAdmin} onChanged={conns.reload} />
      ))}
    </Card>
  )
}

function SourceRow({ projectId, def, conn, isAdmin, onChanged }: { projectId: string; def: SourceDef; conn?: Connection; isAdmin: boolean; onChanged: () => void }) {
  const { t, tx } = useI18n()
  const [open, setOpen] = React.useState(false)
  const [params, setParams] = React.useState<Record<string, string>>(() => ({ ...(conn?.params ?? {}) }))
  const [creds, setCreds] = React.useState<Record<string, string>>({})
  const [enabled, setEnabled] = React.useState(conn?.enabled ?? true)
  React.useEffect(() => {
    setParams({ ...(conn?.params ?? {}) })
    setEnabled(conn?.enabled ?? true)
  }, [conn?.updatedAt]) // eslint-disable-line react-hooks/exhaustive-deps
  const credsFilled = def.credentials.fields.every((f) => creds[f]?.trim())
  const credsTouched = def.credentials.fields.some((f) => creds[f]?.trim())
  const hook = def.id === "github" ? `${location.origin}/api/hooks/github/${projectId}` : null
  const tone = !conn ? "neutral" : conn.lastError ? "danger" : conn.lastSuccessAt ? "success" : "neutral"
  return (
    <div className="flex flex-col gap-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <span className="font-medium">
            {def.label} <span className="text-xs font-normal text-muted-foreground">· {t("sources.every", { n: every(def.everyMs) })}</span>
          </span>
          <span className="text-xs text-muted-foreground">{tx(`source.${def.id}.desc`, def.description)}</span>
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge tone={tone}>
            {!conn ? t("sources.notSetUp") : !conn.enabled ? t("lists.disabled") : conn.lastSuccessAt ? t("sources.lastOk", { time: formatTime(conn.lastSuccessAt) }) : t("sources.never")}
          </StatusBadge>
          {isAdmin ? (
            <Button size="sm" variant="ghost" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
              {open ? t("common.cancel") : t("facts.edit")}
            </Button>
          ) : null}
          {conn ? (
            <AsyncButton
              onClick={async () => {
                const r = await attempt(() => api<{ ok: boolean; read?: number; stored?: number; error?: string }>(`/projects/${projectId}/sources/${def.id}/run`, { method: "POST" }))
                onChanged()
                if (!r || !r.ok) throw new Error(r?.error ?? "failed")
                toast(t("sources.ran", { read: r.read ?? 0, stored: r.stored ?? 0 }), { type: "success" })
              }}
            >
              {t("sources.run")}
            </AsyncButton>
          ) : null}
        </div>
      </div>
      {conn?.lastError ? <p className="text-xs text-destructive">{t("sources.error", { msg: conn.lastError })}</p> : null}
      {open && isAdmin ? (
        <div className="flex flex-col gap-3">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            {t("sources.enabled")}
          </label>
          {def.params.length ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {def.params.map((p) => (
                <TextField
                  key={p.key}
                  label={`${tx(`source.${def.id}.param.${p.key}`, p.label)}${p.required ? "" : ` (${t("sources.credsOptional")})`}`}
                  hint={p.hint ? tx(`source.${def.id}.hint.${p.key}`, p.hint) : undefined}
                  value={params[p.key] ?? ""}
                  onChange={(e) => setParams((v) => ({ ...v, [p.key]: e.target.value }))}
                />
              ))}
            </div>
          ) : null}
          {def.credentials.fields.length ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {def.credentials.fields.map((f) =>
                f === "serviceAccountJson" ? (
                  <TextArea
                    key={f}
                    label={`${FIELD[f] ? t(FIELD[f]) : f}${def.credentials.optional ? ` (${t("sources.credsOptional")})` : ""}`}
                    hint={conn?.hasCredentials ? t("sources.credsSet") : undefined}
                    value={creds[f] ?? ""}
                    onChange={(e) => setCreds((v) => ({ ...v, [f]: e.target.value }))}
                    className="font-mono text-xs sm:col-span-2"
                  />
                ) : (
                  <TextField
                    key={f}
                    type={f === "email" ? "email" : "password"}
                    autoComplete="off"
                    label={`${FIELD[f] ? t(FIELD[f]) : f}${def.credentials.optional ? ` (${t("sources.credsOptional")})` : ""}`}
                    hint={conn?.hasCredentials ? t("sources.credsSet") : undefined}
                    value={creds[f] ?? ""}
                    onChange={(e) => setCreds((v) => ({ ...v, [f]: e.target.value }))}
                  />
                ),
              )}
            </div>
          ) : null}
          {hook ? <p className="text-xs break-all text-muted-foreground">{t("sources.webhook", { url: hook })}</p> : null}
          <div className="flex justify-end">
            <AsyncButton
              disabled={credsTouched && !credsFilled}
              onClick={async () => {
                const body = { params, enabled, ...(credsFilled ? { credentials: creds } : {}) }
                const r = await attempt(() => api(`/projects/${projectId}/connections/${def.id}`, { method: "PUT", body }), t("sources.saved"))
                if (!r) throw new Error("failed")
                setCreds({})
                setOpen(false)
                onChanged()
              }}
            >
              {t("sources.save")}
            </AsyncButton>
          </div>
        </div>
      ) : null}
    </div>
  )
}

const MIX: MixCategory[] = ["product", "tutorial", "proof", "trend"]
const PARTS: (keyof ScoreParts)[] = ["relevance", "demand", "timeliness", "coverage"]
const DEFAULT_MIX: Record<MixCategory, number> = { product: 0.4, tutorial: 0.3, proof: 0.2, trend: 0.1 }
const DEFAULT_WEIGHTS: ScoreParts = { relevance: 0.35, demand: 0.3, timeliness: 0.15, coverage: 0.2 }

/** T-3 weights and T-4 content mix, in percent. */
export function WeightsCard({ project, isAdmin, onSaved }: { project: Project; isAdmin: boolean; onSaved: () => void }) {
  const { t } = useI18n()
  const toPct = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(Math.round(v * 100))]))
  const [mix, setMix] = React.useState(() => toPct({ ...DEFAULT_MIX, ...(project.contentMix ?? {}) }))
  const [weights, setWeights] = React.useState(() => toPct({ ...DEFAULT_WEIGHTS, ...(project.scoreWeights ?? {}) }))
  const mixTotal = MIX.reduce((s, k) => s + (Number(mix[k]) || 0), 0)
  const num = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.max(0, Number(v) || 0) / 100]))
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="font-semibold">{t("weights.title")}</h2>
        <p className="text-sm text-muted-foreground">{t("weights.desc")}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-4">
        {PARTS.map((k) => (
          <TextField key={k} label={`${t(`weights.${k}`)} %`} type="number" min={0} max={100} disabled={!isAdmin} value={weights[k] ?? ""} onChange={(e) => setWeights((w) => ({ ...w, [k]: e.target.value }))} />
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-4">
        {MIX.map((k) => (
          <TextField key={k} label={`${t(`mix.${k}`)} %`} type="number" min={0} max={100} disabled={!isAdmin} value={mix[k] ?? ""} onChange={(e) => setMix((m) => ({ ...m, [k]: e.target.value }))} />
        ))}
      </div>
      {isAdmin ? (
        <div className="flex items-center justify-between gap-2">
          <span className={`text-xs ${mixTotal === 100 ? "text-muted-foreground" : "text-destructive"}`}>Mix total {mixTotal}%</span>
          <AsyncButton
            disabled={mixTotal !== 100}
            onClick={async () => {
              const r = await attempt(() => api(`/projects/${project.id}`, { method: "PATCH", body: { contentMix: num(mix), scoreWeights: num(weights) } }))
              if (!r) throw new Error("failed")
              await attempt(() => api(`/projects/${project.id}/topics/rescore`, { method: "POST" }), t("weights.saved"))
              onSaved()
            }}
          >
            {t("common.save")}
          </AsyncButton>
        </div>
      ) : null}
    </Card>
  )
}

export function WatchPagesCard({ project, isAdmin, onSaved }: { project: Project; isAdmin: boolean; onSaved: () => void }) {
  const { t } = useI18n()
  const [rows, setRows] = React.useState<WatchPage[]>(() => project.watchPages ?? [])
  const set = (i: number, patch: Partial<WatchPage>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)))
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="font-semibold">{t("watch.title")}</h2>
        <p className="text-sm text-muted-foreground">{t("watch.desc")}</p>
      </div>
      {rows.map((r, i) => (
        <div key={i} className="grid items-end gap-2 sm:grid-cols-[10rem_1fr_1fr_auto]">
          <TextField label={t("watch.label")} value={r.label} disabled={!isAdmin} onChange={(e) => set(i, { label: e.target.value })} />
          <TextField label={t("watch.url")} type="url" value={r.url} disabled={!isAdmin} onChange={(e) => set(i, { url: e.target.value })} />
          <TextField label={t("watch.expect")} value={r.expect ?? ""} disabled={!isAdmin} onChange={(e) => set(i, { expect: e.target.value || null })} />
          {isAdmin ? (
            <Button variant="ghost" onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>
              {t("watch.remove")}
            </Button>
          ) : null}
        </div>
      ))}
      {isAdmin ? (
        <div className="flex justify-between gap-2">
          <Button onClick={() => setRows((r) => [...r, { label: "", url: "", expect: null }])}>{t("watch.add")}</Button>
          <AsyncButton
            onClick={async () => {
              const watchPages = rows.filter((r) => r.label.trim() && r.url.trim())
              const r = await attempt(() => api(`/projects/${project.id}`, { method: "PATCH", body: { watchPages } }))
              if (!r) throw new Error("failed")
              toast(t("watch.saved"), { type: "success" })
              onSaved()
            }}
          >
            {t("common.save")}
          </AsyncButton>
        </div>
      ) : null}
    </Card>
  )
}

export function MetricCardsCard({ project, isAdmin, onSaved }: { project: Project; isAdmin: boolean; onSaved: () => void }) {
  const { t } = useI18n()
  const [rows, setRows] = React.useState<MetricDef[]>(() => project.metrics ?? [])
  const set = (i: number, patch: Partial<MetricDef>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)))
  const kinds = (["tvl", "github_stars", "manual"] as const).map((k) => ({ value: k, label: t(`metrics.${k}`) }))
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="font-semibold">{t("metrics.title")}</h2>
        <p className="text-sm text-muted-foreground">{t("metrics.desc")}</p>
      </div>
      {rows.map((r, i) => (
        <div key={i} className="grid items-end gap-2 sm:grid-cols-[12rem_1fr_10rem_auto]">
          <SelectField label={t("common.type")} options={kinds} value={r.key} disabled={!isAdmin} onChange={(e) => set(i, { key: e.target.value as MetricDef["key"] })} />
          <TextField label={t("metrics.label")} value={r.label ?? ""} disabled={!isAdmin} onChange={(e) => set(i, { label: e.target.value || undefined })} />
          {r.key === "manual" ? (
            <TextField label={t("metrics.value")} type="number" value={r.value ?? ""} disabled={!isAdmin} onChange={(e) => set(i, { value: e.target.value === "" ? null : Number(e.target.value) })} />
          ) : (
            <span />
          )}
          {isAdmin ? (
            <Button variant="ghost" onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>
              {t("watch.remove")}
            </Button>
          ) : null}
        </div>
      ))}
      {isAdmin ? (
        <div className="flex justify-between gap-2">
          <Button onClick={() => setRows((r) => [...r, { key: "tvl" }])}>{t("metrics.add")}</Button>
          <AsyncButton
            onClick={async () => {
              const r = await attempt(() => api(`/projects/${project.id}`, { method: "PATCH", body: { metrics: rows } }))
              if (!r) throw new Error("failed")
              toast(t("metrics.saved"), { type: "success" })
              onSaved()
            }}
          >
            {t("common.save")}
          </AsyncButton>
        </div>
      ) : null}
    </Card>
  )
}
