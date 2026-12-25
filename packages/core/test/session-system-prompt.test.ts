import { expect, test } from "bun:test"
import { SessionSystemPrompt } from "@vulkara/core/session/system-prompt"

test("renders the default system prompt instructions", () => {
  const prompt = SessionSystemPrompt.make(["edit", "read", "shell"])
  expect(prompt).not.toContain("${VULKARA_TOOL_GUIDANCE}")
  expect(prompt).toContain("Use the edit tool for partial changes to existing text files")
  // PMT ISSUE [261225]: every session is told to answer function graph requests with a `plot` block.
  expect(prompt).toContain("When the user asks to draw, plot or visualize a function, curve or equation graph")
  // PMT ISSUE [261225]: every session is told to answer mind map requests with a `markmap` block.
  expect(prompt).toContain("When the user asks for a mind map")
})
