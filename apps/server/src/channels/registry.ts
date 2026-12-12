/**
 * Channel definitions (PRD §9.2). A channel knows how a draft is rendered for it,
 * which rules a draft must pass before review (D-5), and whether the system posts
 * it (auto) or hands the approver a manual posting pack (manual).
 */
import type { DraftSentence } from "../db/schema";

export type ChannelId = "x" | "reddit" | "hn" | "website";
export type DraftType = "article" | "short_post" | "discussion" | "announcement" | "changelog" | "reply";

export type RenderInput = {
  title: string | null;
  sentences: DraftSentence[];
  meta: Record<string, string> | null;
  language: string;
  /** Project website domain; links to it get UTM parameters (R-6). */
  domain: string | null;
};

export type Rendered = { title: string | null; body: string };

export type ChannelDef = {
  id: ChannelId;
  label: string;
  mode: "auto" | "manual";
  types: DraftType[];
  /** Instructions for the writer agent. */
  writerGuide: string;
  check(r: Rendered, meta: Record<string, string> | null): string[];
  /** Posting tips shown in the manual pack (R-3). */
  packHints?: string[];
};

const CJK = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/u;
const URL_RE = /https?:\/\/[^\s)]+/g;

/** X counts CJK characters as 2 and every URL as 23. */
export function xLength(text: string): number {
  let n = 0;
  const withoutUrls = text.replace(URL_RE, () => {
    n += 23;
    return "";
  });
  for (const ch of withoutUrls) n += CJK.test(ch) ? 2 : 1;
  return n;
}

function joiner(language: string) {
  return /^(zh|ja)/i.test(language) ? "" : " ";
}

/** Adds utm_source/utm_medium to links that point at the project's own site (R-6). */
export function addUtm(text: string, domain: string | null, source: string): string {
  if (!domain) return text;
  const host = domain.replace(/^https?:\/\//, "").replace(/\/.*$/, "").toLowerCase();
  return text.replace(URL_RE, (raw) => {
    try {
      const u = new URL(raw);
      const h = u.hostname.toLowerCase();
      if (h !== host && !h.endsWith(`.${host}`)) return raw;
      if (!u.searchParams.has("utm_source")) u.searchParams.set("utm_source", source);
      if (!u.searchParams.has("utm_medium")) u.searchParams.set("utm_medium", "social");
      return u.toString();
    } catch {
      return raw;
    }
  });
}

export function renderDraft(channel: ChannelId, input: RenderInput): Rendered {
  const j = joiner(input.language);
  const paragraphs: string[][] = [];
  for (const s of input.sentences) {
    if (s.para || paragraphs.length === 0) paragraphs.push([]);
    paragraphs[paragraphs.length - 1]!.push(s.text.trim());
  }
  const body = paragraphs.map((p) => p.join(j)).join("\n\n");
  return { title: input.title, body: addUtm(body, input.domain, channel) };
}

export const CHANNELS: Record<ChannelId, ChannelDef> = {
  x: {
    id: "x",
    label: "X",
    mode: "auto",
    types: ["short_post", "announcement", "reply"],
    writerGuide:
      "One post for X. At most 280 weighted characters (CJK characters count 2, each URL counts 23). No title. At most 2 hashtags. At most one link.",
    check(r) {
      const issues: string[] = [];
      const n = xLength(r.body);
      if (n > 280) issues.push(`Too long for X: ${n} of 280 weighted characters`);
      if (!r.body.trim()) issues.push("Post is empty");
      if ((r.body.match(URL_RE) ?? []).length > 1) issues.push("At most one link per post");
      return issues;
    },
  },
  reddit: {
    id: "reddit",
    label: "Reddit",
    mode: "manual",
    types: ["discussion", "announcement"],
    writerGuide:
      "A Reddit discussion post that a moderator would not remove as advertising. Title: a plain, specific question or observation the community cares about, not the product pitch and not the topic title copied (no clickbait, no emoji). Body: start from a problem or trade-off readers commonly face (framed as a question or general observation, never as the team's own story), share what the product does using only the facts, and end by asking the community something specific. Do not invent experiences, anecdotes, metrics or limitations; mention a limitation only if it is in the facts. Mention the product at most twice. No marketing language. Disclose the affiliation in the last sentence.",
    check(r, meta) {
      const issues: string[] = [];
      if (!r.title?.trim()) issues.push("Reddit posts need a title");
      if (r.title && r.title.length > 300) issues.push(`Title is ${r.title.length} of 300 characters`);
      if (r.body.length > 40000) issues.push("Body is over 40,000 characters");
      if (!meta?.subreddit) issues.push("Choose a target subreddit");
      return issues;
    },
    packHints: [
      "Read the subreddit rules and required flair before posting.",
      "Post from your own account and reply to early comments within the first hour.",
      "Paste the post link back here so the system can collect metrics.",
    ],
  },
  hn: {
    id: "hn",
    label: "Hacker News",
    mode: "manual",
    types: ["discussion", "announcement"],
    writerGuide:
      "A Hacker News submission: a factual title of at most 80 characters in the 'Show HN: ...' style when it is a launch, otherwise the plain title of the linked page. The body is the first comment by the submitter, plain and technical.",
    check(r) {
      const issues: string[] = [];
      if (!r.title?.trim()) issues.push("HN submissions need a title");
      if (r.title && r.title.length > 80) issues.push(`Title is ${r.title.length} of 80 characters`);
      return issues;
    },
    packHints: [
      "Submit at news.ycombinator.com/submit with the title exactly as written.",
      "Post the body as the first comment right after submitting.",
      "Do not ask anyone to upvote.",
    ],
  },
  website: {
    id: "website",
    label: "Website",
    // Committing to the site repository arrives in M4; until then the article is handed over.
    mode: "manual",
    types: ["article", "changelog"],
    writerGuide:
      "A long-form article for the project website, in Markdown-free plain sentences. Start with a one-sentence answer to the topic, then explain. Use paragraphs (mark the first sentence of each paragraph).",
    check(r) {
      return r.title?.trim() ? [] : ["Articles need a title"];
    },
    packHints: ["Add the article to the website repository. Connect the repository under Settings and approved articles open a pull request there instead."],
  },
};

export function getChannel(id: string): ChannelDef | undefined {
  return CHANNELS[id as ChannelId];
}
