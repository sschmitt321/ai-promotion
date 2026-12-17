import * as React from "react"

import { AsyncButton as BaseAsyncButton, type AsyncButtonProps } from "@/components/ui/async-button"
import { CopyButton as BaseCopyButton, type CopyButtonProps } from "@/components/ui/copy-button"
import { DataTable as BaseDataTable, type DataTableProps } from "@/components/ui/data-table"
import { HoldButton as BaseHoldButton, type HoldButtonProps } from "@/components/ui/hold-button"
import { useI18n } from "@/i18n"

export type { Column } from "@/components/ui/data-table"

/*
 * The freeui components print a few English words of their own (Working…, Next, Copied).
 * These wrappers fill those props from the language pack; pages import from here.
 */

export function AsyncButton(props: AsyncButtonProps) {
  const { t } = useI18n()
  return <BaseAsyncButton pendingLabel={t("common.working")} successLabel={t("common.done")} errorLabel={t("common.tryAgain")} {...props} />
}

export function CopyButton(props: CopyButtonProps) {
  const { t } = useI18n()
  return <BaseCopyButton copiedLabel={t("common.copied")} aria-label={props.label ? undefined : t("common.copyToClipboard")} {...props} />
}

export function HoldButton(props: HoldButtonProps) {
  const { t } = useI18n()
  return <BaseHoldButton confirmedLabel={t("common.done")} {...props} />
}

export function DataTable<Row>(props: DataTableProps<Row>) {
  const { t, locale } = useI18n()
  const labels = React.useMemo(
    () => ({
      previous: t("common.previous"),
      next: t("common.next"),
      page: t("common.page"),
      range: (from: string, to: string, total: string) => t("common.range", { from, to, total }),
      rows: (from: string, to: string, total: string) => t("common.rows", { from, to, total }),
      sortedBy: (column: string, direction: "asc" | "desc") => t("common.sortedBy", { column, direction: t(direction === "asc" ? "common.ascending" : "common.descending") }),
    }),
    [t, locale],
  )
  return <BaseDataTable empty={t("common.noResults")} locale={locale} labels={labels} {...props} />
}
