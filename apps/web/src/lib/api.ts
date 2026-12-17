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
  watchPages: WatchPage[] | null
  metrics: MetricDef[] | null
  lastCheckedAt: number | null
  lastCitedAt: number | null
  lastReportAt: number | null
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

export type LaunchPlatform = "hn" | "x" | "reddit"
export type LaunchPost = {
  id: string
  platform: LaunchPlatform
  target: string
  title: string | null
  url: string | null
  body: string | null
  parts: { text: string; media: string | null }[]
  commentPoints: string[]
  media: string[]
  notes: string[]
  postedAt: number | null
  postedUrl: string | null
  submitUrl: string
}
export type LaunchKit = {
  id: string
  name: string
  language: string
  url: string | null
  material: string
  links: { label: string; url: string }[]
  media: { name: string; note?: string | null }[]
  platforms: { hn: boolean; x: boolean; subreddits: string[] }
  notes: string | null
  useFacts: boolean
  status: "draft" | "generating" | "ready" | "failed"
  posts: LaunchPost[]
  schedule: { when: string; postId: string | null; label: string; note: string }[]
  lastError: string | null
  generatedAt: number | null
  createdAt: number
  updatedAt: number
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
export type PublicationStatus = "scheduled" | "merging" | "sent" | "collecting" | "ended" | "withdrawn" | "failed"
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
export type TaskType = "foundation_fix" | "missing_fact" | "correction" | "publish_failed" | "signal_alert" | "trend_topic" | "source_failed" | "page_changed" | "check_failed" | "budget"
export type Task = { id: string; type: TaskType; title: string; status: "open" | "in_progress" | "done"; owner: string | null; relatedId: string | null; createdAt: number; updatedAt: number }

// ---------- M3: site health, citations, results, reports ----------
export type CheckStatus = "pass" | "warn" | "fail"
export type MonitorResult<R = unknown> = { id: string; kind: string; subject: string; status: CheckStatus | null; summary: string | null; publicationId: string | null; result: R; createdAt: number }
export type Health = {
  checks: { key: string; label: string; latest: MonitorResult<Record<string, unknown> | null> | null }[]
  pages: MonitorResult<{ label: string; found: boolean | null; httpStatus: number }>[]
  foundation: Task[]
}
export type SearchStats = { start: string; end: string; pagesWithImpressions: number; nonBrandImpressions: number; nonBrandClicks: number; brandImpressions: number }
export type CitationResult = {
  runId: string
  provider: string
  model?: string
  answer?: string
  sources?: { title: string; url: string | null; cited: boolean; ours: boolean }[]
  ourSiteCited?: boolean
  mentioned?: boolean
  accurate?: boolean | null
  errors?: { claim: string; correction: string; fact: string | null }[]
  error?: boolean
}
export type CitationRuns = { provider: { id: string; label: string }; runs: { runId: string; at: number; results: MonitorResult<CitationResult>[] }[] }
export type MetricCard = { key: string; label: string; value: number | null; previous: number | null; unit?: "usd" | "percent"; exact: boolean; note?: string }
export type ContentRow = {
  publicationId: string
  channel: string
  sentAt: number | null
  url: string | null
  status: string
  title: string
  draftType: string
  topicId: string | null
  topicTitle: string | null
  sourceCategory: string | null
  mixCategory: string | null
  impressions: number | null
  clicks: number | null
  engagements: number | null
  measuredAt: number | null
}
export type Breakdown = { key: string; posts: number; impressions: number; clicks: number; engagements: number; measured: number }
export type Results = { cards: MetricCard[]; rows: ContentRow[]; bySource: Breakdown[]; byType: Breakdown[]; byChannel: Breakdown[] }
export type PostMetrics = { at: number; impressions: number | null; clicks: number | null; engagements: number; raw: Record<string, number> }
export type Trace = {
  publication: { id: string; channel: string; body: string; title: string | null; externalUrl: string | null; sentAt: number | null; status: string }
  metrics: PostMetrics[]
  draft: { id: string; type: string; channel: string; title: string | null; sentences: { text: string; factIds: string[] }[]; version: number } | null
  topic: Topic | null
  signals: Evidence[]
  facts: { id: string; seq: number; statement: string; status: string; sourceUrl: string | null; sentences: number[] }[]
}
export type ScoreWeights = { relevance: number; demand: number; timeliness: number; coverage: number }
export type WeeklyReport = {
  period: { start: number; end: number }
  stats: { published: number; previousPublished: number; impressions: number; previousImpressions: number; engagements: number; previousEngagements: number }
  best: ContentRow[]
  worst: ContentRow[]
  bySource: Breakdown[]
  narrative: { summary: string; wins: string[]; issues: string[]; nextTopics: { topic: string | null; title: string; why: string }[] }
  suggestion: (ScoreWeights & { reason: string; status: "pending" | "applied" | "dismissed"; decidedBy?: string }) | null
  weightsBefore: ScoreWeights | null
}
export type WatchPage = { label: string; url: string; expect?: string | null }
export type MetricDef = { key: "tvl" | "github_stars" | "manual"; label?: string; value?: number | null }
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

/** P-3 setup templates. */
export type SetupTemplate = {
  id: string
  label: string
  description: string
  connections: { adapter: string; params: Record<string, string> }[]
  contentMix: Record<MixCategory, number>
  bannedPhrases: string[]
  bannedTopics: string[]
  metrics: MetricDef[]
}

/** Personal access token for local agents (the secret is only returned once, on create). */
export type ApiToken = { id: string; email: string; name: string; prefix: string; projectIds: string[] | null; allowApprovals: boolean; lastUsedAt: number | null; createdAt: number }
