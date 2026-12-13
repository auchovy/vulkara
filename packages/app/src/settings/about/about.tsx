import { createEffect, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import { useDialog } from "@vulkara/ui/context/dialog"
import { Tooltip } from "@vulkara/ui/tooltip"
import { Icon } from "@vulkara/ui/icon"
import { Button } from "@vulkara/ui/button"
import { BrandWordmark } from "@vulkara/ui/brand-wordmark"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform } from "@/runtime/platform/platform"
import { ExternalLink } from "@/runtime/platform/external-link"
import { showToast } from "@/shell/notifications/toast"
import legal from "./legal.svg"

const upstream = "https://github.com/auchovy/vulkara"

const author = "https://github.com/auchovy"

const issues = "https://distribution.tianhan.cc/issues"

export function SettingsAbout() {
  const language = useLanguage()
  const platform = usePlatform()
  const dialog = useDialog()
  const [copy, setCopy] = createStore({ pending: false, copied: false, forceCopied: false })
  const version = () => platform.version ?? language.t("settings.about.devVersion")

  createEffect(() => {
    if (!copy.copied) return

    const close = setTimeout(() => setCopy("forceCopied", false), 2000)
    const reset = setTimeout(() => setCopy("copied", false), 2120)

    onCleanup(() => {
      clearTimeout(close)
      clearTimeout(reset)
    })
  })

  const copyVersion = async () => {
    if (copy.pending) return

    setCopy({ pending: true, copied: false, forceCopied: false })

    // The clipboard copies the raw version, so it can be pasted into an issue as is. On a plain-HTTP LAN
    // origin `navigator.clipboard` is undefined, so the write can be missing rather than failing; report
    // that through the same toast. Wrapping the call keeps a synchronous throw inside the chain.
    await Promise.resolve()
      .then(() => {
        const written = platform.writeClipboardText?.(version()) ?? navigator.clipboard?.writeText(version())

        if (!written) throw new Error("clipboard unavailable")

        return written
      })
      .then(() => setCopy({ copied: true, forceCopied: true }))
      .catch(() =>
        showToast({
          variant: "error",
          title: language.t("settings.about.copyVersionFailed"),
        }),
      )
      .finally(() => setCopy("pending", false))
  }

  const showNotices = async () => {
    // The license texts load only when someone reads them.
    const loaded = await import("./notices/dialog").catch(() => undefined)

    if (!loaded) {
      showToast({ variant: "error", title: language.t("settings.about.notices.loadFailed") })

      return
    }

    void dialog.show(() => <loaded.default />)
  }

  return (
    <div class="settings-about-content">
      <div class="settings-about-intro">
        <Tooltip
          value={language.t(copy.copied ? "common.copied" : "ui.message.copy")}
          placement="top"
          forceOpen={copy.forceCopied ? true : undefined}
        >
          <button
            type="button"
            class="settings-about-version disabled:opacity-60"
            disabled={copy.pending}
            aria-label={language.t("settings.about.copyVersion", { version: version() })}
            onClick={() => void copyVersion()}
          >
            <span>
              {language.rich("settings.about.productVersion", {
                version: <bdi dir="ltr">{version()}</bdi>,
              })}
            </span>
            {/* Without a copy glyph the pill reads as static text rather than a button. */}
            <Icon name="outline-copy" size="small" class="size-3 shrink-0 opacity-60" aria-hidden="true" />
          </button>
        </Tooltip>
        <p>{language.t("settings.about.license")}</p>
      </div>

      <BrandWordmark class="settings-about-wordmark" />

      <div class="settings-about-identity">
        <p class="settings-about-description">{language.t("settings.about.description")}</p>
        <div class="settings-about-copy">
          <p>{language.t("settings.about.intro")}</p>
          <p>{language.t("settings.about.features")}</p>
        </div>
        <p class="settings-about-author">
          {language.rich("settings.about.author", {
            link: (
              <ExternalLink href={author}>
                <bdi dir="ltr">Luo TianSheng</bdi>
              </ExternalLink>
            ),
          })}
        </p>
      </div>

      <div class="settings-about-details">
        <p>
          <button type="button" class="settings-about-link" onClick={() => void showNotices()}>
            {language.t("settings.about.notices.title")}
          </button>
        </p>
      </div>

      <p class="settings-about-faint">
        {language.rich("settings.about.basedOnOpenCode", {
          link: (
            <ExternalLink href={upstream}>
              <bdi dir="ltr">OpenCode</bdi>
            </ExternalLink>
          ),
        })}
      </p>

      <img class="settings-about-legal" src={legal} alt="" />
      <div class="settings-about-copyright">
        <p>{language.t("settings.about.copyright")}</p>
      </div>

      <div class="settings-about-feedback">
        <Button variant="outline" size="small" onClick={() => platform.openExternal(issues)}>
          {language.t("settings.about.feedback")}
        </Button>
      </div>
    </div>
  )
}
