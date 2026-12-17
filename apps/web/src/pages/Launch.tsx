import * as React from "react"

import { Button, Card, EmptyState, SelectField, StatusBadge, TextArea, TextField, type BadgeTone } from "@/components/gaps/primitives"
import { LoadError, PageHeader } from "@/components/page"
import { AsyncButton } from "@/components/ui/async-button"
import { CopyButton } from "@/components/ui/copy-button"
import { toast } from "@/components/ui/toast-stack"
import { api, type LaunchKit, type LaunchPost } from "@/lib/api"
import { formatTime, useLoad } from "@/lib/hooks"
import { attempt } from "@/lib/run"
import { cn } from "@/lib/utils"
import { useI18n, type MessageKey } from "@/i18n"

const STATUS_TONE: Record<LaunchKit["status"], BadgeTone> = { draft: "neutral", generating: "info", ready: "success", failed: "danger" }
const LANGUAGES = [
  { value: "en", label: "English" },
  { value: "zh-CN", label: "Chinese (Simplified)" },
  { value: "ja", label: "Japanese" },
  { value: "es", label: "Spanish" },
  { value: "de", label: "German" },
  { value: "fr", label: "French" },
]

/** Same weighting X uses: CJK characters count 2, every URL counts 23. */
const CJK = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/u
export function xLength(text: string) {
  let n = 0
  const rest = text.replace(/https?:\/\/[^\s)]+/g, () => {
    n += 23
    return ""
  })
  for (const ch of rest) n += CJK.test(ch) ? 2 : 1
  return n
}

function postLabel(p: LaunchPost) {
  return p.platform === "hn" ? "Show HN" : p.platform === "x" ? "X thread" : `r/${p.target}`
}

/** Everything in a post as one block of text, for pasting into notes or another tool. */
function postText(p: LaunchPost) {
  if (p.platform === "x") return p.parts.map((x, i) => `${i + 1}/ ${x.text}${x.media ? `\n[attach: ${x.media}]` : ""}`).join("\n\n")
  return [p.title, p.url, p.body, p.commentPoints.length ? `First comment points:\n${p.commentPoints.map((c) => `- ${c}`).join("\n")}` : null]
    .filter(Boolean)
    .join("\n\n")
}

export function LaunchPage({ projectId, kitId, onSelect }: { projectId: string; kitId: string | null; onSelect: (id: string | null) => void }) {
  const { t } = useI18n()
  const { data, error, loading, reload } = useLoad(() => api<LaunchKit[]>(`/projects/${projectId}/launch-kits`), [projectId])
  const [editing, setEditing] = React.useState<LaunchKit | "new" | null>(null)

  const kits = data ?? []
  const kit = kits.find((k) => k.id === kitId) ?? kits[0]

  function replace(next: LaunchKit) {
    reload()
    onSelect(next.id)
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t("launch.title")}
        subtitle={t("launch.subtitle")}
        actions={
          <Button variant="primary" onClick={() => setEditing("new")}>
            {t("launch.new")}
          </Button>
        }
      />
      {error ? <LoadError error={error} onRetry={reload} /> : null}
      {loading && !data ? <p className="text-sm text-muted-foreground">{t("common.loading")}</p> : null}

      {kits.length > 1 && editing === null ? (
        <nav aria-label={t("launch.kits")} className="flex flex-wrap gap-2">
          {kits.map((k) => (
            <button
              key={k.id}
              type="button"
              onClick={() => onSelect(k.id)}
              aria-current={k.id === kit?.id ? "page" : undefined}
              className={cn(
                "rounded-full border px-3 py-1 text-sm transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                k.id === kit?.id ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-muted",
              )}
            >
              {k.name}
            </button>
          ))}
        </nav>
      ) : null}

      {editing !== null ? (
        <KitForm
          projectId={projectId}
          kit={editing && editing !== "new" ? editing : undefined}
          onCancel={() => setEditing(null)}
          onSaved={(k) => {
            setEditing(null)
            replace(k)
          }}
        />
      ) : data && kits.length === 0 ? (
        <EmptyState
          title={t("launch.empty")}
          description={t("launch.emptyDesc")}
          action={
            <Button variant="primary" onClick={() => setEditing("new")}>
              {t("launch.new")}
            </Button>
          }
        />
      ) : kit ? (
        <KitView projectId={projectId} kit={kit} onEdit={() => setEditing(kit)} onChanged={replace} onDeleted={() => { reload(); onSelect(null) }} />
      ) : null}
    </div>
  )
}

// ---------- the material form ----------

