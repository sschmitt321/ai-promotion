/**
 * Website channel (PRD M4): an approved article becomes a pull request on the project's
 * website repository. The repository's own merge checks stay in charge: the system only
 * merges once every check has passed (mergeMode "auto"), or leaves the merge to a person
 * (mergeMode "manual"). It never pushes to the base branch directly.
 */
import type { PublishAdapter, PublishRequest, PublishResult } from "./types";

export type WebsiteParams = {
  /** owner/name */
  repo: string;
  /** Base branch; empty means the repository's default branch. */
  branch?: string;
  /** Folder for new articles, e.g. content/blog. */
  path?: string;
  format?: "md" | "mdx";
  /** Public URL of an article, with {slug}, e.g. https://freeui.dev/blog/{slug}. */
  urlPattern?: string;
  mergeMode?: "auto" | "manual";
};
export type WebsiteCredentials = { token: string };

export type MergeState =
  | { state: "merged"; url: string }
  | { state: "waiting"; reason: string }
  | { state: "failed"; reason: string };

const API = "https://api.github.com";
const FAILED = new Set(["failure", "cancelled", "timed_out", "action_required", "startup_failure", "stale"]);

export function slugify(title: string | null, now = new Date()): string {
  const s = (title ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  // Titles without Latin letters (Chinese, Japanese) get a dated slug.
  return s.length >= 3 ? s : `post-${now.toISOString().slice(0, 10).replace(/-/g, "")}`;
}

function yamlString(s: string) {
  return JSON.stringify(s);
}

/** Markdown file with front matter. The body is already paragraphs of plain sentences. */
export function articleFile(req: PublishRequest, now = new Date()): string {
  const firstSentence = req.body.split(/\n\n/)[0]!.split(/(?<=[.!?。！？])\s*/)[0]!.trim();
  return [
    "---",
    `title: ${yamlString(req.title ?? "Untitled")}`,
    `date: ${now.toISOString().slice(0, 10)}`,
    `description: ${yamlString(firstSentence.slice(0, 200))}`,
    "---",
    "",
    req.body.trim(),
    "",
  ].join("\n");
}

function b64(s: string) {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** externalId is "<pr number>:<slug>" so the cron can build the public URL after the merge. */
export function parseExternalId(id: string) {
  const [n, ...rest] = id.split(":");
  return { number: Number(n), slug: rest.join(":") };
}

export class WebsiteAdapter implements PublishAdapter {
  id = "website";
  constructor(
    private params: WebsiteParams,
    private creds: WebsiteCredentials,
    private fetchImpl: typeof fetch = (...a) => fetch(...a),
  ) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(params.repo ?? "")) throw new Error("website connection needs repo as owner/name");
  }

  private async gh<T = any>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
    const res = await this.fetchImpl(`${API}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.creds.token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "ai-promotion",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    return { status: res.status, data };
  }

  private async must<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    const r = await this.gh<T>(method, path, body);
    if (r.status >= 300) throw new Error(`GitHub ${method} ${path.split("?")[0]} → ${r.status}: ${(r.data as any)?.message ?? ""}`.slice(0, 300));
    return r.data;
  }

  private repoPath(p = "") {
    return `/repos/${this.params.repo}${p}`;
  }

  private async baseBranch(): Promise<string> {
    if (this.params.branch) return this.params.branch;
    const repo = await this.must(`GET`, this.repoPath());
    return repo.default_branch as string;
  }

  publicUrl(slug: string, fallback: string) {
    return this.params.urlPattern ? this.params.urlPattern.replace("{slug}", slug) : fallback;
  }

  async publish(req: PublishRequest): Promise<PublishResult> {
    const now = new Date();
    const base = await this.baseBranch();
    const ref = await this.must(`GET`, this.repoPath(`/git/ref/heads/${encodeURIComponent(base)}`));
    const dir = (this.params.path ?? "content/blog").replace(/^\/+|\/+$/g, "");
    const ext = this.params.format === "mdx" ? "mdx" : "md";

    let slug = slugify(req.title, now);
    // Never overwrite an existing article: add a short suffix until the name is free.
    for (let i = 0; i < 5; i++) {
      const exists = await this.gh(`GET`, this.repoPath(`/contents/${dir}/${slug}.${ext}?ref=${encodeURIComponent(base)}`));
      if (exists.status === 404) break;
      slug = `${slugify(req.title, now)}-${crypto.randomUUID().slice(0, 4)}`;
    }

    const branch = `ai-promotion/${slug}-${Date.now().toString(36)}`;
    await this.must(`POST`, this.repoPath(`/git/refs`), { ref: `refs/heads/${branch}`, sha: ref.object.sha });
    await this.must(`PUT`, this.repoPath(`/contents/${dir}/${slug}.${ext}`), {
      message: `Add article: ${req.title ?? slug}`,
      content: b64(articleFile(req, now)),
      branch,
    });
    const pr = await this.must(`POST`, this.repoPath(`/pulls`), {
      title: `Article: ${req.title ?? slug}`,
      head: branch,
      base,
      body: `Approved in AI Promotion. ${this.params.mergeMode === "manual" ? "Merge it to publish." : "It merges automatically once every check passes."}`,
    });
    return { externalId: `${pr.number}:${slug}`, url: pr.html_url, pending: true };
  }

  /** Called by the cron while a publication is "merging". */
  async checkMerge(externalId: string): Promise<MergeState> {
    const { number, slug } = parseExternalId(externalId);
    const pr = await this.must(`GET`, this.repoPath(`/pulls/${number}`));
    if (pr.merged) return { state: "merged", url: this.publicUrl(slug, pr.html_url) };
    if (pr.state === "closed") return { state: "failed", reason: "the pull request was closed without merging" };

    const sha = pr.head.sha as string;
    const runs = await this.must(`GET`, this.repoPath(`/commits/${sha}/check-runs?per_page=100`));
    const status = await this.must(`GET`, this.repoPath(`/commits/${sha}/status`));
    const failedRun = (runs.check_runs ?? []).find((r: any) => r.status === "completed" && FAILED.has(r.conclusion));
    if (failedRun) return { state: "failed", reason: `check "${failedRun.name}" ${failedRun.conclusion}` };
    if (status.state === "failure" || status.state === "error") return { state: "failed", reason: `commit status ${status.state}` };
    const running = (runs.check_runs ?? []).some((r: any) => r.status !== "completed") || (status.state === "pending" && status.total_count > 0);
    if (running) return { state: "waiting", reason: "checks are running" };

    if (this.params.mergeMode === "manual") return { state: "waiting", reason: "waiting for a person to merge" };
    const m = await this.gh(`PUT`, this.repoPath(`/pulls/${number}/merge`), { merge_method: "squash" });
    if (m.status === 200) return { state: "merged", url: this.publicUrl(slug, pr.html_url) };
    // 405/409: branch protection (required reviews, out-of-date branch). The repo decides; we wait.
    if (m.status === 405 || m.status === 409) return { state: "waiting", reason: (m.data as any)?.message ?? "not mergeable yet" };
    throw new Error(`GitHub merge → ${m.status}: ${(m.data as any)?.message ?? ""}`);
  }

  /** Withdrawing closes the pull request if it is still open. A merged article stays. */
  async remove(externalId: string) {
    const { number } = parseExternalId(externalId);
    const pr = await this.must(`GET`, this.repoPath(`/pulls/${number}`));
    if (pr.state === "open") await this.must(`PATCH`, this.repoPath(`/pulls/${number}`), { state: "closed" });
  }

  async test() {
    const repo = await this.must(`GET`, this.repoPath());
    if (repo.permissions && !repo.permissions.push) throw new Error(`token cannot push to ${repo.full_name}`);
    return repo.full_name as string;
  }
}
