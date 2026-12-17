/**
 * Database schema (PRD §10). Every table except `projects` and `members` carries
 * `projectId`; all reads and writes go through the project-scoped data access
 * layer in `./scope.ts`, which always filters by it.
 */
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

const id = () => text("id").primaryKey().$defaultFn(() => crypto.randomUUID());
const createdAt = () => integer("created_at", { mode: "number" }).notNull().$defaultFn(() => Date.now());
const updatedAt = () => integer("updated_at", { mode: "number" }).notNull().$defaultFn(() => Date.now());
const projectRef = () => text("project_id").notNull().references(() => projects.id);

// ---------- enums ----------
export const PROJECT_STATUS = ["draft", "trial", "running", "paused", "archived"] as const; // 新建 试运行 运行中 暂停 归档
export const MEMBER_ROLE = ["admin", "approver"] as const;
export const FACT_STATUS = ["pending", "verified", "expired"] as const; // 待确认 已核实 已失效
export const LIST_ITEM_TYPE = ["keyword", "question", "banned_phrase", "banned_topic"] as const;
export const TOPIC_SOURCE = ["internal", "user_need", "external_trend", "performance"] as const;
export const TOPIC_STATUS = ["candidate", "approved", "writing", "done", "rejected", "expired", "merged"] as const;
/** Content-mix buckets (T-4). */
export const MIX_CATEGORY = ["product", "tutorial", "proof", "trend"] as const;
export const SIGNAL_KIND = ["release", "product_change", "metric", "discussion", "search", "support"] as const;
export const SIGNAL_STATUS = ["new", "used", "skipped", "alerted"] as const;
export const DRAFT_TYPE = ["article", "short_post", "discussion", "announcement", "changelog", "reply"] as const;
export const DRAFT_STATUS = [
  "generating", "in_review", "approved", "scheduled", "published", "returned", "deferred", "awaiting_manual",
] as const;
export const APPROVAL_TARGET = ["topic", "draft", "fact", "report"] as const;
export const APPROVAL_ACTION = ["approve", "approve_with_edits", "return", "reject", "verify", "invalidate", "merge"] as const;
export const PUBLICATION_STATUS = ["scheduled", "merging", "sent", "collecting", "ended", "withdrawn", "failed"] as const;
export const TASK_TYPE = ["foundation_fix", "missing_fact", "correction", "publish_failed", "signal_alert", "trend_topic", "source_failed", "page_changed", "check_failed", "budget"] as const;
export const MONITOR_KIND = ["site_check", "citation_test", "channel_metrics", "third_party", "search_stats", "weekly_report"] as const;
export const CHECK_STATUS = ["pass", "warn", "fail"] as const;
export const TASK_STATUS = ["open", "in_progress", "done"] as const;
export const USAGE_CATEGORY = ["model", "channel_api"] as const;
export const LOG_TYPE = ["agent_run", "admin_action"] as const;

