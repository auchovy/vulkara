// PMT ISSUE [261230]: markdown path links must expose their full path for copying. A native `title` tooltip vanished
// on mouse-out and could not be selected, so paths live only in data attributes and right-click opens a copy menu.
// PMT ISSUE [261230]: `localLinkTarget` moved here from markdown.tsx so clicks and the context menu resolve one way.
// PMT ISSUE [261231]: right-click prefers the host's native OS menu; the in-page menu is the fallback without one.

import type { MarkdownContextMenu } from "../context/markdown"

/** A right-click that landed on a markdown path link, with the pointer position for an anchored menu. */
export type PathContextMenu = { path: string; x: number; y: number }

/** The full path a click or right-click on rendered markdown points at, if any. */
export function localLinkTarget(target: EventTarget | null) {
  if (!(target instanceof Element)) return
  const link = target.closest("a[data-local-link]")

  if (link instanceof HTMLElement) return link.dataset.localLink
  // Bare inline paths such as `src/app.ts` resolve like their link form.
  const code = target.closest(':not(pre) > code[data-inline-code-kind="path"]')

  if (code instanceof HTMLElement && !code.closest("a"))
    return code.dataset.localPath ?? (code.textContent?.trim() || undefined)
}

/**
 * Opens the path-link context menu: the host's native OS menu when injected, `false` otherwise so the caller falls
 * back to its in-page menu. Returns `true` once a menu was shown.
 */
export async function openPathContextMenu(
  menu: PathContextMenu,
  native: MarkdownContextMenu | undefined,
  copyLabel: string,
  copy: (path: string) => void,
) {
  if (!native) return false
  const id = await native([{ id: "copy-path", label: copyLabel }], { x: menu.x, y: menu.y })

  if (id === "copy-path") copy(menu.path)

  return true
}

export function setupPathContextMenu(root: HTMLDivElement, open: (menu: PathContextMenu) => void) {
  const handleContextMenu = (event: MouseEvent) => {
    if (event.defaultPrevented) return
    const path = localLinkTarget(event.target)

    if (!path) return
    // A live selection means the user wants the selected text, not the whole path; keep the default behaviour.
    const selection = window.getSelection()

    if (selection && !selection.isCollapsed && root.contains(selection.anchorNode)) return
    event.preventDefault()
    open({ path, x: event.clientX, y: event.clientY })
  }

  root.addEventListener("contextmenu", handleContextMenu)

  return () => root.removeEventListener("contextmenu", handleContextMenu)
}
