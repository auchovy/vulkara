import { builtinCatalog } from "@vulkara/vix/gui/builtin"
import { Plugin } from "@vulkara/vix/gui"
import en from "./i18n/en"

/** Read-only previews of Word, Excel and PowerPoint files in the file view. */
export default Plugin.define({
  i18n: builtinCatalog({ en, zh: () => import("./i18n/zh") }),
})
