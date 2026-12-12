# AI 推广系统

让没有市场人力的项目，由 AI agent 完成选题、写稿、排期、发布和监测，人只负责审批和确认事实。
需求见 PRD《AI 推广系统产品需求文档》。

## 当前进度

| 阶段 | 内容 | 状态 |
| --- | --- | --- |
| M0 基础 | 数据库与权限、登录、项目与成员、事实库 | 接口和界面完成 |
| M1 主线 | 写稿 agent、草稿与审批、X 自动发布、Reddit/HN 发布包 | 完成（待合并） |
| M2–M4 | 采集与选题、监测与周报、新建向导与多项目 | 未开始 |

## 技术栈（PRD §11.1）

- 接口：Hono（TypeScript）跑在 Cloudflare Workers
- 数据库：D1 + Drizzle ORM，迁移脚本在 `apps/server/migrations`
- 定时：Cron Triggers，每 5 分钟一次总调度
- 登录：Cloudflare Access；项目级权限由 `members` 表判断
- 模型：DeepSeek（OpenAI 兼容的 Chat Completions + JSON Output，回复用 zod 校验，不合格自动重试一次），默认 `deepseek-v4-pro`。可按项目、按 agent 覆盖（`projects.agent_config`），例如检查 agent 用更便宜的 `deepseek-flash`：`{"checker": {"model": "deepseek-flash"}}`。模型 id 以 `claude-` 开头时走 Anthropic API，需要另配 `ANTHROPIC_API_KEY`。预算按 DeepSeek 高峰时段、未命中缓存的价格计，偏保守。
- 前端：React 19 + Vite + Tailwind v4 + freeui，构建后由同一个 Worker 提供（`apps/web`）

## 本地开发

```bash
pnpm install
pnpm --filter server db:migrate:local   # 在本地 D1 上执行迁移
pnpm build                              # 构建界面到 apps/web/dist
pnpm dev                                # 接口和界面都在 http://localhost:8787
pnpm dev:web                            # 改界面时用：Vite 热更新 http://localhost:5173，/api 转发到 8787
pnpm test                               # 单元测试（node:sqlite 内存库，跑真实迁移）
```

打开页面后填一个邮箱登录，`admin@example.com` 是管理员。

本地环境（`ENVIRONMENT=dev`）用请求头 `X-Dev-User: <邮箱>` 代替 Cloudflare Access。
`admin@example.com` 是本地的系统管理员（`BOOTSTRAP_ADMIN_EMAILS`）。

```bash
curl -H 'x-dev-user: admin@example.com' -H 'content-type: application/json' \
  -X POST localhost:8787/api/projects -d '{"name":"StableFlow","finance":true}'
```

需要调用模型的接口（事实批量导入、写稿、检查、退回重写）要在 `apps/server/.dev.vars` 里写 `DEEPSEEK_API_KEY=...`。

保存渠道凭证（X）还需要 `MASTER_KEY`：32 字节随机数的 base64，例如 `openssl rand -base64 32`。生产环境用 `wrangler secret put MASTER_KEY`。非 production 环境的发布一律是 dry run，只记录不发送。

## 界面与 freeui

界面组件来自 [freeui](https://freeui.dev)，用 shadcn CLI 安装，源码会写进 `apps/web/src/components`：

```bash
cd apps/web
npx shadcn@latest add @freeui/data-table   # components.json 里已注册 @freeui 命名空间
```

界面只用英文（产品决定，取代 PRD U-7 的中英文切换），所有文案集中在 `apps/web/src/i18n/en.ts`。

已安装：dashboard-shell、data-table、segmented-control、animated-tabs、async-button、hold-button、
toast-stack、copy-button、command-palette、animated-tooltip、animated-input、text-shimmer、
number-ticker、sparkline、stat-cards。主题变量复制自 freeui，支持浅色和深色。

freeui 缺少的基础组件暂时放在 `apps/web/src/components/gaps`，补进 freeui 后换成安装版（PRD U-2）。

## 接口一览（M0）

| 方法 | 路径 | 谁能用 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/me` | 所有成员 | 当前用户与权限 |
| GET/POST | `/api/projects` | 列表：所有成员；新建：管理员 | 审批人只看到自己的项目（P-10）；`finance: true` 预置禁用说法（S-6） |
| GET/PATCH | `/api/projects/:pid` | 查看：成员；修改：管理员 | 含本月预算用量（P-9） |
| POST | `/api/projects/:pid/status` | 管理员 | 状态机（P-4），进入运行中需审批人和已核实事实（P-6），归档作废凭证（P-8） |
| GET/POST/DELETE | `/api/projects/:pid/members` | 管理员 | 指派审批人 |
| GET/POST | `/api/projects/:pid/facts` | 本项目成员 | `verify: true` 由人直接确认 |
| POST | `/api/projects/:pid/facts/import` | 本项目成员 | 粘贴文本，由 agent 拆成待确认事实（F-4） |
| PATCH | `/api/projects/:pid/facts/:id` | 本项目成员 | 编辑，记录修改差异 |
| POST | `/api/projects/:pid/facts/:id/verify` · `/invalidate` | 本项目成员 | 确认、作废 |
| GET/POST/PATCH | `/api/projects/:pid/lists` | 本项目成员 | 关键词、问题、禁用说法、禁区主题 |
| GET | `/api/projects/:pid/logs` | 本项目成员 | 操作日志 |

## 安全约定

- 除 `projects`、`members` 外，每张表都带 `project_id`，所有查询都按项目过滤；测试覆盖了跨项目访问。
- `approvals` 和 `logs` 由数据库触发器保证只能追加，不能修改或删除（S-7）。
- Agent 只能提交待确认的事实；外部内容放在 `<material>` 标签里，作为数据交给模型（S-4）。
- 每次 agent 运行都记录模型、耗时、费用，计入项目预算；预算用完时自动出稿暂停。

## 部署

1. `wrangler d1 create ai-promotion-preview` 和 `wrangler d1 create ai-promotion`，把 id 填进 `wrangler.toml`
2. 配置 Cloudflare Access 应用，填 `ACCESS_TEAM_DOMAIN`，用 `wrangler secret put ACCESS_AUD --env <env>` 设置 audience
3. `wrangler secret put DEEPSEEK_API_KEY --env <env>`，以及 `MASTER_KEY`（只有覆盖成 `claude-*` 模型时才需要 `ANTHROPIC_API_KEY`）
4. `wrangler d1 migrations apply DB --remote --env <env>`，然后 `pnpm deploy:preview`
