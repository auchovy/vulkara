import { describe, expect, test } from "bun:test"
import type { Agent } from "@vulkara/schema/agent"
import { SessionSystemPrompt } from "../src/session/system-prompt"
import { SessionSystemTemplate } from "../src/session/system-template"

/**
 * One prompt template serves every model. The per-family templates (GPT, Astra, Kimi, Trinity, Muse, and an
 * appended Anthropic block) were removed: keeping several copies of the instruction set in step was a cost
 * nobody paid, and it meant a model's rules depended on which family its id happened to contain.
 */
const agentWithoutSystem = { system: undefined } as Agent.Info
const agentWithEmptySystem = { system: "" } as Agent.Info
const agentWithCustomSystem = { system: "custom agent prompt" } as Agent.Info

const tools = ["shell", "write", "edit", "read"]

describe("SessionSystemTemplate.resolve", () => {
  test("no custom agent prompt renders the single template", () => {
    expect(SessionSystemTemplate.resolve({ agent: agentWithoutSystem, tools })).toEqual(
      SessionSystemPrompt.make(tools),
    )
  })

  test("a custom agent system passes through untouched", () => {
    expect(SessionSystemTemplate.resolve({ agent: agentWithCustomSystem, tools })).toEqual("custom agent prompt")
  })

  test("an empty-string agent system is treated as absent", () => {
    expect(SessionSystemTemplate.resolve({ agent: agentWithEmptySystem, tools })).toEqual(
      SessionSystemPrompt.make(tools),
    )
  })

  test("the template renders the tool guidance for the tools actually offered", () => {
    const rendered = SessionSystemTemplate.resolve({ agent: agentWithoutSystem, tools: ["shell"] })
    expect(rendered).toContain("Prefer the dedicated tools over shell commands")
    expect(rendered).not.toContain("Use the write tool")
  })
})
