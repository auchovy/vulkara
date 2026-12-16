import { type ComponentProps } from "solid-js"
import { GlowOrb } from "@vulkara/ui/glow-orb"
import "./session-progress-indicator-v2.css"

// The app's one activity spinner, shared by the activity chip, subagent rows, task cards and loading tabs.
export function SessionProgressIndicatorV2(props: ComponentProps<typeof GlowOrb>) {
  return (
    <GlowOrb
      {...props}
      width={props.width ?? 20}
      height={props.height ?? 20}
      data-component="session-progress-indicator-v2"
      aria-hidden={props["aria-hidden"] ?? "true"}
    />
  )
}
