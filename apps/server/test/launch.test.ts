import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { LaunchWriterOutput } from "../src/agents/launchWriter";
import type { ParseRequest } from "../src/agents/model";
import { cleanSubreddits, submitUrl } from "../src/services/launch";
import { ADMIN, ScriptedModel, makeTestApp } from "./helpers";

const ALICE = "alice@example.com";
const OUTSIDER = "bob@example.com";

const REPLY: z.infer<typeof LaunchWriterOutput> = {
  hn: {
    title: "Show HN: FreeUI – open-source animated React components",
    url: "https://freeui.dev",
    commentPoints: ["Why I built it", "MIT licensed"],
    notes: ["Stay around for two hours"],
  },
  x: {
    parts: [
      { text: "FreeUI is out: animated React components, free. https://freeui.dev", media: "FreeUI-Brand.mp4" },
      { text: "Everything is MIT.", media: null },
    ],
    notes: [],
  },
  reddit: [
    { subreddit: "r/webdev", title: "I built a free library of animated components", kind: "text", body: "Hi r/webdev, here is how I built it: https://freeui.dev", media: "FreeUI-Scenes.mp4", notes: ["Showoff Saturday only"] },
    { subreddit: "reactjs", title: "FreeUI: animated React components", kind: "link", body: "Some context.", media: null, notes: [] },
  ],
  schedule: [
    { when: "Fri Dec 18, 21:00 (Asia/Shanghai)", platform: "hn", note: "US morning" },
    { when: "Sat Dec 19 evening", platform: "r/webdev", note: "Showoff Saturday" },
  ],
};

async function setup() {
  const m = new ScriptedModel((req: ParseRequest<z.ZodType>) => {
    if (req.schema === LaunchWriterOutput) return REPLY;
    throw new Error("unexpected schema");
  });
  const t = makeTestApp({ model: m });
  const p = (await t.call("POST", "/api/projects", ADMIN, { name: "FreeUI", domain: "freeui.dev", contentLanguage: "en" })).body;
  await t.call("POST", `/api/projects/${p.id}/members`, ADMIN, { email: ALICE });
  await t.call("POST", `/api/projects/${p.id}/facts`, ALICE, { statement: "FreeUI has 41 components", verify: true });
  await t.call("POST", `/api/projects/${p.id}/lists`, ALICE, { type: "banned_phrase", content: "seamless" });
  return { ...t, m, base: `/api/projects/${p.id}` };
}

const KIT = {
  name: "FreeUI launch",
  url: "https://freeui.dev",
  material: "FreeUI: 41 components, MIT.",
  links: [{ label: "GitHub", url: "https://github.com/freeui-hq/freeui" }],
  media: [{ name: "FreeUI-Brand.mp4", note: "16:9, 40s" }, { name: "FreeUI-Scenes.mp4" }],
  platforms: { hn: true, x: true, subreddits: ["r/webdev", "/r/reactjs/", "webdev"] },
  notes: "Launch Fri Dec 18",
};

