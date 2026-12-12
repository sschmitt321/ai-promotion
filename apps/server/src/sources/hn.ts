import { clip, getJson, HOUR, type SourceDef } from "./types";

type Hit = { objectID: string; title: string | null; url: string | null; points: number | null; num_comments: number | null; created_at_i: number; story_text?: string | null };

/** Hacker News discussions that mention the project's keywords, through the public Algolia search. */
export const hackerNews: SourceDef = {
  id: "hn",
  label: "Hacker News",
  everyMs: 6 * HOUR,
  params: [{ key: "minPoints", label: "Minimum points", hint: "Ignore stories below this score (default 5)." }],
  credentials: { fields: [], optional: true },
  description: "Stories that match the project's keywords.",
  async run({ params, cursor, keywords, now, fetch }) {
    if (!keywords.length) return { signals: [], cursor };
    const since = Number(cursor?.since ?? Math.floor((now - 7 * 24 * HOUR) / 1000));
    const minPoints = Number(params.minPoints || 5);
    const signals = [];
    for (const kw of keywords.slice(0, 10)) {
      const q = new URLSearchParams({ query: kw, tags: "story", numericFilters: `created_at_i>${since}`, hitsPerPage: "30" });
      const data = await getJson<{ hits: Hit[] }>(fetch, `https://hn.algolia.com/api/v1/search_by_date?${q}`);
      for (const h of data.hits) {
        if ((h.points ?? 0) < minPoints || !h.title) continue;
        signals.push({
          kind: "discussion" as const,
          occurredAt: h.created_at_i * 1000,
          summary: clip(`HN: ${h.title} (${h.points ?? 0} points, ${h.num_comments ?? 0} comments)`, 300),
          url: `https://news.ycombinator.com/item?id=${h.objectID}`,
          dedupeKey: `hn:${h.objectID}`,
          detail: [h.url, h.story_text].filter(Boolean).join("\n").slice(0, 4000) || null,
        });
      }
    }
    // Look back a little to catch stories whose points grew past the threshold.
    return { signals, cursor: { since: Math.floor(now / 1000) - 24 * 3600 } };
  },
};
