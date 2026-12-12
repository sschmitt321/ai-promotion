import { clip, DAY, getJson, type SourceDef } from "./types";

type RichText = { plain_text: string };
type Block = { id: string; type: string; has_children?: boolean; [k: string]: unknown };
type Children = { results: Block[]; has_more: boolean; next_cursor: string | null };

const NOTION_VERSION = "2022-06-28";

function blockText(b: Block): string {
  const body = b[b.type] as { rich_text?: RichText[]; title?: string } | undefined;
  if (body?.rich_text) return body.rich_text.map((t) => t.plain_text).join("");
  if (b.type === "child_page" && body?.title) return body.title;
  return "";
}

/** Plain text of a page, one line per block (two levels deep, enough for product pages). */
export async function pageLines(f: typeof fetch, token: string, pageId: string): Promise<string[]> {
  const headers = { authorization: `Bearer ${token}`, "notion-version": NOTION_VERSION };
  const lines: string[] = [];
  async function walk(id: string, depth: number) {
    let cursor: string | null = null;
    do {
      const q: string = cursor ? `?page_size=100&start_cursor=${cursor}` : "?page_size=100";
      const page: Children = await getJson<Children>(f, `https://api.notion.com/v1/blocks/${id}/children${q}`, headers);
      for (const b of page.results) {
        const t = blockText(b).trim();
        if (t) lines.push(t);
        if (b.has_children && depth < 2 && b.type !== "child_page") await walk(b.id, depth + 1);
      }
      cursor = page.has_more ? page.next_cursor : null;
    } while (cursor);
  }
  await walk(pageId.replace(/-/g, ""), 0);
  return lines;
}

/** Short stable hash of one line, so the cursor stays small. */
async function lineHash(s: string) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return [...d.slice(0, 6)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Notion product pages, compared daily. New or changed lines become a product-change signal. */
export const notion: SourceDef = {
  id: "notion",
  label: "Notion",
  everyMs: DAY,
  params: [{ key: "pageIds", label: "Page IDs", required: true, hint: "Comma separated. Share each page with the integration first." }],
  credentials: { fields: ["token"], optional: false },
  description: "Changes to product pages; new lines are split into pending facts.",
  async run({ params, credentials, cursor, now, fetch }) {
    const ids = params.pageIds!.split(/[\s,]+/).filter(Boolean);
    const prev = (cursor?.pages ?? {}) as Record<string, string[]>;
    const next: Record<string, string[]> = {};
    const signals = [];
    for (const id of ids.slice(0, 20)) {
      const lines = await pageLines(fetch, credentials!.token!, id);
      const hashes = await Promise.all(lines.map(lineHash));
      next[id] = hashes;
      const old = prev[id];
      if (!old) continue; // First run only records the baseline.
      const seen = new Set(old);
      const added = lines.filter((_, i) => !seen.has(hashes[i]!));
      const removed = old.length - hashes.filter((h) => old.includes(h)).length;
      if (!added.length && !removed) continue;
      signals.push({
        kind: "product_change" as const,
        occurredAt: now,
        summary: clip(`Notion page changed: ${added.length} new or edited lines, ${removed} removed. ${added[0] ?? ""}`, 300),
        url: `https://www.notion.so/${id.replace(/-/g, "")}`,
        dedupeKey: `notion:${id}:${hashes.join("").slice(0, 64)}`,
        detail: added.join("\n").slice(0, 8000),
      });
    }
    return { signals, cursor: { pages: next } };
  },
};
