import { toast } from "@/components/ui/toast-stack"

/** Runs an action and shows its error as a toast; returns undefined on failure. */
export async function attempt<T>(fn: () => Promise<T>, success?: string): Promise<T | undefined> {
  try {
    const r = await fn()
    if (success) toast(success, { type: "success" })
    return r
  } catch (e) {
    toast((e as Error).message, { type: "error" })
    return undefined
  }
}

/** Value for <input type="datetime-local"> in the browser's time zone. */
export function toLocalInput(ms: number | null | undefined) {
  if (!ms) return ""
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function fromLocalInput(v: string): number | null {
  return v ? new Date(v).getTime() : null
}
