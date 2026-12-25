// PMT ISSUE [261225]: declare the built-in plot plugin so the host can load its code block renderer and copy.
import { builtinCatalog } from "@vulkara/vkx/gui/builtin"
import { Plugin } from "@vulkara/vkx/gui"
import en from "./i18n/en"

export default Plugin.define({ i18n: builtinCatalog({ en, zh: () => import("./i18n/zh") }) })
