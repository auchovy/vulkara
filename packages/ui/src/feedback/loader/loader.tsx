import { splitProps, type ComponentProps } from "solid-js"
import { syncSpinPhase } from "../../hooks/spin-phase"
import "./loader.css"

export function Loader(props: ComponentProps<"svg">) {
  const [local, rest] = splitProps(props, ["class", "classList", "width", "height"])

  // The rotating box is an HTML element so the compositor owns the transform; an animated transform on the SVG
  // root stays on the main thread and makes every frame restyle the sidebar that holds dozens of loaders.
  return (
    <span ref={syncSpinPhase} data-component="loader-v2">
      <svg
        {...rest}
        class={local.class}
        classList={local.classList}
        width={local.width ?? 16}
        height={local.height ?? 16}
        viewBox="0 0 16 16"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden={rest["aria-hidden"] ?? "true"}
      >
        <circle cx="8" cy="8" r="6" data-slot="loader-v2-background" stroke-width="2" />
        <circle
          cx="8"
          cy="8"
          r="6"
          data-slot="loader-v2-progress"
          pathLength="100"
          stroke-width="2"
          stroke-dasharray="33 67"
        />
      </svg>
    </span>
  )
}
