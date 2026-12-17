/**
 * Launch kits: launch material in, copy-ready posts out. Posting stays manual: each post
 * carries a prefilled submit link for its platform, and the person pastes and sends.
 */
import { and, desc, eq } from "drizzle-orm";
import { runLaunchWriter, type LaunchWriterOutput } from "../agents/launchWriter";
import { runAgent, type AgentContext } from "../agents/runner";
import type { Db } from "../db/client";
import { facts, launchKits, type LaunchLink, type LaunchMedia, type LaunchPost, type LaunchScheduleItem } from "../db/schema";
import { badRequest, conflict, notFound } from "../lib/errors";
import { writeLog } from "./audit";
import { getProject } from "./projects";
import { enabledListItems } from "./signals";

export type LaunchKitInput = {
  name: string;
  language?: string;
  url?: string | null;
  material?: string;
  links?: LaunchLink[];
  media?: LaunchMedia[];
  platforms: { hn: boolean; x: boolean; subreddits: string[] };
  notes?: string | null;
  useFacts?: boolean;
};

type Kit = typeof launchKits.$inferSelect;

/** Subreddit names as typed ("r/webdev", "/r/webdev/", "webdev") → "webdev", deduplicated. */
export function cleanSubreddits(list: string[]): string[] {
  const out: string[] = [];
  for (const raw of list) {
    const s = raw.trim().replace(/^\/?r\//i, "").replace(/\/+$/, "");
    if (!s) continue;
    if (!/^[A-Za-z0-9_]{2,21}$/.test(s)) throw badRequest(`not a subreddit name: ${raw}`);
    if (!out.some((x) => x.toLowerCase() === s.toLowerCase())) out.push(s);
  }
  return out;
}

/** The page that opens the platform's submit form with the post filled in. */
export function submitUrl(post: LaunchPost): string {
  const p = new URLSearchParams();
  if (post.platform === "hn") {
    if (post.url) p.set("u", post.url);
    if (post.title) p.set("t", post.title);
    return `https://news.ycombinator.com/submitlink?${p}`;
  }
  if (post.platform === "x") {
    p.set("text", post.parts[0]?.text ?? post.body ?? "");
    return `https://x.com/intent/post?${p}`;
  }
  const sub = encodeURIComponent(post.target);
  if (post.url) {
    p.set("url", post.url);
    if (post.title) p.set("title", post.title);
  } else {
    p.set("selftext", "true");
    if (post.title) p.set("title", post.title);
    if (post.body) p.set("text", post.body);
  }
  return `https://www.reddit.com/r/${sub}/submit?${p}`;
}

/** The kit as the API returns it: every post gets its submit link. */
export function present(kit: Kit) {
  return { ...kit, posts: kit.posts.map((post) => ({ ...post, submitUrl: submitUrl(post) })) };
}

export async function listKits(db: Db, projectId: string) {
  const rows = await db.select().from(launchKits).where(eq(launchKits.projectId, projectId)).orderBy(desc(launchKits.createdAt));
  return rows.map(present);
}

async function loadKit(db: Db, projectId: string, id: string) {
  const [kit] = await db.select().from(launchKits).where(and(eq(launchKits.projectId, projectId), eq(launchKits.id, id)));
  if (!kit) throw notFound("launch kit not found");
  return kit;
}

export async function getKit(db: Db, projectId: string, id: string) {
  return present(await loadKit(db, projectId, id));
}

function checkPlatforms(p: LaunchKitInput["platforms"]) {
  const platforms = { hn: p.hn, x: p.x, subreddits: cleanSubreddits(p.subreddits) };
  if (!platforms.hn && !platforms.x && platforms.subreddits.length === 0) throw badRequest("choose at least one platform");
  return platforms;
}

export async function createKit(db: Db, projectId: string, actor: string, input: LaunchKitInput) {
  const [kit] = await db
    .insert(launchKits)
    .values({
      projectId,
      name: input.name,
      language: input.language ?? "en",
      url: input.url ?? null,
      material: input.material ?? "",
      links: input.links ?? [],
      media: input.media ?? [],
      platforms: checkPlatforms(input.platforms),
      notes: input.notes ?? null,
      useFacts: input.useFacts ?? true,
      createdBy: actor,
    })
    .returning();
  await writeLog(db, { projectId, type: "admin_action", actor, action: "launch.create", inputSummary: input.name, outputIds: [kit!.id] });
  return present(kit!);
}

export async function updateKit(db: Db, projectId: string, actor: string, id: string, input: Partial<LaunchKitInput>) {
  await loadKit(db, projectId, id);
  const { platforms, ...rest } = input;
  const [kit] = await db
    .update(launchKits)
    .set({ ...rest, ...(platforms ? { platforms: checkPlatforms(platforms) } : {}), updatedAt: Date.now() })
    .where(and(eq(launchKits.projectId, projectId), eq(launchKits.id, id)))
    .returning();
  await writeLog(db, { projectId, type: "admin_action", actor, action: "launch.update", inputSummary: kit!.name, outputIds: [id] });
  return present(kit!);
}

export async function deleteKit(db: Db, projectId: string, actor: string, id: string) {
  const kit = await loadKit(db, projectId, id);
  await db.delete(launchKits).where(and(eq(launchKits.projectId, projectId), eq(launchKits.id, id)));
  await writeLog(db, { projectId, type: "admin_action", actor, action: "launch.delete", inputSummary: kit.name, outputIds: [id] });
  return { ok: true };
}

export type PostPatch = {
  title?: string | null;
  url?: string | null;
  body?: string | null;
  parts?: { text: string; media: string | null }[];
  posted?: boolean;
  postedUrl?: string | null;
};

/** Edit one post by hand, or mark it as posted. */
export async function updatePost(db: Db, projectId: string, actor: string, id: string, postId: string, patch: PostPatch) {
  const kit = await loadKit(db, projectId, id);
  const i = kit.posts.findIndex((p) => p.id === postId);
  if (i < 0) throw notFound("post not found");
  const { posted, ...fields } = patch;
  const post: LaunchPost = { ...kit.posts[i]!, ...fields };
  if (posted !== undefined) post.postedAt = posted ? (kit.posts[i]!.postedAt ?? Date.now()) : null;
  if (posted === false) post.postedUrl = null;
  const posts = kit.posts.map((p, j) => (j === i ? post : p));
  const [row] = await db
    .update(launchKits)
    .set({ posts, updatedAt: Date.now() })
    .where(and(eq(launchKits.projectId, projectId), eq(launchKits.id, id)))
    .returning();
  const action = posted === true ? "launch.posted" : posted === false ? "launch.unposted" : "launch.edit_post";
  await writeLog(db, { projectId, type: "admin_action", actor, action, inputSummary: `${kit.name}: ${post.platform} ${post.target}`, outputIds: [id] });
  return present(row!);
}

const short = () => crypto.randomUUID().slice(0, 8);

/** Turn the writer's output into stored posts and schedule. */
export function toPosts(kit: Pick<Kit, "url" | "platforms">, out: LaunchWriterOutput): { posts: LaunchPost[]; schedule: LaunchScheduleItem[] } {
  const base = { media: [] as string[], notes: [] as string[], commentPoints: [] as string[], parts: [] as LaunchPost["parts"], postedAt: null, postedUrl: null };
  const posts: LaunchPost[] = [];
  if (kit.platforms.hn && out.hn) {
    posts.push({ ...base, id: short(), platform: "hn", target: "Show HN", title: out.hn.title.slice(0, 80), url: out.hn.url || kit.url, body: null, commentPoints: out.hn.commentPoints, notes: out.hn.notes });
  }
  if (kit.platforms.x && out.x) {
    const parts = out.x.parts.map((p) => ({ text: p.text, media: p.media }));
    posts.push({ ...base, id: short(), platform: "x", target: "Thread", title: null, url: null, body: null, parts, media: parts.flatMap((p) => (p.media ? [p.media] : [])), notes: out.x.notes });
  }
  for (const sub of kit.platforms.subreddits) {
    const r = out.reddit.find((x) => x.subreddit.replace(/^\/?r\//i, "").toLowerCase() === sub.toLowerCase());
    if (!r) continue;
    const link = r.kind === "link" && !!kit.url;
    posts.push({
      ...base,
      id: short(),
      platform: "reddit",
      target: sub,
      title: r.title.slice(0, 300),
      url: link ? kit.url : null,
      body: r.body,
      media: r.media ? [r.media] : [],
      notes: link ? [...r.notes, "Link post: add the body as your first comment after posting."] : r.notes,
    });
  }
  const schedule = out.schedule.map((s) => {
    const key = s.platform.trim().toLowerCase().replace(/^\/?r\//, "r/");
    const post = posts.find((p) => (p.platform === "reddit" ? `r/${p.target.toLowerCase()}` : p.platform) === key);
    const label = post ? (post.platform === "hn" ? "Show HN" : post.platform === "x" ? "X thread" : `r/${post.target}`) : s.platform;
    return { when: s.when, postId: post?.id ?? null, label, note: s.note };
  });
  return { posts, schedule };
}

/** Run the launch writer over the kit's material and replace its posts. */
export async function generateKit(ctx: AgentContext, actor: string, id: string, instruction?: string | null) {
  const kit = await loadKit(ctx.db, ctx.projectId, id);
  if (kit.status === "generating" && kit.updatedAt > Date.now() - 5 * 60_000) throw conflict("this kit is already being generated");
  if (!kit.material.trim() && !kit.url && kit.links.length === 0) throw badRequest("add some material or a link first");
  const project = await getProject(ctx.db, ctx.projectId);
  const verified = kit.useFacts
    ? await ctx.db.select({ seq: facts.seq, statement: facts.statement }).from(facts).where(and(eq(facts.projectId, ctx.projectId), eq(facts.status, "verified")))
    : [];
  const today = new Date().toLocaleDateString("en-US", { timeZone: project.timezone, weekday: "short", year: "numeric", month: "short", day: "numeric" });
  const where = and(eq(launchKits.projectId, ctx.projectId), eq(launchKits.id, id));
  await ctx.db.update(launchKits).set({ status: "generating", lastError: null, updatedAt: Date.now() }).where(where);
  try {
    const result = await runAgent(ctx, "launch_writer", `launch.generate by ${actor}`, `${kit.name}: ${kit.material.slice(0, 300)}`, async (model) => {
      const res = await runLaunchWriter(ctx.model, model, {
        projectName: project.name,
        kitName: kit.name,
        language: kit.language,
        timezone: project.timezone,
        today,
        url: kit.url,
        material: kit.material,
        links: kit.links,
        media: kit.media,
        platforms: kit.platforms,
        notes: kit.notes,
        facts: verified.map((f) => `F-${f.seq}: ${f.statement}`),
        bannedPhrases: await enabledListItems(ctx.db, ctx.projectId, "banned_phrase"),
        instruction,
      });
      return { result: toPosts(kit, res.output), outputIds: [id], usedModel: res.model, inputTokens: res.inputTokens, outputTokens: res.outputTokens };
    });
    const [row] = await ctx.db
      .update(launchKits)
      .set({ ...result, status: "ready", generatedAt: Date.now(), updatedAt: Date.now() })
      .where(where)
      .returning();
    return present(row!);
  } catch (e) {
    await ctx.db.update(launchKits).set({ status: "failed", lastError: (e as Error).message.slice(0, 500), updatedAt: Date.now() }).where(where);
    throw e;
  }
}
