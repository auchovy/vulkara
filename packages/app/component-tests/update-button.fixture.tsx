import { render } from "solid-js/web"
import { LanguageProvider } from "@/runtime/i18n/language"
import { PlatformProvider, type Platform, type UpdateInfo } from "@/runtime/platform/platform"
import { ReplicaUpdateButton } from "@/shell/replica/update-button"

const base: Platform = {
  platform: "web",
  openExternal: () => undefined,
  restart: async () => undefined,
  notify: async () => undefined,
}

/** Mounts the real rail control over a scripted update host, so the states it renders are the ones shipping. */
export function mountUpdateButton(input: {
  check: () => Promise<UpdateInfo>
  download: () => Promise<UpdateInfo>
  open: () => Promise<boolean>
}) {
  const host = document.createElement("div")
  host.dataset.testid = "update-button-fixture"
  host.style.cssText = "position:fixed;inset:24px;display:flex;align-items:flex-start;padding:0 24px"
  document.body.appendChild(host)

  const dispose = render(
    () => (
      <LanguageProvider locale="en">
        <PlatformProvider
          value={{ ...base, updateCheck: input.check, updateDownload: input.download, updateOpen: input.open }}
        >
          <ReplicaUpdateButton />
        </PlatformProvider>
      </LanguageProvider>
    ),
    host,
  )

  return {
    host,
    unmount: () => {
      dispose()
      host.remove()
    },
  }
}
