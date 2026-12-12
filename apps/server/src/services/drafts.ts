import { and, desc, eq, inArray } from "drizzle-orm";
import { runChecker } from "../agents/checker";
import { runAgent, type AgentContext } from "../agents/runner";
import { runWriter, type WriterOutput } from "../agents/writer";
import { getChannel, renderDraft, type ChannelDef, type DraftType } from "../channels/registry";
import type { Db } from "../db/client";
import {
  draftCitations,
  drafts,
  draftVersions,
  facts,
  listItems,
  publications,
  tasks,
  type DraftCheck,
  type DraftSentence,
} from "../db/schema";
import { badRequest, conflict, notFound } from "../lib/errors";
import { channelMode } from "./connections";
import { writeApproval, writeLog } from "./audit";
import { getProject } from "./projects";
import { getTopic, setTopicStatus } from "./topics";

type DraftRow = typeof drafts.$inferSelect;
const REVIEWABLE = ["in_review", "deferred"] as const;
const UNPUBLISHED = ["generating", "in_review", "approved", "scheduled", "deferred", "awaiting_manual", "returned"] as const;

export async function getDraft(db: Db, projectId: string, id: string): Promise<DraftRow> {
  const [d] = await db.select().from(drafts).where(and(eq(drafts.projectId, projectId), eq(drafts.id, id)));
  if (!d) throw notFound("draft not found");
  return d;
}

export function listDrafts(db: Db, projectId: string, statuses?: string[]) {
  const where = statuses?.length
    ? and(eq(drafts.projectId, projectId), inArray(drafts.status, statuses as DraftRow["status"][]))
    : eq(drafts.projectId, projectId);
  return db.select().from(drafts).where(where).orderBy(desc(drafts.updatedAt));
}

/** Issue kinds shown to the approver as warnings; they do not block approval. */
export const WARNING_KINDS: string[] = ["fact_mismatch"];

async function verifiedFacts(db: Db, projectId: string) {
  return db
    .select({ id: facts.id, seq: facts.seq, statement: facts.statement, sourceUrl: facts.sourceUrl })
    .from(facts)
    .where(and(eq(facts.projectId, projectId), eq(facts.status, "verified")))
    .orderBy(facts.seq);
}

async function enabledList(db: Db, projectId: string, type: "banned_phrase" | "banned_topic") {
  const rows = await db
    .select({ content: listItems.content })
    .from(listItems)
    .where(and(eq(listItems.projectId, projectId), eq(listItems.type, type), eq(listItems.enabled, true)));
  return rows.map((r) => r.content);
}

/** Turn the writer's "F-3" references into fact ids; unknown or unverified references are dropped and reported. */
function mapCitations(out: WriterOutput, verified: { id: string; seq: number }[]) {
  const bySeq = new Map(verified.map((f) => [`F-${f.seq}`, f.id]));
  const dropped: { sentence: number; ref: string }[] = [];
  const sentences: DraftSentence[] = out.sentences.map((s, i) => {
    const ids: string[] = [];
    for (const ref of s.facts) {
      const id = bySeq.get(ref.trim().toUpperCase());
      if (id) ids.push(id);
      else dropped.push({ sentence: i, ref });
    }
    return { text: s.text, factIds: [...new Set(ids)], needsFact: s.needsFact || dropped.some((d) => d.sentence === i), para: s.newParagraph };
  });
  return { sentences, dropped };
}

async function saveCitations(db: Db, projectId: string, draftId: string, sentences: DraftSentence[]) {
  await db.delete(draftCitations).where(and(eq(draftCitations.projectId, projectId), eq(draftCitations.draftId, draftId)));
  const rows = sentences.flatMap((s, i) => s.factIds.map((factId) => ({ projectId, draftId, sentenceIndex: i, factId })));
  for (let i = 0; i < rows.length; i += 20) await db.insert(draftCitations).values(rows.slice(i, i + 20));
}

