# AI 推广系统

让没有市场人力的项目，由 AI agent 完成选题、写稿、排期、发布和监测，人只负责审批和确认事实。
需求见 PRD《AI 推广系统产品需求文档》。

## 当前进度

| 阶段 | 内容 | 状态 |
| --- | --- | --- |
| M0 基础 | 数据库与权限、登录、项目与成员、事实库 | 接口和界面完成 |
| M1 主线 | 写稿 agent、草稿与审批、X 自动发布、Reddit/HN 发布包 | 完成 |
| M2 信号 | 输入源采集、规划 agent、选题池打分与内容配比 | 完成 |
| M3 监测 | 站点健康、AI 引用测试、效果页、周报 | 完成 |
| M4 多项目 | 新建向导、模板、预算、官网发布渠道 | 完成 |
| MCP | 本地 agent 通过个人令牌接入 | 完成 |
| 发布准备 | 上传发布资料，生成 Show HN、X 帖子串、Reddit 帖子和排期，一键复制并打开预填好的发帖页 | 完成（待合并） |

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

## 输入源（M2）

在 设置 → Input sources 里为每个项目配置。项目处于 trial 或 running 时，定时任务每 5 分钟检查一次哪些源到期。失败会在 15 分钟后重试，连续失败 3 次在 Today 里开一条待办；限流时按对方的 retry-after 等待。

| 源 | 频率 | 需要什么 |
| --- | --- | --- |
| GitHub | 每小时（也可用 webhook 实时） | 仓库 `owner/name`；私有仓库要 token。webhook 地址：`https://<域名>/api/hooks/github/<项目 id>`，内容类型 JSON，事件选 Releases 和 Pull requests，密钥填到设置里的 webhook secret |
| Notion | 每天 | integration token，并把页面分享给这个 integration。第一次只记基线，之后新增的行变成待确认事实 |
| DefiLlama | 每天 | 协议 slug；可选 TVL 或 dexs/fees/derivatives 的 24 小时量 |
| Google Search Console | 每周 | 服务账号 JSON。要先在 Search Console 里把服务账号邮箱加为该站点的用户 |
| Hacker News | 每 6 小时 | 不需要凭证，用项目关键词搜索 |
| Zendesk | 每周 | 子域名、客服邮箱和 API token（Admin Center → Apps and integrations → Zendesk API）。只读工单标题和首条消息，去掉个人信息后由 agent 归纳成常见问题 |
| 客服日志 | 手动 | 在 Signals 页粘贴。导入前去掉钱包地址、交易哈希、邮箱、电话和用户名，agent 只保留出现 2 次以上的问题 |

规划 agent 每天跑一次；有新讨论信号时最快 30 分钟后再跑。命中禁区主题的信号不进选题，只提醒审批人。热点选题当天过期。

## 监测（M3）

- **站点健康**（Site health 页）：每天检查一次，项目需在 trial 或 running 且填了域名。检查项：不靠 JavaScript 能否读到正文、robots.txt 是否挡了搜索和 AI 爬虫、sitemap、llms.txt、首页 JSON-LD、canonical。未通过时开一条地基任务，检查通过后自动关闭；原来通过、后来失败时，在 Today 里提醒。
- **第三方页面**：在 设置 → Watched pages 里添加，每天和站点检查一起跑。页面状态、应出现的文字或正文变化（数字变化不算）时开待办。
- **搜索周数据**：用 M2 里配置的 Search Console 连接。"Pages in search" 是一周内有曝光的页面数（Search Console 没有收录数接口）；品牌词按项目名和域名判断。
- **AI 引用测试**：每周一用 Lists 页的问题去问 DeepSeek，开启联网搜索（`deepseek-flash` 加 `deepseek_web_search`、`deepseek_read_url` 两个工具），再调一次模型把回答和已核实事实对比，说错的地方开"需纠正"待办。用的是 `DEEPSEEK_API_KEY`。
- **渠道数据**：发出后第 1 小时、第 1、3、7、14 天各取一次。X 的数据通过 twitterapi.io 读取（`wrangler secret put TWITTERAPI_IO_KEY`，每条 $0.00015，计入预算），发帖仍走官方 API；Reddit 和 HN 读公开数字。
- **周报**：每周一 9 点（项目时区）自动生成，也可以在 Results 页手动生成。周报里的权重调整建议要审批人点"Apply"才会生效。

## 多项目（M4）

