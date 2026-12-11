import * as React from "react"

import { Button, Dialog, EmptyState, TextArea, TextField } from "@/components/gaps/primitives"
import { LoadError, PageHeader } from "@/components/page"
import { FactStatusBadge } from "@/components/status"
import { AsyncButton } from "@/components/ui/async-button"
import { DataTable, type Column } from "@/components/ui/data-table"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { toast } from "@/components/ui/toast-stack"
import { api, type Fact, type FactStatus } from "@/lib/api"
import { formatDate, useLoad } from "@/lib/hooks"
import { useI18n } from "@/i18n"

type Filter = "all" | FactStatus

export function FactsPage({ projectId }: { projectId: string }) {
  const { t, locale } = useI18n()
  const [filter, setFilter] = React.useState<Filter>("pending")
  const { data, error, loading, reload } = useLoad(() => api<Fact[]>(`/projects/${projectId}/facts`), [projectId])
  const [dialog, setDialog] = React.useState<null | { kind: "add" } | { kind: "import" } | { kind: "edit"; fact: Fact } | { kind: "invalidate"; fact: Fact }>(null)

  const rows = (data ?? []).filter((f) => filter === "all" || f.status === filter)
  const counts = (s: FactStatus) => (data ?? []).filter((f) => f.status === s).length

  async function verify(f: Fact) {
    try {
      await api(`/projects/${projectId}/facts/${f.id}/verify`, { method: "POST" })
      toast(t("facts.verified.toast", { n: f.seq }), { type: "success" })
      reload()
    } catch (e) {
      toast((e as Error).message, { type: "error" })
    }
  }

  const columns: Column<Fact>[] = [
    { id: "seq", header: "#", cell: (f) => <span className="font-mono text-xs text-muted-foreground">F-{f.seq}</span>, sortValue: (f) => f.seq, className: "w-16" },
    {
      id: "statement",
      header: t("facts.statement"),
      cell: (f) => (
        <div className="flex max-w-xl flex-col gap-0.5">
          <span className="whitespace-normal">{f.statement}</span>
          {f.sourceUrl ? (
            <a href={f.sourceUrl} target="_blank" rel="noreferrer" className="truncate text-xs text-primary hover:underline" onClick={(e) => e.stopPropagation()}>
              {f.sourceUrl}
            </a>
          ) : null}
        </div>
      ),
    },
    { id: "category", header: t("facts.category"), cell: (f) => f.category ?? "—", sortValue: (f) => f.category ?? "", hideBelow: "md" },
    { id: "status", header: t("facts.status"), cell: (f) => <FactStatusBadge status={f.status} />, sortValue: (f) => f.status },
    { id: "verifiedBy", header: t("facts.verifiedBy"), cell: (f) => f.verifiedBy ?? "—", hideBelow: "lg" },
    { id: "expires", header: t("facts.expires"), cell: (f) => formatDate(f.expiresAt, locale), sortValue: (f) => f.expiresAt ?? 0, hideBelow: "lg" },
    { id: "citations", header: t("facts.citations"), cell: (f) => f.citationCount, sortValue: (f) => f.citationCount, align: "end", hideBelow: "md" },
    {
      id: "actions",
      header: t("facts.actions"),
      cell: (f) => (
        <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
          {f.status === "pending" ? (
            <Button size="sm" variant="primary" onClick={() => verify(f)}>
              {t("facts.verify")}
            </Button>
          ) : null}
          {f.status !== "expired" ? (
            <>
              <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: "edit", fact: f })}>
                {t("facts.edit")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: "invalidate", fact: f })}>
                {t("facts.invalidate")}
              </Button>
            </>
          ) : null}
        </div>
      ),
      align: "end",
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t("facts.title")}
        subtitle={t("facts.subtitle")}
        actions={
          <>
            <Button onClick={() => setDialog({ kind: "add" })}>{t("facts.add")}</Button>
            <Button variant="primary" onClick={() => setDialog({ kind: "import" })}>
              {t("facts.import")}
            </Button>
          </>
        }
      />
      <SegmentedControl
        aria-label={t("facts.status")}
        className="self-start"
        value={filter}
        onValueChange={(v) => setFilter(v as Filter)}
        options={[
          { value: "pending", label: `${t("facts.pending")} ${counts("pending")}` },
          { value: "verified", label: `${t("facts.verified")} ${counts("verified")}` },
          { value: "expired", label: `${t("facts.expired")} ${counts("expired")}` },
          { value: "all", label: t("facts.all") },
        ]}
      />
      {error ? <LoadError error={error} onRetry={reload} /> : null}
      {data && data.length === 0 ? (
        <EmptyState
          title={t("facts.empty")}
          description={t("facts.emptyDesc")}
          action={
            <Button variant="primary" onClick={() => setDialog({ kind: "import" })}>
              {t("facts.import")}
            </Button>
          }
        />
      ) : (
        <DataTable
          caption={t("facts.title")}
          columns={columns}
          rows={rows}
          getRowId={(f) => f.id}
          loading={loading && !data}
          defaultSort={{ id: "seq", direction: "desc" }}
          pageSize={50}
          locale={locale === "zh" ? "zh-CN" : "en-US"}
          empty={t("facts.emptyFiltered")}
        />
      )}

      <FactDialog
        projectId={projectId}
        open={dialog?.kind === "add" || dialog?.kind === "edit"}
        fact={dialog?.kind === "edit" ? dialog.fact : undefined}
        onClose={() => setDialog(null)}
        onSaved={() => {
          setDialog(null)
          reload()
        }}
      />
      <ImportDialog
        projectId={projectId}
        open={dialog?.kind === "import"}
        onClose={() => setDialog(null)}
        onImported={(n) => {
          setDialog(null)
          setFilter("pending")
          toast(t("facts.importDone", { n }), { type: "success" })
          reload()
        }}
      />
      <InvalidateDialog
        projectId={projectId}
        fact={dialog?.kind === "invalidate" ? dialog.fact : undefined}
        onClose={() => setDialog(null)}
        onDone={() => {
          setDialog(null)
          reload()
        }}
      />
    </div>
  )
}

