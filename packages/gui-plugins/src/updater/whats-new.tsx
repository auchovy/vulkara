import { Button } from "@vulkara/ui/button"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@vulkara/ui/dialog"
import { Markdown } from "@vulkara/session-ui/markdown"
import { usePlugin, type DialogHandle, type SetupContext } from "@vulkara/vkx/gui"
import type definition from "./index"

/** What a version changed, one Markdown file per version, written from that version's commits. */
const changelogUrl = (version: string) => `https://vulk.auchovy.com/versions/v${version}/CHANGELOG.md`

/**
 * Shows the release notes of `current` once they load, and remembers the version as seen. A version without a file
 * only remembers the version; a failed request leaves it for the next start.
 */
export function showWhatsNew(
  ctx: SetupContext<typeof definition>,
  input: { readonly current: string; readonly markSeen: () => void },
) {
  const timers = new Set<ReturnType<typeof setTimeout>>()

  ctx.signal.addEventListener("abort", () => timers.forEach(clearTimeout))

  fetch(changelogUrl(input.current), { signal: ctx.signal, headers: { Accept: "text/markdown" } })
    .then((response) => {
      // A version released without notes has nothing to show, which is not a failure.
      if (response.status === 404) return ""

      return response.ok ? response.text() : undefined
    })
    .then((markdown) => {
      if (markdown === undefined) return

      if (!markdown.trim()) return input.markSeen()

      if (ctx.signal.aborted) return

      timers.add(
        setTimeout(() => {
          input.markSeen()
          ctx.dialogs.open(
            (dialog) => <DialogReleaseNotes version={input.current} markdown={markdown} dialog={dialog} />,
            { replace: true },
          )
        }, 500),
      )
    })
    .catch(() => undefined)
}

/**
 * The version's release notes as the file writes them. Its opening `# vX.Y.Z` is the dialog header, so the body starts
 * at the first section.
 */
function DialogReleaseNotes(props: { version: string; markdown: string; dialog: DialogHandle }) {
  const ctx = usePlugin<typeof definition>()

  function handleDisable() {
    ctx.stores.releaseNotes.update((draft) => {
      draft.enabled = false
    })
    props.dialog.close()
  }

  return (
    <Dialog fit containerClass="w-[min(calc(100vw-32px),640px)]!">
      <DialogHeader>
        <DialogTitleGroup title={ctx.t("releaseNotes.title")} description={`v${props.version}`} />
      </DialogHeader>
      <DialogBody class="min-h-0">
        <div class="max-h-[min(calc(100vh-220px),520px)] overflow-y-auto px-2 pb-2" data-scrollable>
          <Markdown text={props.markdown.replace(/^#\s[^\n]*\n+/, "")} cacheKey={`release-notes:${props.version}`} />
        </div>
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="neutral" class="-ms-2.5 me-auto" onClick={handleDisable}>
          {ctx.t("releaseNotes.action.hideFuture")}
        </Button>
        <Button type="button" variant="submit" autofocus onClick={() => props.dialog.close()}>
          {ctx.t("releaseNotes.action.getStarted")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
