/**
 * Reads post numbers through twitterapi.io instead of the official X API (decision 2026-12-12).
 * Posting stays on the official API. GET /twitter/tweets?tweet_ids=… with X-API-Key; up to
 * 50 ids a call; billed per id requested, found or not.
 */
import type { PostMetrics } from "./types";

export const TWITTERAPI_USD_PER_ID = 0.00015;
const BATCH = 50;

type Tweet = { id: string; viewCount?: number; likeCount?: number; retweetCount?: number; replyCount?: number; quoteCount?: number; bookmarkCount?: number };

export async function twitterapiMetrics(apiKey: string, ids: string[], f: typeof fetch = (i, init) => fetch(i, init)): Promise<Record<string, PostMetrics>> {
  const out: Record<string, PostMetrics> = {};
  for (let i = 0; i < ids.length; i += BATCH) {
    const q = new URLSearchParams({ tweet_ids: ids.slice(i, i + BATCH).join(",") });
    const res = await f(`https://api.twitterapi.io/twitter/tweets?${q}`, { headers: { "X-API-Key": apiKey, accept: "application/json" } });
    if (!res.ok) throw new Error(`twitterapi.io ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = (await res.json()) as { tweets?: Tweet[]; status?: string; msg?: string };
    if (data.status === "error") throw new Error(`twitterapi.io: ${data.msg ?? "error"}`);
    for (const t of data.tweets ?? []) {
      const n = (x: number | undefined) => (typeof x === "number" ? x : 0);
      out[String(t.id)] = {
        impressions: typeof t.viewCount === "number" ? t.viewCount : null,
        // Link clicks are only in X's own analytics for the account owner.
        clicks: null,
        engagements: n(t.likeCount) + n(t.retweetCount) + n(t.replyCount) + n(t.quoteCount) + n(t.bookmarkCount),
        raw: { views: n(t.viewCount), likes: n(t.likeCount), reposts: n(t.retweetCount), replies: n(t.replyCount), quotes: n(t.quoteCount), bookmarks: n(t.bookmarkCount) },
      };
    }
  }
  return out;
}