function toDateInput(ms: number | null | undefined) {
  return ms ? new Date(ms).toISOString().slice(0, 10) : ""
}

function FactDialog({ projectId, open, fact, onClose, onSaved }: { projectId: string; open: boolean; fact?: Fact; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n()
  return (
    <Dialog open={open} onClose={onClose} title={fact ? `${t("facts.edit")} F-${fact.seq}` : t("facts.add")}>
      <form
        key={fact?.id ?? "new"}
        className="flex flex-col gap-4"
        onSubmit={async (e) => {
          e.preventDefault()
          const f = new FormData(e.currentTarget)
          const expires = String(f.get("expiresAt") || "")
          const body = {
            statement: String(f.get("statement")),
            category: String(f.get("category") || "") || null,
            sourceUrl: String(f.get("sourceUrl") || "") || null,
            expiresAt: expires ? new Date(`${expires}T23:59:59`).getTime() : null,
          }
          try {
            if (fact) await api(`/projects/${projectId}/facts/${fact.id}`, { method: "PATCH", body })
            else await api(`/projects/${projectId}/facts`, { method: "POST", body: { ...body, verify: f.get("verify") === "on" } })
            onSaved()
          } catch (err) {
            toast((err as Error).message, { type: "error" })
          }
        }}
      >
        <TextArea name="statement" label={t("facts.statement")} required defaultValue={fact?.statement} autoFocus />
        <div className="grid grid-cols-2 gap-3">
          <TextField name="category" label={t("facts.category")} defaultValue={fact?.category ?? ""} />
          <TextField name="expiresAt" type="date" label={t("facts.expires")} defaultValue={toDateInput(fact?.expiresAt)} />
        </div>
        <TextField name="sourceUrl" type="url" label={t("facts.source")} defaultValue={fact?.sourceUrl ?? ""} placeholder="https://" />
        {!fact ? (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="verify" className="size-4 accent-primary" />
            {t("facts.verifyNow")}
          </label>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" variant="primary">
            {t("common.save")}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

function ImportDialog({ projectId, open, onClose, onImported }: { projectId: string; open: boolean; onClose: () => void; onImported: (n: number) => void }) {
  const { t } = useI18n()
  const [text, setText] = React.useState("")
  return (
    <Dialog open={open} onClose={onClose} title={t("facts.importTitle")} description={t("facts.importDesc")}>
      <TextArea label={t("facts.importText")} value={text} onChange={(e) => setText(e.target.value)} className="min-h-64 font-mono text-xs" />
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <AsyncButton
          disabled={!text.trim()}
          pendingLabel={t("facts.importRunning")}
          onClick={async () => {
            try {
              const rows = await api<Fact[]>(`/projects/${projectId}/facts/import`, { method: "POST", body: { text } })
              setText("")
              onImported(rows.length)
            } catch (err) {
              toast((err as Error).message, { type: "error" })
              throw err
            }
          }}
        >
          {t("facts.importRun")}
        </AsyncButton>
      </div>
    </Dialog>
  )
}

function InvalidateDialog({ projectId, fact, onClose, onDone }: { projectId: string; fact?: Fact; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n()
  const [reason, setReason] = React.useState("")
  return (
    <Dialog open={!!fact} onClose={onClose} title={t("facts.invalidateTitle")} description={t("facts.invalidateDesc")}>
      {fact ? <p className="rounded-lg bg-muted px-3 py-2 text-sm">{fact.statement}</p> : null}
      <TextField label={t("facts.reason")} value={reason} onChange={(e) => setReason(e.target.value)} required />
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button
          variant="destructive"
          disabled={!reason.trim()}
          onClick={async () => {
            if (!fact) return
            try {
              const res = await api<{ affectedDrafts: string[] }>(`/projects/${projectId}/facts/${fact.id}/invalidate`, { method: "POST", body: { reason } })
              toast(t("facts.invalidated.toast", { n: fact.seq }), {
                type: "success",
                description: res.affectedDrafts.length ? t("facts.affected", { n: res.affectedDrafts.length }) : undefined,
              })
              setReason("")
              onDone()
            } catch (err) {
              toast((err as Error).message, { type: "error" })
            }
          }}
        >
          {t("facts.invalidate")}
        </Button>
      </div>
    </Dialog>
  )
}
