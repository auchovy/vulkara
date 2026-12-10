import { builtinCatalog } from "@vulkara/vix/gui/builtin"
import { Plugin } from "@vulkara/vix/gui"
import en from "./i18n/en"

/** Published as `terminal.toggle`; the desktop menu names it. */
export const terminalToggleCommand = { id: "toggle", bind: "ctrl+`" }

export default Plugin.define({
  i18n: builtinCatalog({ en, zh: () => import("./i18n/zh") }),
})
