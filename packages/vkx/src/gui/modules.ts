// The module lists only: `gui()` reads them at build time, so this file imports nothing.

/**
 * The modules a plugin's `./gui-experimental` bundle may require that both processes provide, each its own instance.
 * Main maps `@vulkara/vkx/gui` to the main SDK and a window maps `@vulkara/vkx/gui/main` to the window SDK:
 * both export the same `Plugin`, `Store`, `Ipc`, `Contract` and `Registry`, so one definition and contract serve both
 * processes. `@vulkara/vkx/rpc` is here because a plugin's `./rpc` contract imports it, and its GUI imports that
 * contract.
 */
export const pluginSharedModules = [
  "effect",
  "@vulkara/vkx/gui",
  "@vulkara/vkx/gui/main",
  "@vulkara/vkx/rpc",
  "@vulkara/schema/rpc",
  "@vulkara/client",
  "@vulkara/client/effect",
] as const

/**
 * The modules only a window provides to a plugin's `./gui-experimental` bundle; main gives the bundle an inert
 * placeholder.
 */
export const pluginWindowModules = [
  "solid-js",
  "solid-js/web",
  "solid-js/store",
  "@vulkara/vkx/gui/file",
  "@vulkara/vkx/gui/review",
  "@vulkara/vkx/gui/browser",
  "@vulkara/client/solid",
] as const

/** A module name in `pluginSharedModules` or `pluginWindowModules`. */
export type PluginModule = (typeof pluginSharedModules)[number] | (typeof pluginWindowModules)[number]
