/** Thin client for the Worker API. In dev, the chosen user travels in X-Dev-User. */
export type ProjectStatus = "draft" | "trial" | "running" | "paused" | "archived"
export type FactStatus = "pending" | "verified" | "expired"
export type ListItemType = "keyword" | "question" | "banned_phrase" | "banned_topic"

export type Me = { email: string; isAdmin: boolean; approverOf: string[] }
export type Project = {
  id: string
  name: string
  domain: string | null
  timezone: string
  contentLanguage: string
  status: ProjectStatus
  monthlyBudgetUsd: number | null
  contentMix: Record<MixCategory, number> | null
  scoreWeights: ScoreParts | null
  lastPlannedAt: number | null
  createdAt: number
  budget?: { spent: number; limit: number | null; ratio: number; warn: boolean; exhausted: boolean }
}
export type Fact = {
  id: string
  seq: number
  statement: string
  category: string | null
  sourceUrl: string | null
  status: FactStatus
  verifiedBy: string | null
  verifiedAt: number | null
  expiresAt: number | null
  submittedBy: string
  createdAt: number
  citationCount: number
}
export type ListItem = { id: string; type: ListItemType; content: string; enabled: boolean; createdAt: number }
export type Member = { id: string; email: string; role: "admin" | "approver" }
export type LogEntry = {
  id: string
  type: "agent_run" | "admin_action"
  actor: string
  action: string
  inputSummary: string | null
  model: string | null
  costUsd: number | null
  createdAt: number
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

export const devUser = {
  get: () => localStorage.getItem("devUser"),
  set: (email: string | null) => (email ? localStorage.setItem("devUser", email) : localStorage.removeItem("devUser")),
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = {}
  if (init.body !== undefined) headers["content-type"] = "application/json"
  const user = devUser.get()
  if (user) headers["x-dev-user"] = user
  const res = await fetch(`/api${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  const text = await res.text()
  const data = text ? JSON.parse(text) : null
  if (!res.ok) throw new ApiError(res.status, data?.error ?? res.statusText)
  return data as T
}

export type TopicStatus = "candidate" | "approved" | "writing" | "done" | "rejected" | "expired" | "merged"
export type MixCategory = "product" | "tutorial" | "proof" | "trend"
export type ScoreParts = { relevance: number; demand: number; timeliness: number; coverage: number }
export type Topic = {
  id: string
  title: string
  sourceCategory: "internal" | "user_need" | "external_trend" | "performance"
  contentType: string | null
  angle: string | null
  targetMetric: string | null
  evidenceUrls: string[] | null
  score: number | null
  scoreParts: ScoreParts | null
  mixCategory: MixCategory | null
  factCoverage: { factIds: string[]; missing: string[] } | null
  expiresAt: number | null
  mergedInto: string | null
  status: TopicStatus
  createdBy: string
  createdAt: number
}
export type DraftStatus = "generating" | "in_review" | "approved" | "scheduled" | "published" | "returned" | "deferred" | "awaiting_manual"
export type DraftSentence = { text: string; factIds: string[]; needsFact: boolean; para?: boolean }
export type DraftIssue = { kind: "missing_citation" | "invalid_citation" | "fact_mismatch" | "banned_phrase" | "channel_rule"; sentence?: number; message: string }
export type Draft = {
  id: string
  topicId: string | null
  channel: string
  type: string
  title: string | null
  sentences: DraftSentence[]
  meta: Record<string, string> | null
  checks: { issues: DraftIssue[]; checkedAt: number } | null
  returnReason: string | null
  status: DraftStatus
  scheduledAt: number | null
  version: number
  parentDraftId: string | null
  createdAt: number
  updatedAt: number
}
export type DraftDetail = Draft & {
  facts: Fact[]
  versions: { version: number; author: string; createdAt: number; sentences: DraftSentence[] }[]
  children: { id: string; channel: string; status: DraftStatus; title: string | null }[]
}
export type Channel = { id: string; label: string; mode: "auto" | "manual"; types: string[]; packHints: string[] }
export type PublicationStatus = "scheduled" | "sent" | "collecting" | "ended" | "withdrawn" | "failed"
export type Publication = {
  id: string
  draftId: string
  channel: string
  scheduledAt: number
  confirmedBy: string | null
  title: string | null
  body: string
  externalUrl: string | null
  lastError: string | null
  sentAt: number | null
  status: PublicationStatus
  attempts: number
  withdrawReason: string | null
}
export type ManualPack = {
  publicationId: string
  channel: string
  channelLabel: string
  title: string | null
  body: string
  target: Record<string, string>
  hints: string[]
  suggestedTime: number
  status: PublicationStatus
}
export type Task = { id: string; type: "foundation_fix" | "missing_fact" | "correction" | "publish_failed" | "signal_alert" | "trend_topic" | "source_failed"; title: string; status: string; relatedId: string | null; createdAt: number }
export type Todo = { pendingFacts: Fact[]; candidateTopics: Topic[]; reviewDrafts: Draft[]; openTasks: Task[]; manualPosts: Draft[] }
export type Connection = {
  id: string
  adapter: string
  enabled: boolean
  hasCredentials: boolean
  params: Record<string, string> | null
  lastRunAt: number | null
  lastSuccessAt: number | null
  lastError: string | null
  failures: number
  retryAfter: number | null
  updatedAt: number
}
export type SourceDef = {
  id: string
  label: string
  everyMs: number
  description: string
  params: { key: string; label: string; required?: boolean; hint?: string }[]
  credentials: { fields: string[]; optional: boolean }
}
export type SignalKind = "release" | "product_change" | "metric" | "discussion" | "search" | "support"
export type SignalStatus = "new" | "used" | "skipped" | "alerted"
export type Signal = {
  id: string
  source: string
  kind: SignalKind
  occurredAt: number
  summary: string
  url: string | null
  detail: string | null
  status: SignalStatus
  bannedTopic: string | null
}
export type Evidence = { topicId: string; id: string; source: string; kind: SignalKind; summary: string; url: string | null; occurredAt: number }
export type MixRow = { category: MixCategory; target: number; actual: number; count: number; state: "ok" | "short" | "over" }
