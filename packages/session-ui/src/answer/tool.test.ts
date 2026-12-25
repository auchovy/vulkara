import { describe, expect, test } from "bun:test"
import type { SessionMessageAssistant } from "@vulkara/client/promise"
import {
  toolCommandDescription,
  toolCommandPending,
  toolDetail,
  toolError,
  toolExitCode,
  toolOutput,
  toolSummary,
} from "./tool"

type Tool = Extract<SessionMessageAssistant["content"][number], { type: "tool" }>

const tool = (name: string, input: Record<string, string>): Tool => ({
  type: "tool",
  id: `tool_${name}`,
  name,
  state: {
    status: "completed",
    input,
    content: [{ type: "text", text: "ok" }],
    metadata: {},
  },
  time: { created: 1, completed: 2 },
})

describe("answer tool rows", () => {
  test("names a call by its own input field", () => {
    expect(toolSummary(tool("shell", { command: "bun test" }))).toBe("shell bun test")
    expect(toolSummary(tool("edit", { filePath: "src/a.ts", oldString: "a" }))).toBe("edit src/a.ts")
    expect(toolSummary(tool("grep", { pattern: "TODO" }))).toBe("grep TODO")
  })

  test("reads the completed output and error", () => {
    expect(toolOutput(tool("read", { filePath: "src/a.ts" }))).toBe("ok")
    expect(toolError(tool("read", { filePath: "src/a.ts" }))).toBeUndefined()
  })

  test("expands to input and output", () => {
    const detail = toolDetail(tool("shell", { command: "bun test" }))

    expect(detail).toContain('"command": "bun test"')
    expect(detail).toContain("ok")
  })

  // PMT ISSUE [261225]: a command's generated description is read from its metadata for the row title.
  test("reads a command's generated description", () => {
    const described: Tool = {
      ...tool("shell", { command: "bun test" }),
      state: {
        status: "completed",
        input: { command: "bun test" },
        content: [{ type: "text", text: "ok" }],
        metadata: { description: "运行测试" },
      },
    }

    expect(toolCommandDescription(described)).toBe("运行测试")
    expect(toolCommandDescription(tool("shell", { command: "bun test" }))).toBeUndefined()
    expect(toolCommandDescription(tool("read", { filePath: "src/a.ts" }))).toBeUndefined()
  })

  // PMT ISSUE [261225]: a finished command reports its exit status beside the row title.
  test("reads a command's exit status", () => {
    const failed: Tool = {
      ...tool("shell", { command: "bun test" }),
      state: {
        status: "completed",
        input: { command: "bun test" },
        content: [{ type: "text", text: "boom" }],
        metadata: { exit: 1 },
      },
    }

    expect(toolExitCode(failed)).toBe(1)
    expect(toolExitCode(tool("shell", { command: "bun test" }))).toBeUndefined()
    expect(toolExitCode(tool("read", { filePath: "src/a.ts" }))).toBeUndefined()
    expect(
      toolExitCode({
        ...tool("shell", { command: "bun test" }),
        state: { status: "running", input: { command: "bun test" }, metadata: {} },
      }),
    ).toBeUndefined()
  })

  // PMT ISSUE [261225]: a running shell step waits for its label instead of showing a bare "Run command" row.
  test("holds a shell step until its label settles", () => {
    const running = (name: string, metadata: Record<string, string>): Tool => ({
      ...tool(name, { command: "bun test" }),
      state: { status: "running", input: { command: "bun test" }, metadata },
    })
    const streaming: Tool = {
      ...tool("shell", { command: "bun test" }),
      state: { status: "streaming", input: '{"command":"bun test"}' },
    }

    expect(toolCommandPending(streaming)).toBe(true)
    expect(toolCommandPending(running("shell", {}))).toBe(true)
    expect(toolCommandPending(running("shell", { description: "运行测试" }))).toBe(false)
    expect(toolCommandPending(running("shell", { description: "" }))).toBe(false)
    expect(toolCommandPending(running("read", {}))).toBe(false)
  })
})
