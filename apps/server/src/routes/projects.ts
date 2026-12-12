import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import { requireAdmin, requireProjectAccess, type AppEnv } from "../auth";
import { PROJECT_STATUS } from "../db/schema";
import { budgetState } from "../services/budget";
import { applyTemplate, TEMPLATES, templateFromProject } from "../services/templates";
import { badRequest } from "../lib/errors";
import { addListItem, DEFAULT_FINANCE_BANNED } from "../services/facts";
import {
  addApprover,
  changeStatus,
  createProject,
  getProject,
  listMembers,
  listProjects,
  removeMember,
  updateProject,
} from "../services/projects";

const CreateProject = z.object({
  name: z.string().min(1).max(100),
  domain: z.string().max(200).nullish(),
  timezone: z.string().default("Asia/Shanghai"),
  contentLanguage: z.string().default("zh-CN"),
  monthlyBudgetUsd: z.number().positive().nullish(),
  /** S-6: seed the default banned-phrase list for financial projects. */
  finance: z.boolean().default(false),
  /** P-3: start from a template or copy another project's setup (no facts or credentials). */
  template: z.string().optional(),
  copyFrom: z.string().optional(),
});

const UpdateProject = z.object({
  name: z.string().min(1).max(100).optional(),
  domain: z.string().max(200).nullish(),
  timezone: z.string().optional(),
  contentLanguage: z.string().optional(),
  monthlyBudgetUsd: z.number().positive().nullish(),
  contentMix: z.object({ product: z.number().min(0).max(1), tutorial: z.number().min(0).max(1), proof: z.number().min(0).max(1), trend: z.number().min(0).max(1) }).optional(),
  scoreWeights: z.object({ relevance: z.number().min(0), demand: z.number().min(0), timeliness: z.number().min(0), coverage: z.number().min(0) }).optional(),
  agentConfig: z.record(z.string(), z.object({ model: z.string().optional(), prompt: z.string().optional() })).optional(),
  /** H-6 */
  watchPages: z.array(z.object({ label: z.string().min(1).max(80), url: z.string().url().startsWith("http"), expect: z.string().max(200).nullish() })).max(30).optional(),
  /** E-1 business metric cards */
  metrics: z.array(z.object({ key: z.enum(["tvl", "github_stars", "manual"]), label: z.string().max(60).optional(), value: z.number().nullish() })).max(8).optional(),
});

export const projectRoutes = new Hono<AppEnv>()
  .get("/", async (c) => c.json(await listProjects(c.get("db"), c.get("user"))))
  .post("/", zValidator("json", CreateProject), async (c) => {
    const user = c.get("user");
    requireAdmin(user);
    const { finance, template, copyFrom, ...input } = c.req.valid("json");
    const db = c.get("db");
    const setup = copyFrom ? await templateFromProject(db, copyFrom) : template ? TEMPLATES.find((x) => x.id === template) : null;
    if (template && !setup) throw badRequest("unknown template");
    const p = await createProject(db, user.email, input);
    if (setup) await applyTemplate(db, p.id, user.email, setup);
    const phrases = new Set(setup?.bannedPhrases ?? []);
    if (finance) for (const phrase of DEFAULT_FINANCE_BANNED) if (!phrases.has(phrase)) await addListItem(db, p.id, user.email, "banned_phrase", phrase);
    return c.json(await getProject(db, p.id), 201);
  })
  .get("/templates", (c) => {
    requireAdmin(c.get("user"));
    return c.json(TEMPLATES);
  })
  .get("/:pid", async (c) => {
    const pid = c.req.param("pid");
    requireProjectAccess(c.get("user"), pid);
    const db = c.get("db");
    return c.json({ ...(await getProject(db, pid)), budget: await budgetState(db, pid) });
  })
  .patch("/:pid", zValidator("json", UpdateProject), async (c) => {
    const user = c.get("user");
    requireAdmin(user);
    return c.json(await updateProject(c.get("db"), user.email, c.req.param("pid"), c.req.valid("json")));
  })
  .post("/:pid/status", zValidator("json", z.object({ status: z.enum(PROJECT_STATUS) })), async (c) => {
    const user = c.get("user");
    requireAdmin(user);
    return c.json(await changeStatus(c.get("db"), user.email, c.req.param("pid"), c.req.valid("json").status));
  })
  .get("/:pid/members", async (c) => {
    const pid = c.req.param("pid");
    requireProjectAccess(c.get("user"), pid);
    return c.json(await listMembers(c.get("db"), pid));
  })
  .post("/:pid/members", zValidator("json", z.object({ email: z.email() })), async (c) => {
    const user = c.get("user");
    requireAdmin(user);
    return c.json(await addApprover(c.get("db"), user.email, c.req.param("pid"), c.req.valid("json").email), 201);
  })
  .delete("/:pid/members/:mid", async (c) => {
    const user = c.get("user");
    requireAdmin(user);
    return c.json(await removeMember(c.get("db"), user.email, c.req.param("pid"), c.req.param("mid")));
  });

