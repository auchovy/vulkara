import type { VulkaraEvent } from "@vulkara/client"
import type { SelectedEvent, SubscribeOptions } from "@vulkara/client/promise/api"

type EventType = Exclude<VulkaraEvent["type"], "server.connected">

export interface EventDomain {
  readonly subscribe: <Type extends EventType = EventType>(
    options?: SubscribeOptions<Type>,
  ) => AsyncIterable<SelectedEvent<VulkaraEvent, Type>>
}
