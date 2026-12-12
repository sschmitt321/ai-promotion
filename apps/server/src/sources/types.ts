/**
 * Input sources (PRD §9.1). Every source turns what it reads into the same signal record:
 * source, time, summary, link, project. Deduplication happens here, through `dedupeKey`.
 */
export type SignalKind = "release" | "product_change" | "metric" | "discussion" | "search" | "support";

export type SignalInput = {
  kind: SignalKind;
  occurredAt: number;
  summary: string;
  url: string | null;
  /** Stable per source item, so the same item is never stored twice. */
  dedupeKey: string;
  /** Raw text from the source; untrusted. */
  detail?: string | null;
};

export type SourceParam = { key: string; label: string; required?: boolean; hint?: string };

export type SourceRun = {
  params: Record<string, string>;
  credentials: Record<string, string> | null;
  /** Where the previous run left off. */
  cursor: Record<string, unknown> | null;
  /** Project keywords (T-10), for sources that search. */
  keywords: string[];
  now: number;
  fetch: typeof fetch;
};

export type SourceResult = {
  signals: SignalInput[];
  cursor: Record<string, unknown> | null;
  /** Raw support conversations; the collector scrubs and groups them into support signals. */
  supportLog?: string;
};

export type SourceDef = {
  id: string;
  label: string;
  /** How often the collector runs it. */
  everyMs: number;
  params: SourceParam[];
  credentials: { fields: string[]; optional: boolean };
  /** Short description of what it collects, for the settings page. */
  description: string;
  run(r: SourceRun): Promise<SourceResult>;
};

/** Thrown on HTTP 429/503 so the collector backs off instead of losing the run (§9.3). */
export class RateLimitedError extends Error {
  constructor(
    message: string,
    public retryAfterMs: number,
  ) {
    super(message);
  }
}

export const HOUR = 3600_000;
export const DAY = 24 * HOUR;

/** GET JSON with rate-limit handling shared by all sources. */
export async function getJson<T>(f: typeof fetch, url: string, headers: Record<string, string> = {}, init: RequestInit = {}): Promise<T> {
  const res = await f(url, { ...init, headers: { accept: "application/json", "user-agent": "ai-promotion-collector", ...headers } });
  if (res.status === 429 || res.status === 503) {
    const after = Number(res.headers.get("retry-after"));
    throw new RateLimitedError(`${new URL(url).host} rate limited (${res.status})`, Number.isFinite(after) && after > 0 ? after * 1000 : 15 * 60_000);
  }
  if (!res.ok) throw new Error(`${new URL(url).host} ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as T;
}

export const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
