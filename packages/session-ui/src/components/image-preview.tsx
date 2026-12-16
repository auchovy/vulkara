import { useDialog } from "@vulkara/ui/context/dialog"
import { useI18n } from "@vulkara/ui/context/i18n"
import { ImagePreview, type ImagePreviewItem } from "@vulkara/ui/image-preview"

// Images wired for preview inside one conversation, in document order. A WeakSet marks the thumbnails the session
// wired itself, so collecting the set never picks up unrelated images that happen to share the page.
const previewable = new WeakSet<HTMLImageElement>()

const CONVERSATION_SCOPES = [
  '[data-component="answer-page"]',
  '[data-component="session-timeline"]',
  '[data-component="session-preparing"]',
].join(", ")

function collect(image: HTMLImageElement): ImagePreviewItem[] {
  const scope =
    image.closest(CONVERSATION_SCOPES) ??
    image.closest('[data-component="user-message"], [data-component="markdown"]') ??
    image.parentElement

  if (!scope) return []

  return Array.from(scope.querySelectorAll<HTMLImageElement>("img")).flatMap((candidate) => {
    if (!previewable.has(candidate)) return []
    const src = candidate.currentSrc || candidate.getAttribute("src")

    return src ? [{ src, alt: candidate.alt || undefined, origin: candidate }] : []
  })
}

export function createImagePreview() {
  const dialog = useDialog()
  const i18n = useI18n()

  const open = (event: MouseEvent | KeyboardEvent) => {
    const image = event.currentTarget

    if (!(image instanceof HTMLImageElement)) return
    const src = image.currentSrc || image.getAttribute("src")

    if (!src) return
    const alt = image.alt || i18n.t("ui.imagePreview.alt")
    event.preventDefault()
    event.stopPropagation()
    const images = collect(image)
    const index = images.findIndex((item) => item.origin === image)
    const gallery = images.length > 1 && index >= 0 ? { images, index } : undefined
    dialog.show(() => <ImagePreview src={src} alt={alt} origin={image} gallery={gallery} />)
  }

  const wire = (image: HTMLImageElement) => {
    previewable.add(image)
    image.setAttribute("role", "button")
    image.setAttribute("aria-haspopup", "dialog")
    image.setAttribute("aria-label", image.alt || i18n.t("ui.imagePreview.alt"))
    image.tabIndex = 0
    image.onclick = open
    image.onkeydown = (event) => {
      if (event.key !== "Enter" && event.key !== " ") return
      open(event)
    }
  }

  /**
   * Pass a rendered `<img>` (as a `ref`) to wire that one image, or a container to wire the images already inside it.
   * A container scan cannot reach an image that mounts later, such as one behind a `<Show>`, which never opens.
   */
  return (target: HTMLElement) => {
    if (target instanceof HTMLImageElement) {
      wire(target)

      return
    }

    target.querySelectorAll<HTMLImageElement>("img").forEach(wire)
  }
}
