import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client";
import { listItems, SIGNAL_STATUS, signals, tasks } from "../db/schema";
import type { SignalInput } from "../sources/types";

export type SignalStatus = (typeof SIGNAL_STATUS)[number];

export async function enabledListItems(db: Db, projectId: string, type: "keyword" | "question" | "banned_topic" | "banned_phrase") {
  const rows = await db
    .select({ content: listItems.content })
    .from(listItems)
    .where(and(eq(listItems.projectId, projectId), eq(listItems.type, type), eq(listItems.enabled, true)));
  return rows.map((r) => r.content.trim()).filter(Boolean);
}

/** T-8: an off-limits topic is touched when its words appear in the signal (case-insensitive). */
export function matchBannedTopic(text: string, banned: string[]): string | null {
  const t = text.toLowerCase();
  return banned.find((b) => t.includes(b.toLowerCase())) ?? null;
}

/**
 * Stores signals, skipping ones already seen (dedupe key per project). Signals that touch an
 * off-limits topic are kept for the record, never become topics, and alert the approver (T-8).
 */
export async function ingestSignals(db: Db, projectId: string, source: string, inputs: SignalInput[]) {
  if (!inputs.length) return [];
  const banned = await enabledListItems(db, projectId, "banned_topic");
  const inserted: (typeof signals.$inferSelect)[] = [];
  for (const s of inputs) {
    const hit = matchBannedTopic(`${s.summary}\n${s.detail ?? ""}`, banned);
    const rows = await db
      .insert(signals)
      .values({
        projectId,
        source,
        kind: s.kind,
        occurredAt: s.occurredAt,
        summary: s.summary,
        url: s.url,
        dedupeKey: s.dedupeKey,
        detail: s.detail ?? null,
        status: hit ? "alerted" : "new",
        bannedTopic: hit,
      })
      .onConflictDoNothing()
      .returning();
    if (rows[0]) {
      inserted.push(rows[0]);
      if (hit) {
        await db.insert(tasks).values({ projectId, type: "signal_alert", title: `Off-limits topic "${hit}": ${s.summary}`.slice(0, 300), relatedId: rows[0].id });
      }
    }
  }
  return inserted;
}

export function listSignals(db: Db, projectId: string, opts: { status?: SignalStatus[]; source?: string; limit?: number } = {}) {
  const conds = [eq(signals.projectId, projectId)];
  if (opts.status?.length) conds.push(inArray(signals.status, opts.status));
  if (opts.source) conds.push(eq(signals.source, opts.source));
  return db
    .select()
    .from(signals)
    .where(and(...conds))
    .orderBy(desc(signals.occurredAt))
    .limit(opts.limit ?? 200);
}

export async function setSignalStatus(db: Db, projectId: string, ids: string[], status: SignalStatus) {
  for (let i = 0; i < ids.length; i += 50) {
    await db.update(signals).set({ status }).where(and(eq(signals.projectId, projectId), inArray(signals.id, ids.slice(i, i + 50))));
  }
}
