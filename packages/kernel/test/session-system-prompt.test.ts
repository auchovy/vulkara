import { expect, test } from "bun:test"
import { SessionSystemPrompt } from "@vulkara/kernel/session/system-prompt"

test("renders the default system prompt instructions", () => {
  const prompt = SessionSystemPrompt.make(["edit", "read", "shell"])
  expect(prompt).not.toContain("${VULKARA_TOOL_GUIDANCE}")
  expect(prompt).toContain("Use the edit tool for partial changes to existing text files")
  // PMT ISSUE [261225]: graph guidance is injected through the `# Graph` placeholder as short descriptions; the full
  // syntax now lives in built-in skills.
  expect(prompt).not.toContain("${VULKARA_GRAPH_GUIDANCE}")
  expect(prompt).toContain("# Graph")
  expect(prompt).toContain("Use `plot2d` code blocks to draw 2D math graphs")
  expect(prompt).toContain("Use `plot3d` code blocks to draw 3D math graphs")
  expect(prompt).toContain("Use `markmap` code blocks to draw mind maps")
})
