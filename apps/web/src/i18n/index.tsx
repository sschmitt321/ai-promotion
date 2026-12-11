import { en, type MessageKey } from "./en"

/** Fills {name} placeholders. All UI text lives in en.ts so wording is in one place. */
export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  return en[key].replace(/\{(\w+)\}/g, (_, k: string) => String(vars?.[k] ?? `{${k}}`))
}

export const LOCALE = "en-US"

/** Kept as a hook so components read the same way if a second language is ever added. */
export function useI18n() {
  return { t, locale: LOCALE }
}
export type { MessageKey } from "./en"
