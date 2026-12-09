import { getIcon, type IconName } from "@vulkara/ui/icons/catalog"

/**
 * A host-mounted row's mark as inline SVG. A plugin row takes the plugin's own markup rather than a catalog name, so a
 * built-in plugin composes the app's artwork into that shape instead of copying it into a second file.
 */
export function mark(name: IconName) {
  const icon = getIcon(name)

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${icon.viewBox}" fill="none" aria-hidden="true">${icon.body}</svg>`
}
