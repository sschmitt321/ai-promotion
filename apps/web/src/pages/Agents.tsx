import * as React from "react"

import { Button, Card, Dialog, StatusBadge, TextField } from "@/components/gaps/primitives"
import { LoadError, PageHeader } from "@/components/page"
import { AsyncButton } from "@/components/ui/async-button"
import { CopyButton } from "@/components/ui/copy-button"
import { toast } from "@/components/ui/toast-stack"
import { api, type ApiToken, type Project } from "@/lib/api"
import { formatTime, useLoad } from "@/lib/hooks"
import { useI18n } from "@/i18n"

/** Personal access tokens and connection steps for local agents (MCP). */
export function AgentsPage({ projects }: { projects: Project[] }) {
  const { t } = useI18n()
  const tokens = useLoad(() => api<ApiToken[]>("/tokens"), [])
  const [creating, setCreating] = React.useState(false)
  const [fresh, setFresh] = React.useState<string | null>(null)
  const url = `${location.origin}/mcp`
  const name = (id: string) => projects.find((p) => p.id === id)?.name ?? id.slice(0, 8)
  // Cloudflare Access service token: lets the agent through Access without opening /mcp to everyone.
  // Typed here only to fill the snippets; never sent to the server.
  const [cfId, setCfId] = React.useState("")
  const [cfSecret, setCfSecret] = React.useState("")
  const bearer = `Bearer ${fresh ?? "aip_..."}`
  const accessHeaders = cfId || cfSecret ? [`CF-Access-Client-Id: ${cfId || "<client id>"}`, `CF-Access-Client-Secret: ${cfSecret || "<client secret>"}`] : []
  const desktop = JSON.stringify(
    {
      mcpServers: {
        "ai-promotion": {
          command: "npx",
          args: [
            "-y",
            "mcp-remote",
            url,
            "--header",
            "Authorization:${AI_PROMOTION_AUTH}",
            ...(accessHeaders.length ? ["--header", "CF-Access-Client-Id:${CF_ACCESS_CLIENT_ID}", "--header", "CF-Access-Client-Secret:${CF_ACCESS_CLIENT_SECRET}"] : []),
          ],
          env: {
            AI_PROMOTION_AUTH: bearer,
            ...(accessHeaders.length ? { CF_ACCESS_CLIENT_ID: cfId || "<client id>", CF_ACCESS_CLIENT_SECRET: cfSecret || "<client secret>" } : {}),
          },
        },
      },
    },
    null,
    2,
  )
  const code = [`claude mcp add --transport http ai-promotion ${url}`, `Authorization: ${bearer}`, ...accessHeaders].map((h, i) => (i === 0 ? h : `--header "${h}"`)).join(" \\\n  ")

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 p-6">
      <PageHeader
        title={t("agents.title")}
        subtitle={t("agents.subtitle")}
        actions={
          <Button variant="primary" onClick={() => setCreating(true)}>
            {t("agents.new")}
          </Button>
        }
      />
      {tokens.error ? <LoadError error={tokens.error} onRetry={tokens.reload} /> : null}

      {fresh ? (
        <Card className="flex flex-col gap-3 border-primary">
          <h2 className="font-semibold">{t("agents.copyNow")}</h2>
          <div className="flex items-center gap-2">
            <code className="flex-1 overflow-x-auto rounded-lg bg-muted px-3 py-2 font-mono text-xs">{fresh}</code>
            <CopyButton value={fresh} />
          </div>
          <p className="text-xs text-muted-foreground">{t("agents.copyNowDesc")}</p>
        </Card>
      ) : null}

      <Card className="flex flex-col gap-4">
        <h2 className="font-semibold">{t("agents.tokens")}</h2>
        {tokens.data?.length === 0 ? <p className="text-sm text-muted-foreground">{t("agents.none")}</p> : null}
        <ul className="flex flex-col divide-y">
          {tokens.data?.map((tk) => (
            <li key={tk.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="font-medium">{tk.name}</span>
                <span className="text-xs text-muted-foreground">
                  <code>{tk.prefix}…</code> · {tk.projectIds ? tk.projectIds.map(name).join(", ") : t("agents.allProjects")} · {t("agents.lastUsed")} {formatTime(tk.lastUsedAt)}
                </span>
              </div>
              <StatusBadge tone={tk.allowApprovals ? "warning" : "neutral"}>{tk.allowApprovals ? t("agents.canApprove") : t("agents.noApprove")}</StatusBadge>
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  try {
                    await api(`/tokens/${tk.id}`, { method: "DELETE" })
                    toast(t("agents.revoked"), { type: "success" })
                    tokens.reload()
                  } catch (e) {
                    toast((e as Error).message, { type: "error" })
                  }
                }}
              >
                {t("agents.revoke")}
              </Button>
            </li>
          ))}
        </ul>
      </Card>

      <Card className="flex flex-col gap-4">
        <h2 className="font-semibold">{t("agents.connect")}</h2>
        <div className="flex flex-col gap-2">
          <p className="text-xs text-muted-foreground">{t("agents.accessDesc")}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField label="CF-Access-Client-Id" autoComplete="off" value={cfId} onChange={(e) => setCfId(e.target.value.trim())} />
            <TextField label="CF-Access-Client-Secret" type="password" autoComplete="off" value={cfSecret} onChange={(e) => setCfSecret(e.target.value.trim())} />
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">Claude Code</h3>
          <div className="flex items-start gap-2">
            <pre className="flex-1 overflow-x-auto rounded-lg bg-muted p-3 font-mono text-xs">{code}</pre>
            <CopyButton value={code} />
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">Claude Desktop</h3>
          <p className="text-xs text-muted-foreground">{t("agents.desktopDesc")}</p>
          <div className="flex items-start gap-2">
            <pre className="flex-1 overflow-x-auto rounded-lg bg-muted p-3 font-mono text-xs">{desktop}</pre>
            <CopyButton value={desktop} />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">{t("agents.what")}</p>
      </Card>

      <NewTokenDialog
        open={creating}
        projects={projects}
        onClose={() => setCreating(false)}
        onCreated={(token) => {
          setCreating(false)
          setFresh(token)
          tokens.reload()
        }}
      />
    </div>
  )
}

