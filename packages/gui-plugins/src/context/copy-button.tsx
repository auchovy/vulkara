import { createSignal, onCleanup } from "solid-js"
import { Icon } from "@vulkara/ui/icon"
import { IconButton } from "@vulkara/ui/icon-button"
import { Tooltip } from "@vulkara/ui/tooltip"
import { usePlugin } from "@vulkara/vix/gui"

/**
 * Copies whatever the getter returns, and says so on the button for a moment instead of raising a toast:
 * these copies sit in dense read-only panels, where a toast per click would be louder than the action.
 */
export function CopyButton(props: { text: () => string | undefined }) {
  const ctx = usePlugin()
  const [copied, setCopied] = createSignal(false)
  let timer: ReturnType<typeof setTimeout> | undefined

  onCleanup(() => clearTimeout(timer))

  return (
    <Tooltip appearance="compact" placement="top" gutter={4} value={ctx.t(copied() ? "common.copied" : "common.copy")}>
      <IconButton
        size="small"
        variant="ghost-muted"
        icon={<Icon name={copied() ? "check" : "copy"} size="small" />}
        aria-label={ctx.t(copied() ? "common.copied" : "common.copy")}
        onMouseDown={(event) => event.preventDefault()}
        onClick={async () => {
          const text = props.text()

          if (text === undefined) return
          if (!(await ctx.system.copy(text).then(() => true, () => false))) return

          setCopied(true)
          clearTimeout(timer)
          timer = setTimeout(() => setCopied(false), 1500)
        }}
      />
    </Tooltip>
  )
}
