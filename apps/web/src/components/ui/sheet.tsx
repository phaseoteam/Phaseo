import * as React from "react"
import { SheetContent as SharedSheetContent } from "@phaseo/ui/sheet"
import { useTranslations } from "@/i18n/react"

export {
  Sheet,
  SheetClose,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@phaseo/ui/sheet"

// The shared sheet takes its "Close" text as a prop; the website passes its translation.
function SheetContent(props: React.ComponentProps<typeof SharedSheetContent>) {
  const t = useTranslations("Common.accessibility")
  return <SharedSheetContent closeLabel={t("close")} {...props} />
}

export { SheetContent }