function NewTokenDialog({ open, projects, onClose, onCreated }: { open: boolean; projects: Project[]; onClose: () => void; onCreated: (token: string) => void }) {
  const { t } = useI18n()
  const [name, setName] = React.useState("")
  const [scope, setScope] = React.useState<string[]>([])
  const [approvals, setApprovals] = React.useState(false)
  return (
    <Dialog open={open} onClose={onClose} title={t("agents.new")} description={t("agents.newDesc")}>
      <div className="flex flex-col gap-4">
        <TextField label={t("agents.name")} placeholder="Claude Desktop on MacBook" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">{t("agents.projects")}</legend>
          <p className="text-xs text-muted-foreground">{t("agents.projectsDesc")}</p>
          {projects.map((p) => (
            <label key={p.id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={scope.includes(p.id)}
                onChange={(e) => setScope((s) => (e.target.checked ? [...s, p.id] : s.filter((x) => x !== p.id)))}
              />
              {p.name}
            </label>
          ))}
        </fieldset>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={approvals} onChange={(e) => setApprovals(e.target.checked)} />
          <span>
            {t("agents.allowApprovals")}
            <span className="block text-xs text-muted-foreground">{t("agents.allowApprovalsDesc")}</span>
          </span>
        </label>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <AsyncButton
            disabled={!name.trim()}
            onClick={async () => {
              try {
                const r = await api<ApiToken & { token: string }>("/tokens", { method: "POST", body: { name: name.trim(), projectIds: scope.length ? scope : null, allowApprovals: approvals } })
                setName("")
                setScope([])
                setApprovals(false)
                onCreated(r.token)
              } catch (e) {
                toast((e as Error).message, { type: "error" })
                throw e
              }
            }}
          >
            {t("agents.create")}
          </AsyncButton>
        </div>
      </div>
    </Dialog>
  )
}
