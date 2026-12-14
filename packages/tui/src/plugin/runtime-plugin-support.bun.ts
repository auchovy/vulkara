import { ensurePluginRuntime, provides } from "@vulkara/vkx/runtime"
import { Plugin, PluginContextProvider, usePlugin } from "@vulkara/vkx/tui"
import { ensureRuntimePluginSupport } from "@opentui/solid/runtime-plugin-support/configure"

ensurePluginRuntime()
ensureRuntimePluginSupport({
  additional: {
    "@vulkara/vkx/tui": { Plugin, PluginContextProvider, usePlugin },
  },
  preserve: provides,
})
