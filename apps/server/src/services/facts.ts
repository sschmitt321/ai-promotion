import { and, desc, eq, inArray, lte, max, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { draftCitations, drafts, FACT_STATUS, facts, listItems, LIST_ITEM_TYPE } from "../db/schema";
import { badRequest, conflict, notFound } from "../lib/errors";
import { splitFacts } from "../agents/factSplitter";
import { runAgent, type AgentContext } from "../agents/runner";
import { writeApproval, writeLog } from "./audit";
import { flagDraftsCiting } from "./drafts";

export type FactStatus = (typeof FACT_STATUS)[number];
type FactRow = typeof facts.$inferSelect;

const UNPUBLISHED = ["generating", "in_review", "approved", "scheduled", "deferred", "awaiting_manual"] as const;

export async function listFacts(db: Db, projectId: string, status?: FactStatus) {
  const where = status ? and(eq(facts.projectId, projectId), eq(facts.status, status)) : eq(facts.projectId, projectId);
  const rows = await db.select().from(facts).where(where).orderBy(desc(facts.seq));
  // F-7: citation counts.
  const counts = await db
    .select({ factId: draftCitations.factId, n: sql<number>`count(distinct ${draftCitations.draftId})` })
    .from(draftCitations)
    .where(eq(draftCitations.projectId, projectId))
    .groupBy(draftCitations.factId);
  const byFact = new Map(counts.map((c) => [c.factId, Number(c.n)]));
  return rows.map((f) => ({ ...f, citationCount: byFact.get(f.id) ?? 0 }));
}

export async function getFact(db: Db, projectId: string, id: string): Promise<FactRow> {
  const [f] = await db.select().from(facts).where(and(eq(facts.projectId, projectId), eq(facts.id, id)));
  if (!f) throw notFound("fact not found");
  return f;
}

async function nextSeq(db: Db, projectId: string, n = 1): Promise<number[]> {
  const [row] = await db.select({ m: max(facts.seq) }).from(facts).where(eq(facts.projectId, projectId));
  const start = (row?.m ?? 0) + 1;
  return Array.from({ length: n }, (_, i) => start + i);
}

export type NewFact = { statement: string; category?: string | null; sourceUrl?: string | null; expiresAt?: number | null };

/**
 * F-3: agents may only submit pending facts. Humans (approver/admin) may submit
 * and verify in one step with `verify: true`.
 */
export async function createFacts(
  db: Db,
  projectId: string,
  submittedBy: string,
  items: NewFact[],
  opts: { verify?: boolean; isAgent?: boolean } = {},
) {
  if (items.length === 0) return [];
  if (opts.isAgent && opts.verify) throw badRequest("agents cannot verify facts");
  if (opts.isAgent) {
    // Importing the same material twice should not double the library: skip statements already
    // pending or verified (case and spacing ignored), and repeats within the batch.
    const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ").replace(/[.。]$/, "");
    const existing = await db
      .select({ statement: facts.statement })
      .from(facts)
      .where(and(eq(facts.projectId, projectId), inArray(facts.status, ["pending", "verified"])));
    const seen = new Set(existing.map((f) => norm(f.statement)));
    items = items.filter((it) => {
      const k = norm(it.statement);
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    if (items.length === 0) return [];
  }
  const seqs = await nextSeq(db, projectId, items.length);
  const now = Date.now();
  const values = items.map((it, i) => ({
        projectId,
        seq: seqs[i]!,
        statement: it.statement.trim(),
        category: it.category ?? null,
        sourceUrl: it.sourceUrl ?? null,
        expiresAt: it.expiresAt ?? null,
        submittedBy,
        status: opts.verify ? ("verified" as const) : ("pending" as const),
        verifiedBy: opts.verify ? submittedBy : null,
        verifiedAt: opts.verify ? now : null,
      }));
  // D1 allows at most 100 bound parameters per statement, so insert in small chunks.
  const rows: FactRow[] = [];
  for (let i = 0; i < values.length; i += 8) {
    rows.push(...(await db.insert(facts).values(values.slice(i, i + 8)).returning()));
  }
  if (opts.verify) {
    for (const f of rows) {
      await writeApproval(db, { projectId, targetType: "fact", targetId: f.id, actor: submittedBy, action: "verify" });
    }
  }
  return rows;
}

export async function editFact(
  db: Db,
  projectId: string,
  actor: string,
  id: string,
  patch: Partial<Pick<FactRow, "statement" | "category" | "sourceUrl" | "expiresAt">>,
) {
  const before = await getFact(db, projectId, id);
  if (before.status === "expired") throw conflict("expired facts cannot be edited; create a new one");
  const [after] = await db
    .update(facts)
    .set({ ...patch, updatedAt: Date.now() })
    .where(and(eq(facts.projectId, projectId), eq(facts.id, id)))
    .returning();
  const diff = Object.fromEntries(
    Object.keys(patch).map((k) => [k, { from: before[k as keyof FactRow], to: after![k as keyof FactRow] }]),
  );
  await writeLog(db, { projectId, type: "admin_action", actor, action: "fact.edit", inputSummary: `F-${before.seq}`, outputIds: [id] });
  await writeApproval(db, { projectId, targetType: "fact", targetId: id, actor, action: "approve_with_edits", diff });
  // A human edit to a verified fact re-confirms it under the editor's name.
  if (before.status === "verified") {
    const [v] = await db
      .update(facts)
      .set({ verifiedBy: actor, verifiedAt: Date.now() })
      .where(and(eq(facts.projectId, projectId), eq(facts.id, id)))
      .returning();
    return v!;
  }
  return after!;
}

export async function verifyFact(db: Db, projectId: string, actor: string, id: string) {
  const f = await getFact(db, projectId, id);
  if (f.status === "verified") return f;
  if (f.expiresAt && f.expiresAt <= Date.now()) throw badRequest("set a future expiry date before verifying");
  const [v] = await db
    .update(facts)
    .set({ status: "verified", verifiedBy: actor, verifiedAt: Date.now(), updatedAt: Date.now() })
    .where(and(eq(facts.projectId, projectId), eq(facts.id, id)))
    .returning();
  await writeApproval(db, { projectId, targetType: "fact", targetId: id, actor, action: "verify" });
  return v!;
}

/** Drafts that are not yet published and cite this fact (F-5). */
export async function unpublishedDraftsCiting(db: Db, projectId: string, factId: string) {
  const rows = await db
    .selectDistinct({ id: drafts.id })
    .from(draftCitations)
    .innerJoin(drafts, eq(drafts.id, draftCitations.draftId))
    .where(
      and(eq(draftCitations.projectId, projectId), eq(draftCitations.factId, factId), inArray(drafts.status, [...UNPUBLISHED])),
    );
  return rows.map((r) => r.id);
}

export async function invalidateFact(db: Db, projectId: string, actor: string, id: string, reason: string) {
  await getFact(db, projectId, id);
  const [v] = await db
    .update(facts)
    .set({ status: "expired", updatedAt: Date.now() })
    .where(and(eq(facts.projectId, projectId), eq(facts.id, id)))
    .returning();
  await writeApproval(db, { projectId, targetType: "fact", targetId: id, actor, action: "invalidate", reason });
  return { fact: v!, affectedDrafts: await flagDraftsCiting(db, projectId, id) };
}

/** F-5: verified facts past their expiry date go back to pending. Run from the cron. */
export async function expireDueFacts(db: Db, now = Date.now()) {
  const due = await db
    .update(facts)
    .set({ status: "pending", updatedAt: now })
    .where(and(eq(facts.status, "verified"), lte(facts.expiresAt, now)))
    .returning({ id: facts.id, projectId: facts.projectId, seq: facts.seq });
  for (const f of due) {
    await writeLog(db, {
      projectId: f.projectId,
      type: "agent_run",
      actor: "system:scheduler",
      action: "fact.expired",
      inputSummary: `F-${f.seq}`,
      outputIds: [f.id],
    });
    await flagDraftsCiting(db, f.projectId, f.id);
  }
  return due;
}

/** F-4: paste text or Markdown; the fact-splitter agent turns it into pending facts. */
export async function importFacts(ctx: AgentContext, actor: string, material: string) {
  const text = material.trim();
  if (!text) throw badRequest("nothing to import");
  if (text.length > 200_000) throw badRequest("material is too long; split it into smaller parts");
  return runAgent(ctx, "fact_splitter", `fact.import by ${actor}`, text, async (model) => {
    const res = await splitFacts(ctx, model, text);
    const created = await createFacts(
      ctx.db,
      ctx.projectId,
      "agent:fact_splitter",
      res.output.facts.filter((f) => f.statement.trim()),
      { isAgent: true },
    );
    return {
      result: created,
      outputIds: created.map((f) => f.id),
      usedModel: res.model,
      inputTokens: res.inputTokens,
      outputTokens: res.outputTokens,
    };
  });
}

// ---------- 清单项（关键词、问题、禁用说法、禁区主题） ----------
export type ListItemType = (typeof LIST_ITEM_TYPE)[number];

export function listListItems(db: Db, projectId: string, type?: ListItemType) {
  const where = type ? and(eq(listItems.projectId, projectId), eq(listItems.type, type)) : eq(listItems.projectId, projectId);
  return db.select().from(listItems).where(where).orderBy(listItems.createdAt);
}

export async function addListItem(db: Db, projectId: string, actor: string, type: ListItemType, content: string) {
  const [row] = await db.insert(listItems).values({ projectId, type, content: content.trim() }).returning();
  await writeLog(db, { projectId, type: "admin_action", actor, action: `list.${type}.add`, inputSummary: content, outputIds: [row!.id] });
  return row!;
}

export async function setListItemEnabled(db: Db, projectId: string, actor: string, id: string, enabled: boolean) {
  const [row] = await db
    .update(listItems)
    .set({ enabled })
    .where(and(eq(listItems.projectId, projectId), eq(listItems.id, id)))
    .returning();
  if (!row) throw notFound("list item not found");
  await writeLog(db, { projectId, type: "admin_action", actor, action: `list.${row.type}.${enabled ? "enable" : "disable"}`, outputIds: [id] });
  return row;
}

/**
 * S-6: financial projects start with these banned phrase rules. Approvers can edit them.
 */
export const DEFAULT_FINANCE_BANNED = [
  "Return promises (guaranteed yield, risk-free returns, can't lose)",
  "Compliance promises (licensed, fully compliant) unless backed by a verified fact",
  "Unproven security claims (100% safe, can never be hacked, zero risk)",
]
