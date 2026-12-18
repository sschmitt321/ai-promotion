import * as React from "react"

import { DashboardShell, type NavGroup } from "@/components/dashboard-shell"
import { Toaster } from "@/components/ui/toast-stack"
import { ApiError, api, devUser, type Me, type Project } from "@/lib/api"
import { useHashRoute, useLoad } from "@/lib/hooks"
import { LanguageToggle, useI18n } from "@/i18n"
import { AgentsPage } from "@/pages/Agents"
import { DevLogin, NoAccess } from "@/pages/DevLogin"
import { FactsPage } from "@/pages/Facts"
import { HealthPage } from "@/pages/Health"
import { ResultsPage } from "@/pages/Results"
import { LaunchPage } from "@/pages/Launch"
import { ListsPage } from "@/pages/Lists"
import { LogsPage } from "@/pages/Logs"
import { ProjectsPage } from "@/pages/Projects"
import { PublishingPage } from "@/pages/Publishing"
import { ReviewPage } from "@/pages/Review"
import { SignalsPage } from "@/pages/Signals"
import { TopicsPage } from "@/pages/Topics"
import { SettingsPage } from "@/pages/Settings"
import { SetupPage } from "@/pages/Setup"
import { TodoPage } from "@/pages/Todo"

function Glyph({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={d} />
    </svg>
  )
}

const ICONS = {
  projects: "M2.5 4.5h4l1.5 1.5h5.5v6.5h-11Z",
  todo: "M3 4.5h1.5M3 8h1.5M3 11.5h1.5M7 4.5h6M7 8h6M7 11.5h6",
  facts: "M4 2.5h5.5l2.5 2.5v8.5H4ZM9.5 2.5V5H12M6 8h4M6 10.5h4",
  lists: "M2.5 4h11M2.5 8h11M2.5 12h7",
  settings: "M2.5 5h5M11.5 5h2M2.5 11h2M8.5 11h5M9.5 3.25v3.5M6.5 9.25v3.5",
  topics: "M3 3.5h10v3H3ZM3 9.5h6v3H3Z",
  review: "M2.5 8s2-4 5.5-4 5.5 4 5.5 4-2 4-5.5 4-5.5-4-5.5-4ZM8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z",
  signals: "M2 8h2.5l1.5-4 3 8 1.5-4H14",
  publishing: "M2.5 8 13.5 3l-3 10.5L8 9Zm5.5 1L13.5 3",
  logs: "M8 4.5V8l2.5 1.5M13.5 8a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0Z",
  results: "M3 13V8M6.5 13V4M10 13V9.5M13.5 13V6",
  setup: "M3 8.5 6.5 12 13 4.5",
  agents: "M5.5 6.5 3 9l2.5 2.5M10.5 6.5 13 9l-2.5 2.5M9 4.5 7 13.5",
  launch: "M9.5 2.5c2.5.5 4 2 4 4.5l-4.5 4.5-3-3L10.5 4M6 10l-2.5 3.5M4.5 8.5 3 8l2-2.5h2.5M7.5 11.5l.5 1.5 2.5-2V8.5",
  health: "M8 13.5s-5.5-3.2-5.5-7A3 3 0 0 1 8 4.8a3 3 0 0 1 5.5 1.7c0 3.8-5.5 7-5.5 7Z",
}

