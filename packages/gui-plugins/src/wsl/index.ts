import { builtinCatalog } from "@vulkara/vkx/gui/builtin"
import { Plugin } from "@vulkara/vkx/gui"
import en from "./i18n/en"

export default Plugin.define({
  os: ["windows"],
  i18n: builtinCatalog({ en, zh: () => import("./i18n/zh") }),
})
