import * as React from "react"

import { Button, Card, StatusBadge } from "@/components/gaps/primitives"
import { LoadError, PageHeader } from "@/components/page"
import { AnimatedTabs, AnimatedTabsContent, AnimatedTabsList, AnimatedTabsTrigger } from "@/components/ui/animated-tabs"
import { toast } from "@/components/ui/toast-stack"
import { api, type ListItem, type ListItemType } from "@/lib/api"
import { useLoad } from "@/lib/hooks"
import { useI18n } from "@/i18n"

const TYPES: ListItemType[] = ["keyword", "question", "banned_phrase", "banned_topic"]

export function ListsPage({ projectId }: { projectId: string }) {
  const { t } = useI18n()
  const { data, error, reload } = useLoad(() => api<ListItem[]>(`/projects/${projectId}/lists`), [projectId])
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("lists.title")} subtitle={t("lists.subtitle")} />
      {error ? <LoadError error={error} onRetry={reload} /> : null}
      <AnimatedTabs defaultValue="keyword" variant="underline">
        <AnimatedTabsList>
          {TYPES.map((type) => (
            <AnimatedTabsTrigger key={type} value={type}>
              {t(`lists.${type}`)} <span className="text-muted-foreground">{data?.filter((i) => i.type === type).length ?? ""}</span>
            </AnimatedTabsTrigger>
          ))}
        </AnimatedTabsList>
        {TYPES.map((type) => (
          <AnimatedTabsContent key={type} value={type} className="pt-4">
            <ListEditor projectId={projectId} type={type} items={data?.filter((i) => i.type === type) ?? []} onChanged={reload} />
          </AnimatedTabsContent>
        ))}
      </AnimatedTabs>
    </div>
  )
}

export function ListEditor({ projectId, type, items, onChanged }: { projectId: string; type: ListItemType; items: ListItem[]; onChanged: () => void }) {
  const { t } = useI18n()
  const [value, setValue] = React.useState("")
  async function run(fn: () => Promise<unknown>) {
    try {
      await fn()
      onChanged()
    } catch (e) {
      toast((e as Error).message, { type: "error" })
    }
  }
  return (
    <Card className="flex flex-col gap-4">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (!value.trim()) return
          run(() => api(`/projects/${projectId}/lists`, { method: "POST", body: { type, content: value } })).then(() => setValue(""))
        }}
      >
        <input
          aria-label={t(`lists.${type}`)}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={t("lists.placeholder")}
          className="h-9 flex-1 rounded-lg border border-input bg-background px-3 text-sm shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        />
        <Button type="submit" variant="primary">
          {t("lists.add")}
        </Button>
      </form>
      {items.length === 0 ? <p className="text-sm text-muted-foreground">{t("lists.empty")}</p> : null}
      <ul className="flex flex-col divide-y">
        {items.map((item) => (
          <li key={item.id} className="flex items-center justify-between gap-3 py-2 text-sm">
            <span className={item.enabled ? "" : "text-muted-foreground line-through"}>{item.content}</span>
            <div className="flex shrink-0 items-center gap-2">
              <StatusBadge tone={item.enabled ? "success" : "neutral"}>{item.enabled ? t("lists.enabled") : t("lists.disabled")}</StatusBadge>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => run(() => api(`/projects/${projectId}/lists/${item.id}`, { method: "PATCH", body: { enabled: !item.enabled } }))}
              >
                {item.enabled ? t("lists.disable") : t("lists.enable")}
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  )
}
