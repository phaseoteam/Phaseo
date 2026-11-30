import type * as React from "react"
import { CopyButton as SharedCopyButton, type CopyButtonProps } from "@phaseo/ui/copy-button"
import { writeClipboardText } from "@/lib/clipboard"

export { buttonVariants, type CopyButtonProps } from "@phaseo/ui/copy-button"

// The shared copy button takes its clipboard writer as a prop; the website passes the one with a textarea fallback.
function CopyButton(props: CopyButtonProps): React.JSX.Element {
  return <SharedCopyButton copy={writeClipboardText} {...props} />
}

export { CopyButton }