/** Citation issues are deterministic: every cited fact must be verified now, and every checkable sentence must cite one. */
async function citationIssues(db: Db, projectId: string, sentences: DraftSentence[]): Promise<DraftCheck["issues"]> {
  const verified = new Set((await verifiedFacts(db, projectId)).map((f) => f.id));
  const issues: DraftCheck["issues"] = [];
  sentences.forEach((s, i) => {
    const invalid = s.factIds.filter((id) => !verified.has(id));
    if (invalid.length) issues.push({ kind: "invalid_citation", sentence: i, message: "Cites a fact that is no longer verified" });
    else if (s.needsFact && s.factIds.length === 0) issues.push({ kind: "missing_citation", sentence: i, message: "States a fact but cites none" });
  });
  return issues;
}

function channelIssues(channel: ChannelDef, d: Pick<DraftRow, "title" | "sentences" | "meta">, language: string, domain: string | null) {
  const rendered = renderDraft(channel.id, { title: d.title, sentences: d.sentences, meta: d.meta ?? null, language, domain });
  return channel.check(rendered, d.meta ?? null).map((message) => ({ kind: "channel_rule" as const, message }));
}

/**
 * Runs every check on a draft (D-3, D-5, F-6) and stores the result. The checker agent
 * re-reads the sentences independently; its "needs a fact" marking is added to the writer's.
 */
export async function checkDraft(ctx: AgentContext, draft: DraftRow): Promise<DraftRow> {
  const project = await getProject(ctx.db, ctx.projectId);
  const channel = getChannel(draft.channel)!;
  const rules = await enabledList(ctx.db, ctx.projectId, "banned_phrase");
  // The checker sees the cited facts' exact wording, so it can catch a sentence that drifts from them.
  const cited = [...new Set(draft.sentences.flatMap((s) => s.factIds))];
  const citedFacts = cited.length
    ? await ctx.db.select({ id: facts.id, seq: facts.seq, statement: facts.statement }).from(facts).where(and(eq(facts.projectId, ctx.projectId), inArray(facts.id, cited)))
    : [];
  const refOf = new Map(citedFacts.map((f) => [f.id, `F-${f.seq}`]));
  const checkerSentences = draft.sentences.map((s) => ({ text: s.text, cites: s.factIds.map((id) => refOf.get(id)).filter((r): r is string => !!r) }));
  const verdict = await runAgent(ctx, "checker", `draft.check ${draft.id}`, draft.sentences.map((s) => s.text).join(" "), async (model) => {
    const res = await runChecker(ctx.model, model, checkerSentences, citedFacts.sort((a, b) => a.seq - b.seq).map((f) => ({ ref: `F-${f.seq}`, statement: f.statement })), rules);
    return { result: res.output, outputIds: [draft.id], usedModel: res.model, inputTokens: res.inputTokens, outputTokens: res.outputTokens };
  });
  const sentences = draft.sentences.map((s, i) => {
    const v = verdict.sentences.find((x) => x.index === i);
    return { ...s, needsFact: s.needsFact || !!v?.needsFact };
  });
  const issues: DraftCheck["issues"] = [
    ...(await citationIssues(ctx.db, ctx.projectId, sentences)),
    ...verdict.sentences
      .filter((v) => v.drift && v.index >= 0 && v.index < sentences.length && sentences[v.index]!.factIds.length > 0)
      .map((v) => ({ kind: "fact_mismatch" as const, sentence: v.index, message: v.driftReason || "May say more than the cited facts" })),
    ...verdict.sentences
      .filter((v) => v.bannedRule && v.index >= 0 && v.index < sentences.length)
      .map((v) => ({ kind: "banned_phrase" as const, sentence: v.index, message: `Banned: ${v.bannedRule}` })),
    ...channelIssues(channel, { ...draft, sentences }, project.contentLanguage, project.domain),
  ];
  const [u] = await ctx.db
    .update(drafts)
    .set({ sentences, checks: { issues, checkedAt: Date.now() }, updatedAt: Date.now() })
    .where(and(eq(drafts.projectId, ctx.projectId), eq(drafts.id, draft.id)))
    .returning();
  return u!;
}