// ---------- 1. 项目 ----------
export const projects = sqliteTable("projects", {
  id: id(),
  name: text("name").notNull(),
  domain: text("domain"),
  timezone: text("timezone").notNull().default("Asia/Shanghai"),
  contentLanguage: text("content_language").notNull().default("zh-CN"),
  status: text("status", { enum: PROJECT_STATUS }).notNull().default("draft"),
  /** e.g. {"product":0.4,"tutorial":0.3,"proof":0.2,"trend":0.1} */
  contentMix: text("content_mix", { mode: "json" }).$type<Record<string, number>>(),
  /** Metric definitions shown on the performance page. */
  metrics: text("metrics", { mode: "json" }).$type<unknown[]>(),
  monthlyBudgetUsd: real("monthly_budget_usd"),
  /** Per-agent model and prompt overrides. */
  agentConfig: text("agent_config", { mode: "json" }).$type<Record<string, { model?: string; prompt?: string }>>(),
  /** T-3 score weights, e.g. {"relevance":0.35,"demand":0.3,"timeliness":0.15,"coverage":0.2}. */
  scoreWeights: text("score_weights", { mode: "json" }).$type<Record<string, number>>(),
  /** When the planner last ran for this project (daily, T-7 trends run sooner). */
  lastPlannedAt: integer("last_planned_at"),
  /** H-6: third-party pages to watch, e.g. [{"label":"DefiLlama","url":"https://...","expect":"StableFlow"}]. */
  watchPages: text("watch_pages", { mode: "json" }).$type<{ label: string; url: string; expect?: string | null }[]>(),
  /** Last run of the daily site checks, weekly citation test and weekly report. */
  lastCheckedAt: integer("last_checked_at"),
  lastCitedAt: integer("last_cited_at"),
  lastReportAt: integer("last_report_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ---------- 2. 成员 ----------
/** projectId null + role admin = system admin. */
export const members = sqliteTable(
  "members",
  {
    id: id(),
    email: text("email").notNull(),
    projectId: text("project_id").references(() => projects.id),
    role: text("role", { enum: MEMBER_ROLE }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("members_email_project").on(t.email, t.projectId)],
);

// ---------- 3. 连接 ----------
export const connections = sqliteTable("connections", {
  id: id(),
  projectId: projectRef(),
  adapter: text("adapter").notNull(),
  params: text("params", { mode: "json" }).$type<Record<string, unknown>>(),
  /** AES-GCM ciphertext; only the publisher decrypts it. */
  encryptedCredentials: text("encrypted_credentials"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  lastSuccessAt: integer("last_success_at"),
  /** Input sources: when they last ran, where they left off, and why the last run failed. */
  lastRunAt: integer("last_run_at"),
  cursor: text("cursor", { mode: "json" }).$type<Record<string, unknown>>(),
  lastError: text("last_error"),
  failures: integer("failures").notNull().default(0),
  /** Do not run before this time (rate-limit backoff). */
  retryAfter: integer("retry_after"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ---------- 4. 事实 ----------
export const facts = sqliteTable(
  "facts",
  {
    id: id(),
    projectId: projectRef(),
    /** Human-friendly number within the project, e.g. F-12. */
    seq: integer("seq").notNull(),
    statement: text("statement").notNull(),
    category: text("category"),
    sourceUrl: text("source_url"),
    status: text("status", { enum: FACT_STATUS }).notNull().default("pending"),
    verifiedBy: text("verified_by"),
    verifiedAt: integer("verified_at"),
    expiresAt: integer("expires_at"),
    submittedBy: text("submitted_by").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("facts_project_seq").on(t.projectId, t.seq), index("facts_project_status").on(t.projectId, t.status)],
);

// ---------- 5. 清单项 ----------
export const listItems = sqliteTable(
  "list_items",
  {
    id: id(),
    projectId: projectRef(),
    type: text("type", { enum: LIST_ITEM_TYPE }).notNull(),
    content: text("content").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index("list_items_project_type").on(t.projectId, t.type)],
);

// ---------- 6. 信号 ----------
export const signals = sqliteTable(
  "signals",
  {
    id: id(),
    projectId: projectRef(),
    source: text("source").notNull(),
    occurredAt: integer("occurred_at").notNull(),
    summary: text("summary").notNull(),
    url: text("url"),
    dedupeKey: text("dedupe_key").notNull(),
    kind: text("kind", { enum: SIGNAL_KIND }).notNull().default("discussion"),
    /** Raw detail from the source. Untrusted: agents treat it as data only (S-4). */
    detail: text("detail"),
    status: text("status", { enum: SIGNAL_STATUS }).notNull().default("new"),
    /** T-8: the off-limits topic this signal touches, if any. */
    bannedTopic: text("banned_topic"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("signals_project_dedupe").on(t.projectId, t.dedupeKey)],
);

// ---------- 7. 选题 ----------
export const topics = sqliteTable(
  "topics",
  {
    id: id(),
    projectId: projectRef(),
    title: text("title").notNull(),
    sourceCategory: text("source_category", { enum: TOPIC_SOURCE }).notNull(),
    contentType: text("content_type"),
    angle: text("angle"),
    targetMetric: text("target_metric"),
    evidenceUrls: text("evidence_urls", { mode: "json" }).$type<string[]>(),
    score: real("score"),
    /** T-3 parts, each 0–1. */
    scoreParts: text("score_parts", { mode: "json" }).$type<{ relevance: number; demand: number; timeliness: number; coverage: number }>(),
    mixCategory: text("mix_category", { enum: MIX_CATEGORY }),
    /** T-2/T-6: verified facts that cover the topic, and what is still missing. */
    factCoverage: text("fact_coverage", { mode: "json" }).$type<{ factIds: string[]; missing: string[] }>(),
    mergedInto: text("merged_into"),
    status: text("status", { enum: TOPIC_STATUS }).notNull().default("candidate"),
    expiresAt: integer("expires_at"),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("topics_project_status").on(t.projectId, t.status)],
);

/** Topic ↔ signal evidence. */
export const topicSignals = sqliteTable(
  "topic_signals",
  {
    projectId: projectRef(),
    topicId: text("topic_id").notNull().references(() => topics.id),
    signalId: text("signal_id").notNull().references(() => signals.id),
  },
  (t) => [primaryKey({ columns: [t.topicId, t.signalId] })],
);

// ---------- 8. 草稿 ----------
/**
 * One sentence of a draft. `factIds` are the facts it cites; `needsFact` marks a sentence
 * that states something checkable. `para` starts a new paragraph before this sentence.
 */
export type DraftSentence = { text: string; factIds: string[]; needsFact: boolean; para?: boolean };

/** Result of the automatic checks on a draft (D-3, D-5, F-6). Empty issues = may be approved. */
export type DraftCheck = {
  issues: { kind: "missing_citation" | "invalid_citation" | "fact_mismatch" | "banned_phrase" | "channel_rule"; sentence?: number; message: string }[];
  checkedAt: number;
};

export const drafts = sqliteTable(
  "drafts",
  {
    id: id(),
    projectId: projectRef(),
    topicId: text("topic_id").references(() => topics.id),
    channel: text("channel").notNull(),
    type: text("type", { enum: DRAFT_TYPE }).notNull(),
    title: text("title"),
    sentences: text("sentences", { mode: "json" }).$type<DraftSentence[]>().notNull(),
    parentDraftId: text("parent_draft_id"),
    /** Channel-specific extras, e.g. {"subreddit":"r/defi"} for Reddit or {"url":"..."} for HN. */
    meta: text("meta", { mode: "json" }).$type<Record<string, string>>(),
    checks: text("checks", { mode: "json" }).$type<DraftCheck>(),
    /** Latest return reason, handed to the writer for the rewrite (A-1). */
    returnReason: text("return_reason"),
    status: text("status", { enum: DRAFT_STATUS }).notNull().default("generating"),
    scheduledAt: integer("scheduled_at"),
    version: integer("version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("drafts_project_status").on(t.projectId, t.status)],
);

/** Sentence-level fact citations, stored separately so an expired fact can find affected drafts. */
export const draftCitations = sqliteTable(
  "draft_citations",
  {
    projectId: projectRef(),
    draftId: text("draft_id").notNull().references(() => drafts.id),
    sentenceIndex: integer("sentence_index").notNull(),
    factId: text("fact_id").notNull().references(() => facts.id),
  },
  (t) => [primaryKey({ columns: [t.draftId, t.sentenceIndex, t.factId] }), index("draft_citations_fact").on(t.factId)],
);

/** Full version history of a draft (agent original + each human edit). */
export const draftVersions = sqliteTable(
  "draft_versions",
  {
    projectId: projectRef(),
    draftId: text("draft_id").notNull().references(() => drafts.id),
    version: integer("version").notNull(),
    sentences: text("sentences", { mode: "json" }).$type<DraftSentence[]>().notNull(),
    author: text("author").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.draftId, t.version] })],
);

// ---------- 9. 审批 ----------
export const approvals = sqliteTable(
  "approvals",
  {
    id: id(),
    projectId: projectRef(),
    targetType: text("target_type", { enum: APPROVAL_TARGET }).notNull(),
    targetId: text("target_id").notNull(),
    actor: text("actor").notNull(),
    action: text("action", { enum: APPROVAL_ACTION }).notNull(),
    reason: text("reason"),
    diff: text("diff", { mode: "json" }).$type<unknown>(),
    createdAt: createdAt(),
  },
  (t) => [index("approvals_target").on(t.targetType, t.targetId)],
);

// ---------- 10. 发布 ----------
export const publications = sqliteTable("publications", {
  id: id(),
  projectId: projectRef(),
  draftId: text("draft_id").notNull().unique().references(() => drafts.id),
  channel: text("channel").notNull(),
  scheduledAt: integer("scheduled_at").notNull().default(0),
  /** P-5: while a project is in trial, every publication needs a person to confirm it. */
  confirmedBy: text("confirmed_by"),
  /** The exact text sent (or handed over in the manual pack). */
  body: text("body").notNull().default(""),
  title: text("title"),
  externalId: text("external_id"),
  lastError: text("last_error"),
  sentAt: integer("sent_at"),
  externalUrl: text("external_url"),
  status: text("status", { enum: PUBLICATION_STATUS }).notNull().default("scheduled"),
  attempts: integer("attempts").notNull().default(0),
  withdrawReason: text("withdraw_reason"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ---------- 11. 监测结果 ----------
export const monitorResults = sqliteTable("monitor_results", {
  id: id(),
  projectId: projectRef(),
  kind: text("kind", { enum: MONITOR_KIND }).notNull(),
  /** Check key, question, publication id, page URL or ISO week, depending on kind. */
  subject: text("subject").notNull(),
  status: text("status", { enum: CHECK_STATUS }),
  /** Short human-readable result (H-2). */
  summary: text("summary"),
  publicationId: text("publication_id").references(() => publications.id),
  result: text("result", { mode: "json" }).$type<unknown>(),
  createdAt: createdAt(),
}, (t) => [index("monitor_project_kind").on(t.projectId, t.kind, t.createdAt)]);

// ---------- 12. 任务 ----------
export const tasks = sqliteTable("tasks", {
  id: id(),
  projectId: projectRef(),
  type: text("type", { enum: TASK_TYPE }).notNull(),
  title: text("title").notNull(),
  owner: text("owner"),
  status: text("status", { enum: TASK_STATUS }).notNull().default("open"),
  relatedId: text("related_id"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ---------- 13. 用量 ----------
export const usage = sqliteTable("usage", {
  id: id(),
  projectId: projectRef(),
  category: text("category", { enum: USAGE_CATEGORY }).notNull(),
  quantity: real("quantity").notNull(),
  amountUsd: real("amount_usd").notNull(),
  note: text("note"),
  createdAt: createdAt(),
});

// ---------- 14. 日志 ----------
/** projectId is null only for system-level admin actions. Append-only (enforced by triggers). */
export const logs = sqliteTable(
  "logs",
  {
    id: id(),
    projectId: text("project_id").references(() => projects.id),
    type: text("type", { enum: LOG_TYPE }).notNull(),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    inputSummary: text("input_summary"),
    outputIds: text("output_ids", { mode: "json" }).$type<string[]>(),
    model: text("model"),
    durationMs: integer("duration_ms"),
    costUsd: real("cost_usd"),
    createdAt: createdAt(),
  },
  (t) => [index("logs_project_time").on(t.projectId, t.createdAt)],
);


// ---------- 15. 个人访问令牌（MCP） ----------
/**
 * Personal access tokens for local agents (MCP). Only a SHA-256 hash is stored; the
 * token is shown once. A token acts as its owner, limited to projectIds (null = all the
 * owner can open), and cannot approve anything unless allowApprovals is set.
 */
export const apiTokens = sqliteTable(
  "api_tokens",
  {
    id: id(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    /** First characters, to tell tokens apart in the list. */
    prefix: text("prefix").notNull(),
    projectIds: text("project_ids", { mode: "json" }).$type<string[] | null>(),
    allowApprovals: integer("allow_approvals", { mode: "boolean" }).notNull().default(false),
    lastUsedAt: integer("last_used_at"),
    revokedAt: integer("revoked_at"),
    createdAt: createdAt(),
  },
  (t) => [index("api_tokens_email").on(t.email)],
);

// ---------- 16. 发布准备包（Launch kits） ----------
export const LAUNCH_KIT_STATUS = ["draft", "generating", "ready", "failed"] as const;
export const LAUNCH_PLATFORM = ["hn", "x", "reddit"] as const;

/** One link the posts may point to, e.g. the site, the repo or a demo. */
export type LaunchLink = { label: string; url: string };
/** A video or image the person will attach by hand; only its name and a note are stored. */
export type LaunchMedia = { name: string; note?: string | null };
/** A generated, copy-ready post for one platform (and one subreddit for Reddit). */
export type LaunchPost = {
  id: string;
  platform: (typeof LAUNCH_PLATFORM)[number];
  /** Subreddit name for Reddit, "Show HN" for HN, "Thread" for X. */
  target: string;
  title: string | null;
  url: string | null;
  body: string | null;
  /** X thread: one entry per post, each with the media to attach. */
  parts: { text: string; media: string | null }[];
  /** HN: talking points for the first comment, which the person writes in their own words. */
  commentPoints: string[];
  media: string[];
  /** Platform rules and posting tips. */
  notes: string[];
  postedAt: number | null;
  postedUrl: string | null;
};
export type LaunchScheduleItem = { when: string; postId: string | null; label: string; note: string };

/**
 * Launch kits: material for a launch (text, links, media names) and the per-platform posts
 * generated from it. Nothing is posted automatically; the web app offers copy buttons and
 * prefilled submit links, and the person posts by hand.
 */
export const launchKits = sqliteTable(
  "launch_kits",
  {
    id: id(),
    projectId: projectRef(),
    name: text("name").notNull(),
    /** Language the posts are written in, e.g. "en". */
    language: text("language").notNull().default("en"),
    /** Main URL the posts link to. */
    url: text("url"),
    material: text("material").notNull().default(""),
    links: text("links", { mode: "json" }).$type<LaunchLink[]>().notNull().default([]),
    media: text("media", { mode: "json" }).$type<LaunchMedia[]>().notNull().default([]),
    /** Which platforms to write for; subreddits are names without "r/". */
    platforms: text("platforms", { mode: "json" }).$type<{ hn: boolean; x: boolean; subreddits: string[] }>().notNull(),
    /** Free text: launch date, time windows, audience, things to stress or avoid. */
    notes: text("notes"),
    useFacts: integer("use_facts", { mode: "boolean" }).notNull().default(true),
    status: text("status", { enum: LAUNCH_KIT_STATUS }).notNull().default("draft"),
    posts: text("posts", { mode: "json" }).$type<LaunchPost[]>().notNull().default([]),
    schedule: text("schedule", { mode: "json" }).$type<LaunchScheduleItem[]>().notNull().default([]),
    lastError: text("last_error"),
    generatedAt: integer("generated_at"),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("launch_kits_project").on(t.projectId, t.createdAt)],
);
