import { BrandWordmark } from "@vulkara/ui/brand-wordmark"
import type { Platform } from "@vulkara/app/desktop"
import { onCleanup, onMount, Show } from "solid-js"
import "./splash.css"

/** Half of a 200vw speed track; the two sets repeat so the loop wraps without a seam. */
function TrackSet() {
  return (
    <div data-slot="splash-track-set">
      <span data-slot="splash-flit" />
      <span data-slot="splash-flit" />
      <span data-slot="splash-flit" />
      <span data-slot="splash-flit" />
      <span data-slot="splash-flit" />
      <span data-slot="splash-flit" />
      <span data-slot="splash-flit" />
      <span data-slot="splash-flit" />
    </div>
  )
}

/**
 * The GT-style launch stage: speed light keeps streaming across the canvas behind the wordmark, two slanted
 * convoys lead with red slashes, and a tachometer rail sweeps beneath it. Decorative layers carry no text, so the
 * wordmark keeps the accessible label.
 */
function SplashStage() {
  return (
    <div data-slot="splash-stage">
      <div data-slot="splash-field" aria-hidden="true">
        <div data-slot="splash-track" data-speed="near">
          <TrackSet />
          <TrackSet />
        </div>
        <div data-slot="splash-track" data-speed="far">
          <TrackSet />
          <TrackSet />
        </div>
      </div>
      <div data-slot="splash-speed" aria-hidden="true">
        <div data-slot="splash-convoy" data-weight="lead">
          <span data-slot="splash-band" />
          <span data-slot="splash-streak" data-kind="authority" />
          <span data-slot="splash-streak" data-kind="spark" />
          <span data-slot="splash-streak" data-kind="hairline" />
          <span data-slot="splash-streak" data-kind="ghost" />
          <span data-slot="splash-streak" data-kind="whisper" />
        </div>
        <div data-slot="splash-convoy" data-weight="trail">
          <span data-slot="splash-streak" data-kind="hairline" />
          <span data-slot="splash-streak" data-kind="danger" />
          <span data-slot="splash-streak" data-kind="ghost" />
          <span data-slot="splash-streak" data-kind="spark" />
          <span data-slot="splash-streak" data-kind="whisper" />
        </div>
      </div>
      <div data-slot="splash-core">
        <div data-slot="splash-mark">
          <div data-slot="splash-echoes" aria-hidden="true">
            <span data-slot="splash-echo" data-depth="near">
              <BrandWordmark />
            </span>
            <span data-slot="splash-echo" data-depth="far">
              <BrandWordmark />
            </span>
          </div>
          <div data-slot="splash-wordmark">
            <BrandWordmark />
          </div>
        </div>
        <div data-slot="splash-rail" aria-hidden="true">
          <span data-slot="splash-redline" />
          <span data-slot="splash-rail-scan" />
          <span data-slot="splash-runner" />
        </div>
      </div>
    </div>
  )
}

export function LoadingSplash(props: {
  deep: boolean
  firstLaunch: boolean
  platform: Platform
  drawingPaused: boolean
  onDrawStart: () => void
  onDrawEnd: () => void
}) {
  onMount(() => {
    if (!props.drawingPaused) return
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)")

    const start = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) return
      props.onDrawStart()

      if (motion.matches) props.onDrawEnd()
    }

    window.addEventListener("focus", start)
    document.addEventListener("visibilitychange", start)
    motion.addEventListener("change", start)
    start()
    onCleanup(() => {
      window.removeEventListener("focus", start)
      document.removeEventListener("visibilitychange", start)
      motion.removeEventListener("change", start)
    })
  })

  const titlebarHeight = () => {
    const zoom = props.platform.webviewZoom?.() ?? 1

    if (props.platform.os === "macos") return `max(36px, ${36 / zoom}px)`

    if (props.platform.os === "windows")
      return `max(36px, env(titlebar-area-height, ${48 / Math.min(Math.max(zoom, 0.25), 1)}px))`

    return "36px"
  }

  return (
    <Show
      when={props.firstLaunch}
      fallback={
        <div
          data-component="startup-splash"
          class="relative h-dvh w-screen overflow-hidden"
          classList={{
            "bg-v2-background-bg-deep": props.deep,
            "bg-v2-background-bg-base": !props.deep,
          }}
        >
          <SplashStage />
        </div>
      }
    >
      <div
        data-component="first-launch-splash"
        data-drawing={props.drawingPaused ? "pending" : "running"}
        aria-hidden="true"
        class="relative h-dvh w-screen overflow-hidden bg-v2-background-bg-base"
        style={{
          // Match the default session's titlebar and panel insets, so the app underneath does not move when this lifts.
          "padding-block-start": `calc(${titlebarHeight()} + ${props.platform.os === "windows" ? 1 : 8}px)`,
          "padding-block-end": "8px",
          "padding-inline": "32px",
        }}
        onAnimationEnd={(event) => {
          if (event.animationName === "first-launch-logo-in") props.onDrawEnd()
        }}
      >
        {/*
          Centered in the content area rather than parked at a fraction of the window height. The old
          `top-[25.375%]` followed the wordmark line of a 1280x800 window, and the sheet now opens maximized: on a
          tall display that put the mark well above the middle, which reads as a layout bug rather than a design
          choice, and a waiting mark has nothing to align with yet.
        */}
        <div class="flex size-full items-center justify-center" data-slot="first-launch-logo">
          <SplashStage />
        </div>
      </div>
    </Show>
  )
}
