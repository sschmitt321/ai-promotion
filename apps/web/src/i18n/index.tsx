import * as React from "react"

import { en, type MessageKey } from "./en"
import { zh, zhServer } from "./zh"

export type Lang = "zh" | "en"

const DICTS: Record<Lang, Record<string, string>> = { en, zh: { ...zh, ...zhServer } }
const LOCALES: Record<Lang, string> = { en: "en-US", zh: "zh-CN" }
const STORAGE_KEY = "ui-lang"

function initialLang(): Lang {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved === "zh" || saved === "en") return saved
  } catch {
    // Storage can be off (private mode); fall back to the browser language.
  }
  return typeof navigator !== "undefined" && navigator.language?.toLowerCase().startsWith("zh") ? "zh" : "en"
}

let current: Lang = initialLang()
const listeners = new Set<() => void>()
if (typeof document !== "undefined") document.documentElement.lang = LOCALES[current]

export function getLang(): Lang {
  return current
}

/** The BCP 47 locale for dates and numbers in the current language. */
export function getLocale(): string {
  return LOCALES[current]
}

export function setLang(lang: Lang) {
  if (lang === current) return
  current = lang
  try {
    localStorage.setItem(STORAGE_KEY, lang)
  } catch {
    // Not saved; the choice still holds for this tab.
  }
  document.documentElement.lang = LOCALES[lang]
  for (const fn of listeners) fn()
}

function fill(text: string, vars?: Record<string, string | number>) {
  return text.replace(/\{(\w+)\}/g, (_, k: string) => String(vars?.[k] ?? `{${k}}`))
}

/** Fills {name} placeholders. All UI text lives in en.ts and zh.ts so wording is in one place. */
export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  return fill(DICTS[current][key] ?? en[key], vars)
}

/**
 * For text that comes from the server keyed by an id (source, check and template labels):
 * the translation when the language pack has the key, otherwise the server's own text.
 */
export function tx(key: string, fallback: string, vars?: Record<string, string | number>): string {
  const text = DICTS[current][key]
  return text === undefined ? fallback : fill(text, vars)
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

/** Components that call this re-render when the language changes. */
export function useI18n() {
  const lang = React.useSyncExternalStore(subscribe, getLang, getLang)
  return { t, tx, lang, locale: LOCALES[lang], setLang }
}

/** Switches the interface between Chinese and English. Shows the language it switches to. */
export function LanguageToggle({ className }: { className?: string }) {
  const { lang } = useI18n()
  const next: Lang = lang === "zh" ? "en" : "zh"
  return (
    <button
      type="button"
      onClick={() => setLang(next)}
      aria-label={next === "zh" ? "切换到中文" : "Switch to English"}
      title={next === "zh" ? "切换到中文" : "Switch to English"}
      className={
        className ??
        "inline-flex h-9 shrink-0 items-center justify-center rounded-lg border border-input bg-background px-2.5 text-sm font-medium shadow-xs outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50"
      }
    >
      {next === "zh" ? "中文" : "EN"}
    </button>
  )
}

export type { MessageKey } from "./en"
