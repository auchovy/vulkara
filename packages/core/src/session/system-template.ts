export * as SessionSystemTemplate from "./system-template.js"

import type { Agent } from "@vulkara/schema/agent"
import type { Model } from "@vulkara/schema/model"
import { SessionSystemPrompt } from "./system-prompt.js"

/**
 * The system text for the request's agent part: a custom agent prompt passes through untouched, otherwise
 * the one prompt template is rendered against the offered tool names.
 *
 * There used to be per-family templates here — a separate text for GPT, Astra, Kimi, Trinity, Muse and an
 * appended Anthropic block, selected by substring match on the catalog model id. They have been removed: one
 * prompt is the whole instruction set now, so a model cannot end up with a different set of rules depending
 * on which family its id happens to contain. Keeping them in sync was the real cost, and it was never paid.
 */
export const resolve = (input: { readonly agent: Agent.Info; readonly tools: ReadonlyArray<string> }) =>
  input.agent.system ? input.agent.system : SessionSystemPrompt.make(input.tools)

/** Kept for callers that ask about a model family; there is only one template left, so this is always undefined. */
export const select = (_model: Model.Info) => undefined
