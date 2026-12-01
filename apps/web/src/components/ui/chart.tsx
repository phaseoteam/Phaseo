import type * as React from "react"
import { ChartTooltipContent as SharedChartTooltipContent } from "@phaseo/ui/chart"
import { useDisplayFormatters } from "@/components/providers/DisplayPreferencesProvider"

export {
  ChartContainer,
  ChartTooltip,
  ChartLegend,
  ChartLegendContent,
  ChartStyle,
  type ChartConfig,
} from "@phaseo/ui/chart"

// The shared tooltip takes its number formatter as a prop; the website passes the reader's display preferences.
function ChartTooltipContent(props: React.ComponentProps<typeof SharedChartTooltipContent>) {
  const format = useDisplayFormatters()
  return <SharedChartTooltipContent formatNumber={(value) => format.number(value)} {...props} />
}

export { ChartTooltipContent }