export function App() {
  const { t } = useI18n()
  const route = useHashRoute()
  const me = useLoad(() => api<Me>("/me"), [])
  const projects = useLoad(() => (me.data ? api<Project[]>("/projects") : Promise.resolve([] as Project[])), [me.data])

  const unauthenticated = me.error instanceof ApiError && me.error.status === 401
  if (unauthenticated || (me.error instanceof ApiError && me.error.status === 403 && devUser.get())) {
    return <DevLogin onDone={me.reload} />
  }
  if (me.error instanceof ApiError && me.error.status === 403) return <NoAccess />
  if (me.error) return <p className="p-6 text-sm">{me.error.message}</p>
  if (!me.data) return <div className="p-6 text-sm text-muted-foreground">{t("common.loading")}</div>

  const project = projects.data?.find((p) => p.id === route.projectId)
  const base = project ? `#/p/${project.id}` : ""
  const nav: NavGroup[] = [
    {
      items: [
        { label: t("nav.projects"), href: "#/", icon: <Glyph d={ICONS.projects} /> },
        { label: t("nav.agents"), href: "#/agents", icon: <Glyph d={ICONS.agents} /> },
      ],
    },
    ...(project
      ? [
          {
            label: project.name,
            items: [
              ...(project.status === "draft" && me.data.isAdmin ? [{ label: t("projects.setup"), href: `${base}/setup`, icon: <Glyph d={ICONS.setup} /> }] : []),
              { label: t("nav.todo"), href: `${base}/todo`, icon: <Glyph d={ICONS.todo} /> },
              { label: t("nav.signals"), href: `${base}/signals`, icon: <Glyph d={ICONS.signals} /> },
              { label: t("nav.topics"), href: `${base}/topics`, icon: <Glyph d={ICONS.topics} /> },
              { label: t("nav.review"), href: `${base}/review`, icon: <Glyph d={ICONS.review} /> },
              { label: t("nav.publishing"), href: `${base}/publishing`, icon: <Glyph d={ICONS.publishing} /> },
              { label: t("nav.launch"), href: `${base}/launch`, icon: <Glyph d={ICONS.launch} /> },
              { label: t("nav.facts"), href: `${base}/facts`, icon: <Glyph d={ICONS.facts} /> },
              { label: t("nav.lists"), href: `${base}/lists`, icon: <Glyph d={ICONS.lists} /> },
              { label: t("nav.results"), href: `${base}/results`, icon: <Glyph d={ICONS.results} /> },
              { label: t("nav.health"), href: `${base}/health`, icon: <Glyph d={ICONS.health} /> },
            ],
          },
          {
            label: t("nav.manage"),
            items: [
              { label: t("nav.settings"), href: `${base}/settings`, icon: <Glyph d={ICONS.settings} /> },
              { label: t("nav.logs"), href: `${base}/logs`, icon: <Glyph d={ICONS.logs} /> },
            ],
          },
        ]
      : []),
  ]
  const onAgents = !project && route.hash.startsWith("#/agents")
  const current = project ? `${base}/${route.page}` : onAgents ? "#/agents" : "#/"

  const switcher =
    projects.data && projects.data.length > 1 ? (
      <select
        aria-label={t("nav.projects")}
        value={project?.id ?? ""}
        onChange={(e) => route.navigate(e.target.value ? `#/p/${e.target.value}/${route.page}` : "#/")}
        className="h-9 max-w-48 rounded-lg border border-input bg-background px-2 text-sm shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <option value="">{t("nav.projects")}</option>
        {projects.data.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    ) : null

  let page: React.ReactNode
  if (onAgents) {
    page = <AgentsPage projects={projects.data ?? []} />
  } else if (!project) {
    page = <ProjectsPage me={me.data} onChanged={projects.reload} />
  } else {
    const pid = project.id
    page = (
      <div className="mx-auto flex w-full max-w-6xl flex-col p-0">
        {route.page === "facts" ? <FactsPage projectId={pid} /> : null}
        {route.page === "lists" ? <ListsPage projectId={pid} /> : null}
        {route.page === "settings" ? <SettingsPage projectId={pid} me={me.data} onChanged={projects.reload} /> : null}
        {route.page === "logs" ? <LogsPage projectId={pid} /> : null}
        {route.page === "todo" ? <TodoPage projectId={pid} /> : null}
        {route.page === "topics" ? <TopicsPage projectId={pid} /> : null}
        {route.page === "review" ? (
          <ReviewPage projectId={pid} draftId={route.sub} onSelect={(id) => route.navigate(`#/p/${pid}/review${id ? `/${id}` : ""}`)} />
        ) : null}
        {route.page === "publishing" ? <PublishingPage project={project} /> : null}
        {route.page === "launch" ? (
          <LaunchPage projectId={pid} kitId={route.sub} onSelect={(id) => route.navigate(`#/p/${pid}/launch${id ? `/${id}` : ""}`)} />
        ) : null}
        {route.page === "signals" ? <SignalsPage projectId={pid} /> : null}
        {route.page === "results" ? <ResultsPage projectId={pid} /> : null}
        {route.page === "health" ? <HealthPage project={project} /> : null}
        {route.page === "setup" ? <SetupPage project={project} step={Number(route.sub) || 2} onStep={(n) => route.navigate(`#/p/${pid}/setup/${n}`)} onChanged={projects.reload} /> : null}
      </div>
    )
  }

  return (
    <>
      <DashboardShell
        brand={{ label: t("appName"), href: "#/" }}
        nav={nav}
        current={current}
        user={{ name: me.data.email.split("@")[0] ?? me.data.email, email: me.data.email }}
        userMenu={[
          { label: t("common.theme"), onSelect: () => document.documentElement.classList.toggle("dark") },
          ...(devUser.get()
            ? [
                {
                  label: t("common.signOut"),
                  onSelect: () => {
                    devUser.set(null)
                    me.reload()
                  },
                },
              ]
            : []),
        ]}
        search={null}
        actions={
          <>
            {switcher}
            <LanguageToggle />
          </>
        }
        onNavigate={(href) => route.navigate(href)}
      >
        {page}
      </DashboardShell>
      <Toaster />
    </>
  )
}
