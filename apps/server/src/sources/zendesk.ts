import { clip, DAY, getJson, type SourceDef } from "./types";

type Ticket = { id: number; subject: string | null; description: string | null; created_at: string };
type SearchPage = { results: Ticket[]; next_page: string | null };

const MAX_PAGES = 5; // 500 tickets a week is plenty to find the frequent questions.
const MAX_CHARS = 180_000; // the support import takes at most 200k characters

/**
 * Zendesk tickets created since the last run (§9.1 support logs). The source only reads
 * subject and first message; the collector scrubs personal data and has the collector
 * agent group them into frequent questions, the same way as a pasted log.
 */
export const zendesk: SourceDef = {
  id: "zendesk",
  label: "Zendesk",
  everyMs: 7 * DAY,
  params: [{ key: "subdomain", label: "Subdomain", required: true, hint: "The part before .zendesk.com" }],
  credentials: { fields: ["email", "apiToken"], optional: false },
  description: "New support tickets each week, grouped into frequent questions. Personal data is removed first.",
  async run({ params, credentials, cursor, now, fetch }) {
    const sub = (params.subdomain ?? "").trim().replace(/\.zendesk\.com.*$/, "").replace(/^https?:\/\//, "");
    if (!/^[a-z0-9-]+$/i.test(sub)) throw new Error("subdomain looks wrong");
    if (!credentials?.email || !credentials.apiToken) throw new Error("email and API token are required");
    const since = Number(cursor?.since ?? now - 7 * DAY);
    const auth = `Basic ${btoa(`${credentials.email}/token:${credentials.apiToken}`)}`;
    const day = new Date(since).toISOString().slice(0, 10);
    const q = new URLSearchParams({ query: `type:ticket created>=${day}`, sort_by: "created_at", sort_order: "asc", per_page: "100" });
    let url: string | null = `https://${sub}.zendesk.com/api/v2/search.json?${q}`;
    const lines: string[] = [];
    let size = 0;
    for (let i = 0; url && i < MAX_PAGES && size < MAX_CHARS; i++) {
      const page: SearchPage = await getJson<SearchPage>(fetch, url, { authorization: auth });
      for (const t of page.results) {
        if (Date.parse(t.created_at) < since || size >= MAX_CHARS) continue;
        size += (t.subject?.length ?? 0) + Math.min(t.description?.length ?? 0, 1500) + 12;
        lines.push(`--- ticket\n${clip(`${t.subject ?? ""}\n${t.description ?? ""}`.trim(), 1500)}`);
      }
      url = page.next_page && new URL(page.next_page).host === `${sub}.zendesk.com` ? page.next_page : null;
    }
    return { signals: [], supportLog: lines.length ? lines.join("\n") : undefined, cursor: { since: now } };
  },
};
