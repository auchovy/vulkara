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

      // A controller exists before its endpoint and credentials settle. Sending the switch then fails with 401 and
      // nothing retries it, so wait until the connection is live; a reconnect applies the switch again.
      if (!ctx || ctx.sdk.connection.status() !== "connected") continue

      void ctx.sdk.api.experimental.fleet.setEnabled({ enabled }).catch((cause: Error) => {
        console.warn("[fleet] applying the cross-device switch failed", cause)
      })
    }
  })

  return null
}
