import type * as React from "react"
import { arSA, de, enGB, enUS, es, fr, hi, ja, ptBR, zhCN } from "date-fns/locale"
import { DatePickerInput as SharedDatePickerInput } from "@phaseo/ui/date-picker-input"
import { useLocale, useTranslations } from "@/i18n/react"
import { useDisplayFormatters } from "@/components/providers/DisplayPreferencesProvider"

const DATE_PICKER_LOCALES = {
  "ar-SA": arSA,
  "de-DE": de,
  "en-GB": enGB,
  "en-US": enUS,
  "en-XA": enUS,
  "es-ES": es,
  "fr-FR": fr,
  hi,
  ja,
  "pt-BR": ptBR,
  "zh-Hans": zhCN,
} as const

// The shared date picker takes its locale, "Pick a date" text and date formatter as props; the website passes its own.
export function DatePickerInput(props: React.ComponentProps<typeof SharedDatePickerInput>) {
  const locale = useLocale()
  const t = useTranslations("Common.ui.datePicker")
  const format = useDisplayFormatters()

  return (
    <SharedDatePickerInput
      locale={DATE_PICKER_LOCALES[locale as keyof typeof DATE_PICKER_LOCALES] ?? enUS}
      pickDateLabel={t("pickDate")}
      formatDate={(value) => format.calendarDate(`${value}T00:00:00.000Z`, value)}
      {...props}
    />
  )
}
