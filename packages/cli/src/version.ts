import { Option, Schema } from "effect"

declare const VULKARA_VERSION: string
declare const VULKARA_CHANNEL: string
declare const VULKARA_ARTIFACT: string
declare const VULKARA_RELEASE_HIGHLIGHTS: string

const version = typeof VULKARA_VERSION === "string" ? VULKARA_VERSION : "local"
const channel = typeof VULKARA_CHANNEL === "string" ? VULKARA_CHANNEL : "local"
const artifact = typeof VULKARA_ARTIFACT === "string" ? VULKARA_ARTIFACT : "cli"
// Stable release builds embed the release notes' Highlights; every other build has none.
const highlights =
  typeof VULKARA_RELEASE_HIGHLIGHTS === "string"
    ? Option.getOrElse(
        Schema.decodeUnknownOption(
          Schema.fromJsonString(Schema.Array(Schema.Struct({ title: Schema.String, body: Schema.String }))),
        )(VULKARA_RELEASE_HIGHLIGHTS),
        () => [],
      )
    : []

export {
  version as VULKARA_VERSION,
  channel as VULKARA_CHANNEL,
  artifact as VULKARA_ARTIFACT,
  highlights as VULKARA_HIGHLIGHTS,
}
export const VULKARA_LOCAL = channel === "local"