function parseLinks(text: string) {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const m = l.match(/(https?:\/\/\S+)/)
      if (!m) return null
      const label = l.replace(m[1]!, "").replace(/[:\-–|]\s*$/, "").trim()
      let fallback = m[1]!
      try {
        fallback = new URL(m[1]!).hostname
      } catch {
        // keep the URL as its own label
      }
      return { label: label || fallback, url: m[1]! }
    })
    .filter((x): x is { label: string; url: string } => !!x)
}

function parseMedia(text: string) {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [name, ...note] = l.split(/\s+-\s+/)
      return { name: name!.trim(), note: note.join(" - ").trim() || null }
    })
}

function KitForm({ projectId, kit, onCancel, onSaved }: { projectId: string; kit?: LaunchKit; onCancel: () => void; onSaved: (k: LaunchKit) => void }) {
  const { t } = useI18n()
  const [material, setMaterial] = React.useState(kit?.material ?? "")
  const [media, setMedia] = React.useState((kit?.media ?? []).map((m) => (m.note ? `${m.name} - ${m.note}` : m.name)).join("\n"))
  const [hn, setHn] = React.useState(kit?.platforms.hn ?? true)
  const [x, setX] = React.useState(kit?.platforms.x ?? true)
  const [saving, setSaving] = React.useState(false)

  async function addTextFiles(files: FileList | null) {
    if (!files?.length) return
    const parts: string[] = []
    for (const f of Array.from(files)) parts.push(`--- ${f.name} ---\n${(await f.text()).trim()}`)
    setMaterial((m) => [m.trim(), ...parts].filter(Boolean).join("\n\n"))
    toast(t("launch.filesAdded", { n: files.length }), { type: "success" })
  }

  function addMediaNames(files: FileList | null) {
    if (!files?.length) return
    const names = Array.from(files).map((f) => f.name)
    setMedia((m) => [m.trim(), ...names].filter(Boolean).join("\n"))
  }

  return (
    <Card>
      <form
        className="flex flex-col gap-5"
        onSubmit={async (e) => {
          e.preventDefault()
          const f = new FormData(e.currentTarget)
          const body = {
            name: String(f.get("name")).trim(),
            url: String(f.get("url") || "").trim() || null,
            language: String(f.get("language") || "en"),
            material,
            links: parseLinks(String(f.get("links") || "")),
            media: parseMedia(media),
            platforms: {
              hn,
              x,
              subreddits: String(f.get("subreddits") || "")
                .split(/[,\s]+/)
                .map((s) => s.trim())
                .filter(Boolean),
            },
            notes: String(f.get("notes") || "").trim() || null,
            useFacts: f.get("useFacts") === "on",
          }
          setSaving(true)
          const saved = await attempt(
            () =>
              kit
                ? api<LaunchKit>(`/projects/${projectId}/launch-kits/${kit.id}`, { method: "PATCH", body })
                : api<LaunchKit>(`/projects/${projectId}/launch-kits`, { method: "POST", body }),
            kit ? t("launch.saved") : t("launch.created"),
          )
          setSaving(false)
          if (saved) onSaved(saved)
        }}
      >
        <h2 className="text-base font-semibold">{kit ? t("launch.edit") : t("launch.new")}</h2>
        <div className="grid gap-4 md:grid-cols-2">
          <TextField name="name" label={t("launch.name")} required defaultValue={kit?.name} placeholder={t("launch.namePlaceholder")} autoFocus />
          <TextField name="url" type="url" label={t("launch.url")} hint={t("launch.urlHint")} defaultValue={kit?.url ?? ""} placeholder="https://" />
        </div>
        <TextArea
          name="links"
          label={t("launch.links")}
          hint={t("launch.linksHint")}
          defaultValue={(kit?.links ?? []).map((l) => `${l.label} ${l.url}`).join("\n")}
          className="min-h-20 font-mono text-xs"
        />
        <div className="flex flex-col gap-2">
          <TextArea
            label={t("launch.material")}
            hint={t("launch.materialHint")}
            value={material}
            onChange={(e) => setMaterial(e.target.value)}
            className="min-h-56 font-mono text-xs"
          />
          <FilePick label={t("launch.addFiles")} accept=".md,.markdown,.txt,.mdx,.json,.csv,.html,.yml,.yaml" onFiles={addTextFiles} />
        </div>
        <div className="flex flex-col gap-2">
          <TextArea label={t("launch.media")} hint={t("launch.mediaHint")} value={media} onChange={(e) => setMedia(e.target.value)} className="min-h-20 font-mono text-xs" />
          <FilePick label={t("launch.pickMedia")} accept="video/*,image/*,.gif" onFiles={addMediaNames} />
        </div>
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-2 text-sm font-medium">{t("launch.platforms")}</legend>
          <div className="flex flex-wrap gap-5 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={hn} onChange={(e) => setHn(e.target.checked)} className="size-4 accent-primary" />
              {t("launch.hn")}
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={x} onChange={(e) => setX(e.target.checked)} className="size-4 accent-primary" />
              {t("launch.x")}
            </label>
          </div>
          <TextField
            name="subreddits"
            label={t("launch.subreddits")}
            hint={t("launch.subredditsHint")}
            defaultValue={(kit?.platforms.subreddits ?? []).join(", ")}
            placeholder="webdev, reactjs"
          />
        </fieldset>
        <div className="grid gap-4 md:grid-cols-[1fr_14rem]">
          <TextArea name="notes" label={t("launch.notes")} hint={t("launch.notesHint")} defaultValue={kit?.notes ?? ""} className="min-h-20" />
          <SelectField name="language" label={t("launch.language")} options={LANGUAGES} defaultValue={kit?.language ?? "en"} />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="useFacts" defaultChecked={kit?.useFacts ?? true} className="size-4 accent-primary" />
          {t("launch.useFacts")}
        </label>
        <div className="flex justify-end gap-2">
          <Button onClick={onCancel}>{t("common.cancel")}</Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {t("common.save")}
          </Button>
        </div>
      </form>
    </Card>
  )
}