/** Recompute only the citation part of a draft's checks, without a model call (used when facts change). */
export async function recheckCitations(db: Db, projectId: string, draftId: string) {
  const d = await getDraft(db, projectId, draftId);
  const kept = (d.checks?.issues ?? []).filter((i) => i.kind !== "missing_citation" && i.kind !== "invalid_citation");
  const issues = [...(await citationIssues(db, projectId, d.sentences)), ...kept];
  await db
    .update(drafts)
    .set({ checks: { issues, checkedAt: Date.now() }, updatedAt: Date.now() })
    .where(and(eq(drafts.projectId, projectId), eq(drafts.id, draftId)));
}

/** F-5: after a fact stops being verified, flag every unpublished draft that cites it. */
export async function flagDraftsCiting(db: Db, projectId: string, factId: string) {
  const rows = await db
    .selectDistinct({ id: drafts.id })
    .from(draftCitations)
    .innerJoin(drafts, eq(drafts.id, draftCitations.draftId))
    .where(and(eq(draftCitations.projectId, projectId), eq(draftCitations.factId, factId), inArray(drafts.status, [...UNPUBLISHED])));
  for (const r of rows) await recheckCitations(db, projectId, r.id);
  return rows.map((r) => r.id);
}

async function writerInput(ctx: AgentContext, d: { topicId: string; channel: ChannelDef; type: string; meta: Record<string, string> | null; parentDraftId?: string | null }) {
  const project = await getProject(ctx.db, ctx.projectId);
  const topic = await getTopic(ctx.db, ctx.projectId, d.topicId);
  const factList = await verifiedFacts(ctx.db, ctx.projectId);
  let parent: { title: string | null; body: string } | undefined;
  if (d.parentDraftId) {
    const p = await getDraft(ctx.db, ctx.projectId, d.parentDraftId);
    parent = renderDraft(getChannel(p.channel)!.id, { title: p.title, sentences: p.sentences, meta: p.meta ?? null, language: project.contentLanguage, domain: null });
  }
  return {
    project,
    factList,
    input: {
      projectName: project.name,
      language: project.contentLanguage,
      channel: d.channel,
      draftType: d.type,
      topic: { title: topic.title, angle: topic.angle, contentType: topic.contentType, evidenceUrls: topic.evidenceUrls },
      facts: factList,
      bannedPhrases: await enabledList(ctx.db, ctx.projectId, "banned_phrase"),
      parent,
      meta: d.meta,
    },
  };
}

/** Missing facts become tasks; the same open request is not repeated across drafts and rewrites. */
export async function recordMissingFacts(db: Db, projectId: string, draftId: string, missing: string[]) {
  const open = await db
    .select({ title: tasks.title })
    .from(tasks)
    .where(and(eq(tasks.projectId, projectId), eq(tasks.type, "missing_fact"), inArray(tasks.status, ["open", "in_progress"])));
  const seen = new Set(open.map((r) => r.title.trim().toLowerCase()));
  for (const title of missing.slice(0, 10)) {
    const key = title.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    await db.insert(tasks).values({ projectId, type: "missing_fact", title: title.trim(), relatedId: draftId });
  }
}

/** Write a new draft for an approved topic on one channel. */
export async function generateDraft(
  ctx: AgentContext,
  actor: string,
  req: { topicId: string; channel: string; type: DraftType; meta?: Record<string, string> | null; parentDraftId?: string | null; scheduledAt?: number | null },
) {
  const channel = getChannel(req.channel);
  if (!channel) throw badRequest(`unknown channel ${req.channel}`);
  if (!channel.types.includes(req.type)) throw badRequest(`${channel.label} does not take ${req.type} drafts`);
  const topic = await getTopic(ctx.db, ctx.projectId, req.topicId);
  if (!["approved", "writing", "done"].includes(topic.status)) throw conflict("approve the topic before writing");
  if (req.parentDraftId) await getDraft(ctx.db, ctx.projectId, req.parentDraftId);

  const { input, factList } = await writerInput(ctx, { topicId: req.topicId, channel, type: req.type, meta: req.meta ?? null, parentDraftId: req.parentDraftId });
  const written = await runAgent(ctx, "writer", `draft.write by ${actor}`, `${topic.title} → ${channel.label}`, async (model) => {
    const res = await runWriter(ctx.model, model, input);
    return { result: res.output, outputIds: [], usedModel: res.model, inputTokens: res.inputTokens, outputTokens: res.outputTokens };
  });
  const { sentences } = mapCitations(written, factList);
  const [draft] = await ctx.db
    .insert(drafts)
    .values({
      projectId: ctx.projectId,
      topicId: req.topicId,
      channel: channel.id,
      type: req.type,
      title: written.title,
      sentences,
      meta: req.meta ?? null,
      parentDraftId: req.parentDraftId ?? null,
      scheduledAt: req.scheduledAt ?? null,
      status: "in_review",
    })
    .returning();
  await ctx.db.insert(draftVersions).values({ projectId: ctx.projectId, draftId: draft!.id, version: 1, sentences, author: "agent:writer" });
  await saveCitations(ctx.db, ctx.projectId, draft!.id, sentences);
  await recordMissingFacts(ctx.db, ctx.projectId, draft!.id, written.missingFacts);
  if (topic.status === "approved") await setTopicStatus(ctx.db, ctx.projectId, topic.id, "writing");
  return checkDraft(ctx, draft!);
}

