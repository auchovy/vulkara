import { createReactiveTimelineProjection } from "@vulkara/session-ui/timeline/projection"

export { reuseTimelineRows } from "@vulkara/session-ui/timeline/projection"

export function createTimelineProjection(input: Parameters<typeof createReactiveTimelineProjection>[0]) {
  return createReactiveTimelineProjection(input)
}
