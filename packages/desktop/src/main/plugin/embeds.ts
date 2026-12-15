import { ImageView, screen } from "electron"
import { createCornerImages } from "../native/corners"
import { createEmbedRegistry } from "./embeds-registry"

/**
 * The web pages main plugins hand to the host. Each stays hidden until its window's renderer lays
 * it out and the plugin shows it; the renderer's bounds already include the window zoom.
 */
export function createEmbeds() {
  return createEmbedRegistry({
    screen,
    createCorner: () => new ImageView(),
    createImages: createCornerImages,
  })
}