- **新建向导**：Projects → New project 填基本信息，并选择从空白、模板（Crypto / DeFi 或 Open-source developer tool）或某个现有项目开始。建好后进入 Finish setup 页，依次完成：导入事实、连接渠道和输入源、添加审批人、内容配比和禁区、结果卡片和预算，最后点 Start trial。需要至少一位审批人和一条事实才能开始试运行。
- **模板与复制**：复制渠道组合、输入源参数、内容配比、禁区规则和结果卡片定义。不复制事实、凭证、带 secret/token/key 的参数、手填的指标数值，也不复制官网仓库地址和文章 URL 规则，避免新项目发到别人的仓库。
- **预算**：每 5 分钟检查一次。本月用量到 80% 和 100% 时各在 Today 开一条 Budget 待办（每月每档一次）。到 100% 后 agent 不再出选题和草稿，已通过的内容照常发布。
- **官网发布渠道**：在 Settings → Channel connections → Website (GitHub) 填仓库（owner/name）、分支、文章目录、md/mdx、公开 URL 规则（含 `{slug}`）、合并方式，以及一个对该仓库有 contents 和 pull requests 写权限的 GitHub fine-grained token。填好仓库后，审批通过的文章会：从基础分支新建分支 → 写入带 front matter 的 Markdown 文件（不覆盖已有文件）→ 开 PR。之后每 5 分钟检查一次：所有 check 通过时自动 squash 合并（合并方式选 manual 时等人合并）；分支保护不允许合并时继续等；check 失败或 PR 被关闭时标记失败并开待办。合并后发布记录的链接换成文章的公开地址。撤回会关闭还没合并的 PR。没填仓库时，官网文章仍是手动发布包。

## 本地 agent 接入（MCP）

- 地址 `https://<域名>/mcp`。这是无状态的 Streamable HTTP 接口，只接受 POST，只认个人访问令牌（`Authorization: Bearer aip_...`）。
- 令牌在网页左侧 **Agent access** 页生成，只显示一次，数据库里只保存哈希值。生成时可以限定项目，可以随时撤销。
- 令牌的权限就是生成人的权限，另外有两条限制：
  - 不能改设置、凭证、成员和令牌。
  - 默认不能审批，包括核实事实、通过或退回选题和草稿、确认、改期、撤回发布。勾选"Allow approvals"后才能审批；没勾选时，这些工具也不会出现在工具列表里。
- 默认 28 个工具，勾选审批后再多 5 个（核实事实、决定选题、通过草稿、退回草稿、确认发布）。默认工具包括：查看项目和待办，导入资料成为事实，加事实、关键词和问题，导入支持记录，新建和规划选题，写草稿和改草稿，查看发布、效果、周报、站点检查和 AI 引用结果，以及新建发布准备包并生成各平台帖子。每个工具都走同一套 `/api` 接口，所以权限、校验、日志和预算规则都一样。
- **Cloudflare Access**：本地 agent 没法走邮箱验证码登录。做法是在 Zero Trust → Access controls → Service credentials 建一个 Service Token，再在保护这个 Worker 的 Access 应用里加一条 **Service Auth** 策略，Include 选这个 token。agent 请求时带上 `CF-Access-Client-Id` / `CF-Access-Client-Secret` 两个请求头和个人令牌。不要用 Bypass：Workers 类型的 Access 应用不能按路径区分，Bypass 会把整个站点放开。Agent access 页可以填入这两个值，生成完整的接入命令（只在浏览器里用，不会上传）。
- 接入方法（网页 Agent access 页里有可以直接复制的版本）：
  - Claude Code：`claude mcp add --transport http ai-promotion https://<域名>/mcp --header "Authorization: Bearer aip_..."`
  - Claude Desktop：通过 `npx mcp-remote https://<域名>/mcp --header Authorization:${AI_PROMOTION_AUTH}` 接入，`AI_PROMOTION_AUTH` 设为 `Bearer aip_...`

## 发布准备（Launch）

- 网页左侧 **Launch** 页。新建一个发布准备包：名称、主链接、其他链接、资料正文（可以直接选 .md / .txt 文件读进来）、视频和图片（只记文件名和备注，文件不上传）、要发的平台（Show HN、X 帖子串、任意多个 subreddit）、时间和注意事项。默认会把项目里已核实的事实一起交给模型。
- 点 Generate 后，`launch_writer` agent 写出每个平台的帖子和建议排期。HN 只给标题、链接和第一条评论的要点（HN 不允许 AI 写的评论）；X 每条带字数和要配的素材；Reddit 按 subreddit 分别写，并列出要核对的版规。
- 不自动发帖。每个帖子都有复制按钮和"Open submit page"：HN 打开 `submitlink?u=&t=`，X 打开 `intent/post?text=`（帖子串只预填第一条，其余作为回复逐条复制），Reddit 打开 `r/<sub>/submit`（链接帖预填 url 和 title，文字帖预填 title 和 text；如果 Reddit 没带上正文，用复制按钮）。
- 帖子可以直接改，发完后点"Mark posted"。迁移 `0006_launch_kits`。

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
