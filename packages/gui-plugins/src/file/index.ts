import { builtinCatalog } from "@vulkara/vix/gui/builtin"
import { Plugin, Store } from "@vulkara/vix/gui"
import { Schema } from "effect"
import { OpenAppPreferences } from "./apps"
import en from "./i18n/en"

/** Paths a rendered message already checked, keyed by server, workspace root, the writing directory and the href. */
const RememberedLinkExists = Schema.Struct({
  entries: Schema.Record(Schema.String, Schema.Boolean),
})

export default Plugin.define({
  stores: {
    // The open-in-app choice. Only the desktop reads it.
    app: Store.global(OpenAppPreferences, { app: "finder" }, "open.app"),
    // A message never changes, so a path it already checked keeps its answer across screens, windows and restarts.
    linkExists: Store.global(RememberedLinkExists, { entries: {} }),
  },
  i18n: builtinCatalog({ en, zh: () => import("./i18n/zh") }),
})
