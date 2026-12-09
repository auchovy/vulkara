// The module lists only: `gui()` reads them at build time, so this file imports nothing.

/**
 * The modules a plugin's `./gui-experimental` bundle may require that both processes provide, each its own instance.
 * Main maps `@vulkara/vix/gui` to the main SDK and a window maps `@vulkara/vix/gui/main` to the window SDK:
 * both export the same `Plugin`, `Store`, `Ipc`, `Contract` and `Registry`, so one definition and contract serve both
 * processes. `@vulkara/vix/rpc` is here because a plugin's `./rpc` contract imports it, and its GUI imports that
 * contract.
 */
export const pluginSharedModules = [
  "effect",
  "@vulkara/vix/gui",
  "@vulkara/vix/gui/main",
  "@vulkara/vix/rpc",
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
  "@vulkara/vix/gui/file",
  "@vulkara/vix/gui/review",
  "@vulkara/vix/gui/browser",
  "@vulkara/client/solid",
] as const

/** A module name in `pluginSharedModules` or `pluginWindowModules`. */
export type PluginModule = (typeof pluginSharedModules)[number] | (typeof pluginWindowModules)[number]

/**
 * Bundles built before the plugin SDK took its current name import the SDK as `@vulkara/plugin`. Map those names onto
 * the current modules so an old bundle keeps resolving to the host's own instances. Drop this alias once no shipped
 * bundle references the old name anymore (`docs/vix/spec.md` §7).
 */
export function legacyPluginModule(name: string) {
  if (name === "@vulkara/plugin") return "@vulkara/vix"

  if (name.startsWith("@vulkara/plugin/")) return `@vulkara/vix/${name.slice("@vulkara/plugin/".length)}`

  return name
}
