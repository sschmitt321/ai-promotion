import * as React from "react"

import { en } from "./en"
import { zh, type MessageKey } from "./zh"

export type Locale = "zh" | "en"
const PACKS: Record<Locale, Record<MessageKey, string>> = { zh, en }

type Ctx = { locale: Locale; setLocale: (l: Locale) => void; t: (key: MessageKey, vars?: Record<string, string | number>) => string }
const I18nContext = React.createContext<Ctx | null>(null)

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = React.useState<Locale>(() => (localStorage.getItem("locale") as Locale) || "zh")
  const setLocale = React.useCallback((l: Locale) => {
    localStorage.setItem("locale", l)
    document.documentElement.lang = l === "zh" ? "zh-CN" : "en"
    setLocaleState(l)
  }, [])
  const t = React.useCallback(
    (key: MessageKey, vars?: Record<string, string | number>) =>
      PACKS[locale][key].replace(/\{(\w+)\}/g, (_, k: string) => String(vars?.[k] ?? `{${k}}`)),
    [locale],
  )
  return <I18nContext.Provider value={{ locale, setLocale, t }}>{children}</I18nContext.Provider>
}

export function useI18n() {
  const ctx = React.useContext(I18nContext)
  if (!ctx) throw new Error("useI18n outside I18nProvider")
  return ctx
}