function FilePick({ label, accept, onFiles }: { label: string; accept: string; onFiles: (f: FileList | null) => void }) {
  const ref = React.useRef<HTMLInputElement>(null)
  return (
    <div>
      <Button size="sm" onClick={() => ref.current?.click()}>
        {label}
      </Button>
      <input
        ref={ref}
        type="file"
        multiple
        accept={accept}
        className="sr-only"
        tabIndex={-1}
        onChange={(e) => {
          onFiles(e.target.files)
          e.target.value = ""
        }}
      />
    </div>
  )
}

// ---------- the generated kit ----------

function KitView({
  projectId,
  kit,
  onEdit,
  onChanged,
  onDeleted,
}: {
  projectId: string
  kit: LaunchKit
  onEdit: () => void
  onChanged: (k: LaunchKit) => void
  onDeleted: () => void
}) {
  const { t, locale } = useI18n()
  const [instruction, setInstruction] = React.useState("")
  const base = `/projects/${projectId}/launch-kits/${kit.id}`
  const posted = kit.posts.filter((p) => p.postedAt).length
  const platforms = [kit.platforms.hn ? "Show HN" : null, kit.platforms.x ? "X" : null, ...kit.platforms.subreddits.map((s) => `r/${s}`)].filter(Boolean).join(" · ")

  async function generate() {
    try {
      const next = await api<LaunchKit>(`${base}/generate`, { method: "POST", body: { instruction: instruction.trim() || null } })
      toast(t("launch.generated"), { type: "success" })
      setInstruction("")
      onChanged(next)
    } catch (e) {
      toast((e as Error).message, { type: "error" })
      onChanged(kit)
      throw e
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <Card className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold">{kit.name}</h2>
              <StatusBadge tone={STATUS_TONE[kit.status]}>{t(`launch.status.${kit.status}` as MessageKey)}</StatusBadge>
              {kit.posts.length ? <span className="text-xs text-muted-foreground">{t("launch.progress", { done: posted, total: kit.posts.length })}</span> : null}
            </div>
            <p className="text-sm text-muted-foreground">
              {platforms}
              {kit.url ? (
                <>
                  {" · "}
                  <a href={kit.url} target="_blank" rel="noreferrer" className="text-primary hover:underline">
                    {kit.url}
                  </a>
                </>
              ) : null}
              {kit.media.length ? ` · ${kit.media.map((m) => m.name).join(", ")}` : null}
            </p>
          </div>
          <div className="flex gap-2">
            <Button size="sm" onClick={onEdit}>
              {t("launch.edit")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={async () => {
                if (!window.confirm(t("launch.deleteConfirm"))) return
                if (await attempt(() => api(base, { method: "DELETE" }), t("launch.deleted"))) onDeleted()
              }}
            >
              {t("launch.delete")}
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-64 flex-1">
            <TextField label={t("launch.instruction")} value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder={t("launch.instructionPlaceholder")} />
          </div>
          <AsyncButton onClick={generate} pendingLabel={t("launch.generating")}>
            {kit.posts.length ? t("launch.regenerate") : t("launch.generate")}
          </AsyncButton>
        </div>
        {kit.status === "failed" && kit.lastError ? (
          <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
            {t("launch.failed", { error: kit.lastError })}
          </p>
        ) : null}
      </Card>

      {kit.posts.length === 0 ? (
        <EmptyState title={t("launch.noPosts")} description={t("launch.noPostsDesc")} />
      ) : (
        <>
          {kit.schedule.length ? (
            <Card className="flex flex-col gap-3">
              <h3 className="text-sm font-semibold">{t("launch.schedule")}</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="text-xs text-muted-foreground">
                    <tr>
                      <th className="py-1.5 pr-4 font-medium">{t("launch.when")}</th>
                      <th className="py-1.5 pr-4 font-medium">{t("launch.where")}</th>
                      <th className="py-1.5 font-medium">{t("launch.why")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {kit.schedule.map((s, i) => {
                      const post = kit.posts.find((p) => p.id === s.postId)
                      return (
                        <tr key={i} className="border-t align-top">
                          <td className="py-2 pr-4 whitespace-nowrap">{s.when}</td>
                          <td className="py-2 pr-4 whitespace-nowrap">
                            {post ? (
                              <a
                                href={`#post-${post.id}`}
                                className="text-primary hover:underline"
                                onClick={(e) => {
                                  e.preventDefault()
                                  document.getElementById(`post-${post.id}`)?.scrollIntoView({ behavior: "smooth", block: "start" })
                                }}
                              >
                                {s.label}
                              </a>
                            ) : (
                              s.label
                            )}
                            {post?.postedAt ? " ✓" : ""}
                          </td>
                          <td className="py-2 text-muted-foreground">{s.note}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          ) : null}
          {kit.posts.map((p) => (
            <PostCard key={p.id} post={p} base={base} locale={locale} onChanged={onChanged} />
          ))}
          {kit.generatedAt ? <p className="text-xs text-muted-foreground">{formatTime(kit.generatedAt, locale)}</p> : null}
        </>
      )}
    </div>
  )
}

function Row({ label, value, copyLabel, mono }: { label: string; value: string; copyLabel: string; mono?: boolean }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <div className="flex items-start gap-2 rounded-lg bg-muted/60 px-3 py-2">
        <p className={cn("flex-1 text-sm break-words whitespace-pre-wrap", mono && "font-mono text-xs")}>{value}</p>
        <CopyButton value={value} aria-label={copyLabel} className="-my-1" />
      </div>
    </div>
  )
}

function MediaChip({ name }: { name: string }) {
  const { t } = useI18n()
  return <span className="inline-flex items-center rounded-full bg-accent px-2 py-0.5 text-xs text-accent-foreground">{t("launch.attach", { name })}</span>
}

function PostCard({ post, base, locale, onChanged }: { post: LaunchPost; base: string; locale: string; onChanged: (k: LaunchKit) => void }) {
  const { t } = useI18n()
  const [editing, setEditing] = React.useState(false)
  const path = `${base}/posts/${post.id}`

  async function patch(body: Record<string, unknown>, success?: string) {
    const next = await attempt(() => api<LaunchKit>(path, { method: "PATCH", body }), success)
    if (next) onChanged(next)
    return next
  }

  const hint =
    post.platform === "hn" ? t("launch.commentHint") : post.platform === "x" ? t("launch.threadHint") : post.url ? t("launch.linkPostHint") : t("launch.textPostHint")

  return (
    <Card id={`post-${post.id}`} className={cn("flex scroll-mt-20 flex-col gap-4", post.postedAt && "opacity-80")}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h3 className="text-base font-semibold">{postLabel(post)}</h3>
          {post.postedAt ? <StatusBadge tone="success">{t("launch.posted", { when: formatTime(post.postedAt, locale) })}</StatusBadge> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <CopyButton value={postText(post)} label={t("launch.copyAll")} />
          <Button size="sm" variant="ghost" onClick={() => setEditing((v) => !v)}>
            {t("launch.editPost")}
          </Button>
          {post.postedAt ? (
            <Button size="sm" variant="ghost" onClick={() => patch({ posted: false })}>
              {t("launch.unmark")}
            </Button>
          ) : (
            <Button size="sm" onClick={() => patch({ posted: true })}>
              {t("launch.markPosted")}
            </Button>
          )}
          <a
            href={post.submitUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-8 items-center rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground shadow-xs hover:opacity-90 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            {post.platform === "x" ? t("launch.openX") : t("launch.open")} ↗
          </a>
        </div>
      </div>

      {editing ? (
        <PostEditor post={post} onCancel={() => setEditing(false)} onSave={async (body) => (await patch(body, t("launch.postSaved"))) && setEditing(false)} />
      ) : (
        <>
          {post.title ? <Row label={t("launch.postTitle")} value={post.title} copyLabel={t("launch.copyTitle")} /> : null}
          {post.url ? <Row label={t("launch.postUrl")} value={post.url} copyLabel={t("launch.copyUrl")} mono /> : null}
          {post.platform === "x" ? (
            <ol className="flex flex-col gap-3">
              {post.parts.map((part, i) => {
                const n = xLength(part.text)
                return (
                  <li key={i} className="flex flex-col gap-1">
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span className="font-medium">{t("launch.part", { n: i + 1 })}</span>
                      <span className={cn(n > 280 && "font-medium text-destructive")} title={n > 280 ? t("launch.tooLong") : undefined}>
                        {t("launch.chars", { n })}
                      </span>
                      {part.media ? <MediaChip name={part.media} /> : null}
                    </div>
                    <div className="flex items-start gap-2 rounded-lg bg-muted/60 px-3 py-2">
                      <p className="flex-1 text-sm break-words whitespace-pre-wrap">{part.text}</p>
                      <CopyButton value={part.text} aria-label={t("launch.copy")} className="-my-1" />
                    </div>
                  </li>
                )
              })}
            </ol>
          ) : null}
          {post.body ? <Row label={t("launch.postBody")} value={post.body} copyLabel={t("launch.copyBody")} /> : null}
          {post.platform !== "x" && post.media.length ? (
            <div className="flex flex-wrap gap-1.5">
              {post.media.map((m) => (
                <MediaChip key={m} name={m} />
              ))}
            </div>
          ) : null}
          {post.commentPoints.length ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">{t("launch.commentPoints")}</span>
              <ul className="list-disc space-y-1 pl-5 text-sm">
                {post.commentPoints.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      )}

      <p className="text-xs text-muted-foreground">{hint}</p>
      {post.notes.length ? (
        <div className="flex flex-col gap-1.5 rounded-lg border border-dashed px-3 py-2">
          <span className="text-xs font-medium">{t("launch.check")}</span>
          <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
            {post.notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {post.postedAt ? (
        <TextField
          key={post.postedUrl ?? ""}
          label={t("launch.postedUrl")}
          type="url"
          placeholder="https://"
          defaultValue={post.postedUrl ?? ""}
          onBlur={(e) => {
            const v = e.target.value.trim() || null
            if (v !== post.postedUrl && (!v || e.target.validity.valid)) void patch({ postedUrl: v })
          }}
        />
      ) : null}
    </Card>
  )
}

function PostEditor({ post, onCancel, onSave }: { post: LaunchPost; onCancel: () => void; onSave: (body: Record<string, unknown>) => Promise<unknown> }) {
  const { t } = useI18n()
  const [title, setTitle] = React.useState(post.title ?? "")
  const [url, setUrl] = React.useState(post.url ?? "")
  const [body, setBody] = React.useState(post.body ?? "")
  const [parts, setParts] = React.useState(post.parts)
  return (
    <div className="flex flex-col gap-3">
      {post.platform !== "x" ? <TextField label={t("launch.postTitle")} value={title} onChange={(e) => setTitle(e.target.value)} /> : null}
      {(post.platform === "hn" || post.url !== null) ? <TextField label={t("launch.postUrl")} type="url" value={url} onChange={(e) => setUrl(e.target.value)} /> : null}
      {post.platform === "x"
        ? parts.map((p, i) => (
            <TextArea
              key={i}
              label={`${t("launch.part", { n: i + 1 })} · ${t("launch.chars", { n: xLength(p.text) })}`}
              value={p.text}
              onChange={(e) => setParts(parts.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))}
              className="min-h-20"
            />
          ))
        : null}
      {post.platform === "reddit" ? <TextArea label={t("launch.postBody")} value={body} onChange={(e) => setBody(e.target.value)} className="min-h-40" /> : null}
      <div className="flex justify-end gap-2">
        <Button size="sm" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button
          size="sm"
          variant="primary"
          onClick={() =>
            onSave(
              post.platform === "x"
                ? { parts }
                : post.platform === "hn"
                  ? { title: title.trim() || null, url: url.trim() || null }
                  : { title: title.trim() || null, body: body || null, ...(post.url !== null ? { url: url.trim() || null } : {}) },
            )
          }
        >
          {t("launch.savePost")}
        </Button>
      </div>
    </div>
  )
}