describe("launch kits", () => {
  it("creates a kit, generates posts with submit links, edits and marks them posted", async () => {
    const t = await setup();
    const created = await t.call("POST", `${t.base}/launch-kits`, ALICE, KIT);
    expect(created.status).toBe(201);
    expect(created.body.platforms.subreddits).toEqual(["webdev", "reactjs"]);
    expect(created.body.status).toBe("draft");

    const gen = await t.call("POST", `${t.base}/launch-kits/${created.body.id}/generate`, ALICE, { instruction: "Keep it short" });
    expect(gen.status).toBe(200);
    const kit = gen.body;
    expect(kit.status).toBe("ready");
    expect(kit.posts.map((p: { platform: string; target: string }) => `${p.platform}:${p.target}`)).toEqual(["hn:Show HN", "x:Thread", "reddit:webdev", "reddit:reactjs"]);

    // The prompt carries material, verified facts, banned phrases and the instruction.
    const prompt = t.m.calls[0]!.user;
    expect(prompt).toContain("FreeUI has 41 components");
    expect(prompt).toContain("seamless");
    expect(prompt).toContain("Keep it short");
    expect(prompt).toContain("r/webdev, r/reactjs");

    const [hn, x, webdev, reactjs] = kit.posts;
    expect(hn.submitUrl).toBe(
      "https://news.ycombinator.com/submitlink?u=https%3A%2F%2Ffreeui.dev&t=Show+HN%3A+FreeUI+%E2%80%93+open-source+animated+React+components",
    );
    expect(hn.commentPoints).toHaveLength(2);
    expect(x.submitUrl.startsWith("https://x.com/intent/post?text=FreeUI+is+out")).toBe(true);
    expect(x.media).toEqual(["FreeUI-Brand.mp4"]);
    // Text post: title and body travel in the link; link post: url and title.
    expect(webdev.url).toBeNull();
    expect(webdev.submitUrl).toContain("https://www.reddit.com/r/webdev/submit?selftext=true&title=");
    expect(webdev.submitUrl).toContain("&text=Hi+r%2Fwebdev");
    expect(reactjs.url).toBe("https://freeui.dev");
    expect(reactjs.submitUrl).toBe("https://www.reddit.com/r/reactjs/submit?url=https%3A%2F%2Ffreeui.dev&title=FreeUI%3A+animated+React+components");

    expect(kit.schedule[0]).toMatchObject({ label: "Show HN", postId: hn.id });
    expect(kit.schedule[1]).toMatchObject({ label: "r/webdev", postId: webdev.id });

    const edited = await t.call("PATCH", `${t.base}/launch-kits/${kit.id}/posts/${hn.id}`, ALICE, { title: "Show HN: FreeUI" });
    expect(edited.body.posts[0].title).toBe("Show HN: FreeUI");
    expect(edited.body.posts[0].submitUrl).toContain("t=Show+HN%3A+FreeUI");

    const posted = await t.call("PATCH", `${t.base}/launch-kits/${kit.id}/posts/${hn.id}`, ALICE, { posted: true, postedUrl: "https://news.ycombinator.com/item?id=1" });
    expect(posted.body.posts[0].postedAt).toBeGreaterThan(0);

    const list = await t.call("GET", `${t.base}/launch-kits`, ALICE);
    expect(list.body).toHaveLength(1);

    // Usage and run log are recorded like other agents.
    const logs = (await t.call("GET", `${t.base}/logs`, ALICE)).body as { actor: string }[];
    expect(logs.some((l) => l.actor === "agent:launch_writer")).toBe(true);
  });

  it("validates input and keeps projects apart", async () => {
    const t = await setup();
    expect((await t.call("POST", `${t.base}/launch-kits`, ALICE, { ...KIT, platforms: { hn: false, x: false, subreddits: [] } })).status).toBe(400);
    expect((await t.call("POST", `${t.base}/launch-kits`, ALICE, { ...KIT, platforms: { hn: true, x: false, subreddits: ["not a sub!"] } })).status).toBe(400);
    const kit = (await t.call("POST", `${t.base}/launch-kits`, ALICE, KIT)).body;
    expect((await t.call("GET", `${t.base}/launch-kits/${kit.id}`, OUTSIDER)).status).toBe(403);
    const empty = (await t.call("POST", `${t.base}/launch-kits`, ALICE, { name: "Empty", platforms: { hn: true, x: false, subreddits: [] } })).body;
    expect((await t.call("POST", `${t.base}/launch-kits/${empty.id}/generate`, ALICE, {})).status).toBe(400);
    expect((await t.call("DELETE", `${t.base}/launch-kits/${kit.id}`, ALICE)).status).toBe(200);
    expect((await t.call("GET", `${t.base}/launch-kits/${kit.id}`, ALICE)).status).toBe(404);
  });

  it("builds submit links and cleans subreddit names", () => {
    expect(cleanSubreddits(["r/nextjs", "NextJS", " webdev "])).toEqual(["nextjs", "webdev"]);
    const base = { id: "a", parts: [], commentPoints: [], media: [], notes: [], postedAt: null, postedUrl: null };
    expect(submitUrl({ ...base, platform: "x", target: "Thread", title: null, url: null, body: null, parts: [{ text: "a & b #c", media: null }] })).toBe(
      "https://x.com/intent/post?text=a+%26+b+%23c",
    );
  });
});
