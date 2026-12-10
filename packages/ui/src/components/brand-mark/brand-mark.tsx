import "./brand-mark.css"

/**
 * The product icon: the solid Vulkara tile with the `VK` letters knocked out in white, drawn on the 64 grid from
 * `packages/ui/src/assets/favicon/favicon-v3.svg`. The brand colour is fixed rather than a theme token, so the mark reads the same
 * in either colour scheme.
 */
export function BrandMark(props: { class?: string; label?: string }) {
  return (
    <svg
      data-component="brand-mark"
      class={props.class}
      viewBox="0 0 64 64"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label={props.label ?? "Vulkara"}
    >
      <rect width="64" height="64" rx="15" fill="#d2442b" />
      <path
        d="M16.79 21.75 21.74 34.23 26.71 21.75H32.50L23.86 42.25H19.62L11.0 21.75ZM39.16 30.21 45.66 21.75H52.24L44.11 31.46L53.0 42.25H46.10L39.16 33.36V42.25H33.83V21.75H39.16Z"
        fill="#ffffff"
      />
    </svg>
  )
}
