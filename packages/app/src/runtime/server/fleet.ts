import { createEffect } from "solid-js"
import { ServerConnection } from "@/runtime/server/registry"
import { useGlobal } from "@/runtime/server/runtime"
import { useSettings } from "@/settings/model"

/**
 * Applies the experimental cross-device switch to every connected server. The setting is the only source of truth:
 * a server that restarted re-registers when this effect runs again, and turning the switch off stops its heartbeats.
 */
export function FleetSettingsBridge() {
  const global = useGlobal()
  const settings = useSettings()

  createEffect(() => {
    const enabled = settings.experimental.crossDeviceShare()

    for (const conn of global.servers.list()) {
      const ctx = global.serverCtx(ServerConnection.key(conn))

      if (!ctx) continue

      void ctx.sdk.api.experimental.fleet.setEnabled({ enabled }).catch(() => undefined)
    }
  })

  return null
}
