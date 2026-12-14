import { createEffect, createSignal, onCleanup, onMount, Show, type JSX } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform, type UpdateInfo } from "@/runtime/platform/platform"

/**
 * The update control at the end of the rail's account row, in the slot the connection dot occupies. It takes that slot
 * only when the store offers a newer release, and it is the download itself: the glyph opens into a ring that fills with
 * the transfer and carries the percentage in the middle. A finished download is handed to the system installer, which is
 * as far as an unsigned build can go.
 */
export function ReplicaUpdateButton(props: { fallback?: JSX.Element }) {
  const platform = usePlatform()
  const language = useLanguage()
  const [state, setState] = createSignal<UpdateInfo>({ status: "idle" })

  const refresh = async () => {
    const next = await platform.updateCheck?.()

    if (next) setState(next)
  }

  onMount(() => {
    void refresh()
    // The store changes when someone publishes; an hourly poll is cheap and keeps a long-running window current.
    const timer = setInterval(() => void refresh(), 60 * 60_000)
    onCleanup(() => clearInterval(timer))
  })

  // While a transfer runs, main owns the percentage; read it back instead of guessing here.
  createEffect(() => {
    if (state().status !== "downloading") return

    const timer = setInterval(() => void refresh(), 400)
    onCleanup(() => clearInterval(timer))
  })

  const percent = () => Math.min(100, Math.max(0, Math.round(state().percent ?? 0)))

  const label = () => {
    if (state().status === "ready") return language.t("replica.update.open")

    if (state().status === "error") return language.t("replica.update.retry")

    return language.t("replica.update.download", { version: state().version ?? "" })
  }

  const activate = async () => {
    if (state().status === "ready") {
      await platform.updateOpen?.()

      return
    }

    setState({ ...state(), status: "downloading", percent: 0 })

    const next = await platform.updateDownload?.()

    if (!next) return

    setState(next)

    // The download ends in a file the system installer knows how to open; nothing else can happen without signing.
    if (next.status === "ready") await platform.updateOpen?.()
  }

  return (
    <Show when={state().status !== "idle"} fallback={props.fallback}>
      <button
        type="button"
        data-replica-control
        data-slot="replica-update"
        data-state={state().status}
        aria-label={label()}
        title={label()}
        onClick={() => void activate()}
        class="relative grid size-6 shrink-0 place-items-center rounded-[var(--radius-sm)] text-[var(--color-text-secondary)] transition-all duration-200 hover:text-[var(--color-text-primary)] focus-visible:bg-[var(--color-hover)] focus-visible:text-[var(--color-text-primary)] focus-visible:outline-none data-[state=downloading]:size-8 data-[state=downloading]:rounded-full data-[state=ready]:text-[var(--v2-state-fg-success)]"
      >
        <Show when={state().status === "downloading"} fallback={<UpdateGlyph ready={state().status === "ready"} />}>
          <svg viewBox="0 0 36 36" class="absolute inset-0 size-full -rotate-90" aria-hidden="true">
            <circle cx="18" cy="18" r="16" fill="none" stroke="var(--color-border-base)" stroke-width="2" />
            <circle
              cx="18"
              cy="18"
              r="16"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              pathLength="100"
              stroke-dasharray="100"
              stroke-dashoffset={100 - percent()}
            />
          </svg>
          <span class="text-[11px] leading-none font-medium tabular-nums">{percent()}</span>
        </Show>
      </button>
    </Show>
  )
}

function UpdateGlyph(props: { ready: boolean }) {
  return (
    <svg viewBox="0 0 16 16" class="size-4" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
      <Show
        when={props.ready}
        fallback={
          <>
            <path d="M8 2.5v7" stroke-linecap="round" />
            <path d="M5 6.5 8 9.5l3-3" stroke-linecap="round" stroke-linejoin="round" />
            <path d="M2.5 11.5v1a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-1" stroke-linecap="round" />
          </>
        }
      >
        <path d="M3.5 8.5 6.5 11.5 12.5 4.5" stroke-linecap="round" stroke-linejoin="round" />
      </Show>
    </svg>
  )
}