/** D-4: a person edits the text; the draft gets a new version and is checked again. */
export async function editDraft(
  ctx: AgentContext,
  actor: string,
  id: string,
  patch: { title?: string | null; sentences?: DraftSentence[]; meta?: Record<string, string> | null; scheduledAt?: number | null },
) {
  const d = await getDraft(ctx.db, ctx.projectId, id);
  if (!REVIEWABLE.includes(d.status as (typeof REVIEWABLE)[number])) throw conflict(`draft is ${d.status}`);
  const version = d.version + (patch.sentences || patch.title !== undefined ? 1 : 0);
  const [u] = await ctx.db
    .update(drafts)
    .set({ ...patch, version, updatedAt: Date.now() })
    .where(and(eq(drafts.projectId, ctx.projectId), eq(drafts.id, id)))
    .returning();
  if (version !== d.version) {
    await ctx.db.insert(draftVersions).values({ projectId: ctx.projectId, draftId: id, version, sentences: u!.sentences, author: actor });
    await saveCitations(ctx.db, ctx.projectId, id, u!.sentences);
  }
  await writeLog(ctx.db, { projectId: ctx.projectId, type: "admin_action", actor, action: "draft.edit", outputIds: [id] });
  return checkDraft(ctx, u!);
}

/** A-1: return with a reason; the writer rewrites the same draft as a new version. */
export async function returnDraft(ctx: AgentContext, actor: string, id: string, reason: string) {
  const d = await getDraft(ctx.db, ctx.projectId, id);
  if (!REVIEWABLE.includes(d.status as (typeof REVIEWABLE)[number])) throw conflict(`draft is ${d.status}`);
  await writeApproval(ctx.db, { projectId: ctx.projectId, targetType: "draft", targetId: id, actor, action: "return", reason });
  await ctx.db
    .update(drafts)
    .set({ status: "returned", returnReason: reason, updatedAt: Date.now() })
    .where(and(eq(drafts.projectId, ctx.projectId), eq(drafts.id, id)));
  if (!d.topicId) return getDraft(ctx.db, ctx.projectId, id);

  const channel = getChannel(d.channel)!;
  const { input, factList, project } = await writerInput(ctx, { topicId: d.topicId, channel, type: d.type, meta: d.meta ?? null, parentDraftId: d.parentDraftId });
  const previous = renderDraft(channel.id, { title: d.title, sentences: d.sentences, meta: d.meta ?? null, language: project.contentLanguage, domain: null });
  const written = await runAgent(ctx, "writer", `draft.rewrite by ${actor}`, reason, async (model) => {
    const res = await runWriter(ctx.model, model, { ...input, rewrite: { previous: `${previous.title ?? ""}\n${previous.body}`, reason } });
    return { result: res.output, outputIds: [id], usedModel: res.model, inputTokens: res.inputTokens, outputTokens: res.outputTokens };
  });
  const { sentences } = mapCitations(written, factList);
  const version = d.version + 1;
  const [u] = await ctx.db
    .update(drafts)
    .set({ title: written.title, sentences, version, status: "in_review", updatedAt: Date.now() })
    .where(and(eq(drafts.projectId, ctx.projectId), eq(drafts.id, id)))
    .returning();
  await ctx.db.insert(draftVersions).values({ projectId: ctx.projectId, draftId: id, version, sentences, author: "agent:writer" });
  await saveCitations(ctx.db, ctx.projectId, id, sentences);
  await recordMissingFacts(ctx.db, ctx.projectId, id, written.missingFacts);
  return checkDraft(ctx, u!);
}

