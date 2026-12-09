import { Schema } from "effect"

/**
 * Host-supplied session annotations, durable and opaque to core. Keys are
 * arbitrary; values must be JSON-serializable. Children and forks inherit
 * the parent's current metadata unless the creator supplies its own.
 */
export const SessionMetadata = Schema.Record(Schema.String, Schema.Json).annotate({
  identifier: "Session.Metadata",
})
export type SessionMetadata = typeof SessionMetadata.Type

/**
 * Completed turns replay their reasoning in every later request. It is part of the transcript the model wrote,
 * and dropping it made the next step re-derive conclusions the previous one had already reached: one session
 * measured 874 steps that wrote over 500 characters of thinking and no reply at all, and a conclusion had to be
 * rebuilt 140 steps after it was first established.
 *
 * There is no switch. The reasoning is projected from the durable message exactly like its text and tool calls,
 * so it is byte-stable inside an epoch and rides the provider cache instead of being re-sent on every step.
 */
