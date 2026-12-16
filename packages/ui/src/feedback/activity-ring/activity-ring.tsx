import { type ComponentProps } from "solid-js"
import { Spinner } from "../../components/spinner/spinner"

export function ActivityRing(props: ComponentProps<typeof Spinner>) {
  return (
    <Spinner
      {...props}
      width={props.width ?? 20}
      height={props.height ?? 20}
      data-component="activity-ring"
      aria-hidden={props["aria-hidden"] ?? "true"}
    />
  )
}
