import { DAY, clip, getJson, HOUR, type SignalInput, type SourceDef } from "./types";

type Release = { id: number; name: string | null; tag_name: string; html_url: string; body: string | null; published_at: string | null; draft: boolean };
type Pull = { number: number; title: string; html_url: string; body: string | null; merged_at: string | null };

export function releaseSignal(repo: string, r: Release): SignalInput {
  return {
    kind: "release",
    occurredAt: Date.parse(r.published_at ?? "") || Date.now(),
    summary: clip(`${repo} released ${r.name || r.tag_name}`, 300),
    url: r.html_url,
    dedupeKey: `gh:${repo}:release:${r.id}`,
    detail: r.body?.slice(0, 6000) ?? null,
  };
}

export function pullSignal(repo: string, p: Pull): SignalInput {
  return {
    kind: "release",
    occurredAt: Date.parse(p.merged_at ?? "") || Date.now(),
    summary: clip(`${repo} merged #${p.number}: ${p.title}`, 300),
    url: p.html_url,
    dedupeKey: `gh:${repo}:pr:${p.number}`,
    detail: p.body?.slice(0, 4000) ?? null,
  };
}

/** Releases and merged pull requests. Polled hourly; a webhook (see routes/hooks.ts) delivers them at once. */
export const github: SourceDef = {
  id: "github",
  label: "GitHub",
  everyMs: HOUR,
  params: [
    { key: "repo", label: "Repository", required: true, hint: "owner/name" },
    { key: "webhookSecret", label: "Webhook secret", hint: "Optional. Set the same secret on the repository webhook for instant delivery." },
  ],
  credentials: { fields: ["token"], optional: true },
  description: "Releases and merged pull requests.",
  async run({ params, credentials, cursor, now, fetch }) {
    const repo = params.repo!.trim();
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("repository must look like owner/name");
    const headers: Record<string, string> = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };
    if (credentials?.token) headers.authorization = `Bearer ${credentials.token}`;
    const since = Number(cursor?.since ?? now - 14 * 24 * HOUR);
    const base = `https://api.github.com/repos/${repo}`;
    const releases = await getJson<Release[]>(fetch, `${base}/releases?per_page=20`, headers);
    const pulls = await getJson<Pull[]>(fetch, `${base}/pulls?state=closed&sort=updated&direction=desc&per_page=50`, headers);
    const signals = [
      ...releases.filter((r) => !r.draft && Date.parse(r.published_at ?? "") > since).map((r) => releaseSignal(repo, r)),
      ...pulls.filter((p) => p.merged_at && Date.parse(p.merged_at) > since).map((p) => pullSignal(repo, p)),
    ];
    // E-1: star count for the results page, with the value from about a week before.
    const info = await getJson<{ stargazers_count?: number }>(fetch, base, headers).catch(() => null);
    const stars = info?.stargazers_count ?? (cursor?.stars as number | undefined) ?? null;
    const rolled = now - Number(cursor?.starsWeekAt ?? 0) >= 7 * DAY;
    return {
      signals,
      cursor: {
        since: now - HOUR,
        stars,
        starsWeekAgo: rolled ? (cursor?.stars ?? null) : (cursor?.starsWeekAgo ?? null),
        starsWeekAt: rolled ? now : cursor?.starsWeekAt,
      },
    };
  },
};
