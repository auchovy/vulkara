import { builtinCatalog } from "@vulkara/vix/gui/builtin"
import { Plugin } from "@vulkara/vix/gui"
import en from "./i18n/en"

export default Plugin.define({
  os: ["windows"],
  i18n: builtinCatalog({ en, zh: () => import("./i18n/zh") }),
})
