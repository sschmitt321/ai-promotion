import { StatusBadge, type BadgeTone } from "@/components/gaps/primitives"
import type { DraftStatus, FactStatus, ProjectStatus, PublicationStatus, TopicStatus } from "@/lib/api"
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

const TOPIC_TONE: Record<TopicStatus, BadgeTone> = {
  candidate: "warning",
  approved: "info",
  writing: "info",
  done: "success",
  rejected: "neutral",
  expired: "neutral",
  merged: "neutral",
}

const DRAFT_TONE: Record<DraftStatus, BadgeTone> = {
  generating: "neutral",
  in_review: "warning",
  approved: "info",
  scheduled: "info",
  published: "success",
  returned: "neutral",
  deferred: "warning",
  awaiting_manual: "info",
}

const PUB_TONE: Record<PublicationStatus, BadgeTone> = {
  scheduled: "info",
  merging: "info",
  sent: "success",
  collecting: "success",
  ended: "neutral",
  withdrawn: "neutral",
  failed: "danger",
}

export function TopicStatusBadge({ status }: { status: TopicStatus }) {
  const { t } = useI18n()
  return <StatusBadge tone={TOPIC_TONE[status]}>{t(`topics.status.${status}`)}</StatusBadge>
}

export function DraftStatusBadge({ status }: { status: DraftStatus }) {
  const { t } = useI18n()
  return <StatusBadge tone={DRAFT_TONE[status]}>{t(`draft.status.${status}`)}</StatusBadge>
}

export function PublicationStatusBadge({ status }: { status: PublicationStatus }) {
  const { t } = useI18n()
  return <StatusBadge tone={PUB_TONE[status]}>{t(`pub.status.${status}`)}</StatusBadge>
}