/**
 * A-1/A-4: one approver's approval is enough. Blocked while any check fails (D-3).
 * Auto channels get a scheduled publication; manual channels wait for the approver to post.
 */
export async function approveDraft(ctx: AgentContext, actor: string, id: string, opts: { scheduledAt?: number | null } = {}) {
  const d = await getDraft(ctx.db, ctx.projectId, id);
  if (!REVIEWABLE.includes(d.status as (typeof REVIEWABLE)[number])) throw conflict(`draft is ${d.status}`);
  // Citations can go stale between the last check and now (a fact expired); re-check them.
  await recheckCitations(ctx.db, ctx.projectId, id);
  const fresh = await getDraft(ctx.db, ctx.projectId, id);
  // A model's drift verdict is advice for the approver (not yet reliable enough to block); the rest blocks.
  const issues = (fresh.checks?.issues ?? [{ kind: "channel_rule" as const, message: "Draft has not been checked" }]).filter((i) => !WARNING_KINDS.includes(i.kind));
  if (issues.length) throw conflict(`draft has ${issues.length} open issue(s): ${issues[0]!.message}`);

  const project = await getProject(ctx.db, ctx.projectId);
  const channel = getChannel(d.channel)!;
  const rendered = renderDraft(channel.id, { title: fresh.title, sentences: fresh.sentences, meta: fresh.meta ?? null, language: project.contentLanguage, domain: project.domain });
  const [latest] = await ctx.db
    .select({ author: draftVersions.author })
    .from(draftVersions)
    .where(eq(draftVersions.draftId, id))
    .orderBy(desc(draftVersions.version))
    .limit(1);
  const edited = !!latest && !latest.author.startsWith("agent:");
  await writeApproval(ctx.db, { projectId: ctx.projectId, targetType: "draft", targetId: id, actor, action: edited ? "approve_with_edits" : "approve" });

  const scheduledAt = opts.scheduledAt ?? fresh.scheduledAt ?? Date.now();
  await ctx.db
    .update(drafts)
    .set({ status: (await channelMode(ctx.db, ctx.projectId, channel.id)) === "auto" ? "scheduled" : "awaiting_manual", scheduledAt, updatedAt: Date.now() })
    .where(and(eq(drafts.projectId, ctx.projectId), eq(drafts.id, id)));
  const [pub] = await ctx.db
    .insert(publications)
    .values({ projectId: ctx.projectId, draftId: id, channel: channel.id, scheduledAt, title: rendered.title, body: rendered.body, status: "scheduled" })
    .returning();
  if (d.topicId) await setTopicStatus(ctx.db, ctx.projectId, d.topicId, "done");
  return { draft: await getDraft(ctx.db, ctx.projectId, id), publication: pub! };
}

/** A-3: drafts still unreviewed 24 hours after their planned time move to the next day; nothing is sent automatically. */
export async function deferOverdueDrafts(db: Db, now = Date.now()) {
  const overdue = await db
    .select({ id: drafts.id, projectId: drafts.projectId, scheduledAt: drafts.scheduledAt })
    .from(drafts)
    .where(inArray(drafts.status, ["in_review", "deferred"]));
  const day = 24 * 60 * 60 * 1000;
  const moved: string[] = [];
  for (const d of overdue) {
    if (!d.scheduledAt || d.scheduledAt + day > now) continue;
    const next = d.scheduledAt + (Math.floor((now - d.scheduledAt) / day) + 1) * day;
    await db.update(drafts).set({ status: "deferred", scheduledAt: next, updatedAt: now }).where(eq(drafts.id, d.id));
    await writeLog(db, { projectId: d.projectId, type: "agent_run", actor: "system:scheduler", action: "draft.deferred", outputIds: [d.id] });
    moved.push(d.id);
  }
  return moved;
}
