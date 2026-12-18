import * as React from "react"

import { Button, Card, TextField } from "@/components/gaps/primitives"
import { devUser } from "@/lib/api"
import { LanguageToggle, useI18n } from "@/i18n"

export function DevLogin({ onDone }: { onDone: () => void }) {
  const { t } = useI18n()
  const [email, setEmail] = React.useState("admin@example.com")
  return (
    <div className="relative grid min-h-dvh place-items-center p-4">
      <div className="absolute end-4 top-4">
        <LanguageToggle />
      </div>
      <Card className="w-full max-w-sm">
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            devUser.set(email.trim().toLowerCase())
            onDone()
          }}
        >
          <div className="flex flex-col gap-1">
            <h1 className="text-lg font-semibold">{t("dev.title")}</h1>
            <p className="text-sm text-muted-foreground">{t("dev.desc")}</p>
          </div>
          <TextField label={t("dev.email")} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <Button type="submit" variant="primary">
            {t("dev.enter")}
          </Button>
        </form>
      </Card>
    </div>
  )
}

/** Signed in, but not an admin and not an approver on any project. */
export function NoAccess() {
  const { t } = useI18n()
  return (
    <div className="relative grid min-h-dvh place-items-center p-4">
      <div className="absolute end-4 top-4">
        <LanguageToggle />
      </div>
      <Card className="flex w-full max-w-md flex-col gap-3">
        <h1 className="text-lg font-semibold">{t("noAccess.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("noAccess.desc")}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => location.reload()}>
            {t("common.retry")}
          </Button>
          <Button onClick={() => (location.href = "/cdn-cgi/access/logout")}>{t("noAccess.signOut")}</Button>
        </div>
      </Card>
    </div>
  )
}
