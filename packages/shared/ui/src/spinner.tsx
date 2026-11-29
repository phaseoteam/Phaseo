import { Loader2Icon } from "lucide-react"

import { cn } from "./cn"

/** A small spinning loader. `label` is its accessible name; apps pass a translation. */
function Spinner({ className, label = "Loading", ...props }: React.ComponentProps<"svg"> & { label?: string }) {
  return (
    <Loader2Icon data-slot="spinner" role="status" aria-label={label} className={cn("size-4 animate-spin", className)} {...props} />
  )
}

export { Spinner }
