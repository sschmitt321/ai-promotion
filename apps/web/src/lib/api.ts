/** Thin client for the Worker API. In dev, the chosen user travels in X-Dev-User. */
export type ProjectStatus = "draft" | "trial" | "running" | "paused" | "archived"
export type FactStatus = "pending" | "verified" | "expired"
export type ListItemType = "keyword" | "question" | "banned_phrase" | "banned_topic"

export type Me = { email: string; isAdmin: boolean; approverOf: string[] }
export type Project = {
  id: string
  name: string
  domain: string | null
  timezone: string
  contentLanguage: string
  status: ProjectStatus
  monthlyBudgetUsd: number | null
  createdAt: number
  budget?: { spent: number; limit: number | null; ratio: number; warn: boolean; exhausted: boolean }
}
export type Fact = {
  id: string
  seq: number
  statement: string
  category: string | null
  sourceUrl: string | null
  status: FactStatus
  verifiedBy: string | null
  verifiedAt: number | null
  expiresAt: number | null
  submittedBy: string
  createdAt: number
  citationCount: number
}
export type ListItem = { id: string; type: ListItemType; content: string; enabled: boolean; createdAt: number }
export type Member = { id: string; email: string; role: "admin" | "approver" }
export type LogEntry = {
  id: string
  type: "agent_run" | "admin_action"
  actor: string
  action: string
  inputSummary: string | null
  model: string | null
  costUsd: number | null
  createdAt: number
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

export const devUser = {
  get: () => localStorage.getItem("devUser"),
  set: (email: string | null) => (email ? localStorage.setItem("devUser", email) : localStorage.removeItem("devUser")),
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = {}
  if (init.body !== undefined) headers["content-type"] = "application/json"
  const user = devUser.get()
  if (user) headers["x-dev-user"] = user
  const res = await fetch(`/api${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  const text = await res.text()
  const data = text ? JSON.parse(text) : null
  if (!res.ok) throw new ApiError(res.status, data?.error ?? res.statusText)
  return data as T
}
