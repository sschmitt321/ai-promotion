import { StatusBadge, type BadgeTone } from "@/components/gaps/primitives"
import type { FactStatus, ProjectStatus } from "@/lib/api"
import { useI18n } from "@/i18n"

const PROJECT_TONE: Record<ProjectStatus, BadgeTone> = {
  draft: "neutral",
  trial: "info",
  running: "success",
  paused: "warning",
  archived: "neutral",
}

const FACT_TONE: Record<FactStatus, BadgeTone> = { pending: "warning", verified: "success", expired: "danger" }

export function ProjectStatusBadge({ status }: { status: ProjectStatus }) {
  const { t } = useI18n()
  return <StatusBadge tone={PROJECT_TONE[status]}>{t(`status.${status}`)}</StatusBadge>
}

export function FactStatusBadge({ status }: { status: FactStatus }) {
  const { t } = useI18n()
  return <StatusBadge tone={FACT_TONE[status]}>{t(`facts.${status}`)}</StatusBadge>
}
