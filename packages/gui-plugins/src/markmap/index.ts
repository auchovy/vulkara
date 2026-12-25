// PMT ISSUE [261225]: declare the built-in markmap plugin so its id stays reserved and its copy loads with the host.
import { builtinCatalog } from "@vulkara/vkx/gui/builtin"
import { Plugin } from "@vulkara/vkx/gui"
import en from "./i18n/en"

export default Plugin.define({ i18n: builtinCatalog({ en, zh: () => import("./i18n/zh") }) })
