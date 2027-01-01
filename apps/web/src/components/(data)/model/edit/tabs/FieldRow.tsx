import type { ReactNode } from "react"
import { Label } from "@/components/ui/label"

const DEFAULT_ROW_CLASS = "grid gap-2 md:grid-cols-[220px_minmax(0,1fr)] md:items-start"

/**
 * A labelled row in the model editor's tabs: the label (and optional description) on the left, the control on the
 * right. `className` replaces the row's grid classes; `bareLabel` puts the label straight into the grid, without the
 * description column.
 */
export function FieldRow({
  label,
  description,
  htmlFor,
  className = DEFAULT_ROW_CLASS,
  bareLabel = false,
  children,
}: {
  label: string
  description?: string
  htmlFor?: string
  className?: string
  bareLabel?: boolean
  children: ReactNode
}) {
  if (bareLabel) {
    return (
      <div className={className}>
        <Label htmlFor={htmlFor} className="text-sm font-medium">{label}</Label>
        <div>{children}</div>
      </div>
    )
  }

  return (
    <div className={className}>
      <div className="space-y-0.5">
        <Label htmlFor={htmlFor} className="text-sm font-medium">{label}</Label>
        {description ? (
          <p className="text-xs text-muted-foreground">{description}</p>
        ) : null}
      </div>
      <div>{children}</div>
    </div>
  )
}
