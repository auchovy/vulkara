import { builtinCatalog } from "@vulkara/vix/gui/builtin"
import { Plugin, Store } from "@vulkara/vix/gui"
import { History } from "./history"
import en from "./i18n/en"

export default Plugin.define({
  stores: {
    // Pages the browser showed, for the new tab page and the address field's suggestions. One list for every
    // session and server, kept on this device.
    history: Store.global(History, { visits: [] }),
  },
  i18n: builtinCatalog({ en, zh: () => import("./i18n/zh") }),
})
