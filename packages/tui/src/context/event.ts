import type { VulkaraEvent } from "@vulkara/client"
import { useClient } from "./client"

type EventMetadata = {
  directory: string | undefined
}
type VulkaraEventMap = { [Type in VulkaraEvent["type"]]: Extract<VulkaraEvent, { type: Type }> }

export function useEvent() {
  const client = useClient()

  function subscribe(handler: (event: VulkaraEvent, metadata: EventMetadata) => void) {
    return client.event.listen(({ details }) => {
      if (details.type === "server.connected") return
      handler(details, { directory: details.location?.directory })
    })
  }

  function on<T extends VulkaraEvent["type"]>(
    type: T,
    handler: (event: VulkaraEventMap[T], metadata: EventMetadata) => void,
  ) {
    return client.event.on(type, (event) => {
      handler(event, { directory: event.location?.directory })
    })
  }

  return {
    subscribe,
    on,
  }
}
