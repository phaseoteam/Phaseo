import type * as React from "react"
import { Spinner as SharedSpinner } from "@phaseo/ui/spinner"
import { useTranslations } from "@/i18n/react"

// The shared spinner takes its accessible name as a prop; the website passes its translation.
function Spinner(props: React.ComponentProps<typeof SharedSpinner>) {
  const t = useTranslations("Common.ui.accessibility")
  return <SharedSpinner label={t("loading")} {...props} />
}

export { Spinner }
