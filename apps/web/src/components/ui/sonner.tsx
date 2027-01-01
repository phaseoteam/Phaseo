import type * as React from "react"
import { Toaster as SharedToaster } from "@phaseo/ui/sonner"
import { useTheme } from "@/components/theme/ThemeProvider"

// The shared toaster takes its theme as a prop; the website passes the current theme.
function Toaster(props: React.ComponentProps<typeof SharedToaster>) {
  const { theme = "system" } = useTheme()
  return <SharedToaster theme={theme as React.ComponentProps<typeof SharedToaster>["theme"]} {...props} />
}

export { Toaster }
