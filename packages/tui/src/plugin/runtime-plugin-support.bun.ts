import { ensurePluginRuntime, provides } from "@vulkara/vix/runtime"
import { Plugin, PluginContextProvider, usePlugin } from "@vulkara/vix/tui"
import { ensureRuntimePluginSupport } from "@opentui/solid/runtime-plugin-support/configure"

ensurePluginRuntime()
ensureRuntimePluginSupport({
  additional: {
    "@vulkara/vix/tui": { Plugin, PluginContextProvider, usePlugin },
  },
  preserve: provides,
})
