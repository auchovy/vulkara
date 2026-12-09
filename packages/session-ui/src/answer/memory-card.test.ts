import { describe, expect, test } from "bun:test"
import type { JsonValue } from "@vulkara/client/promise"
import type { useI18n } from "@vulkara/ui/context/i18n"
import { memoryItems, memoryNoticeLabel } from "./memory-items"
import type { NodePayload } from "./types"

type ToolNode = Extract<NodePayload, { kind: "tool" }>["tool"]

const save = (input: Record<string, JsonValue>): ToolNode => ({
  type: "tool",
  id: "tool_1",
  name: "memory_save",
  state: { status: "completed", input, content: [{ type: "text", text: "" }] },
  time: { created: 1, completed: 2 },
})

const listing = (output: JsonValue): ToolNode => ({
  type: "tool",
  id: "tool_2",
  name: "memory_search",
  state: { status: "completed", input: { query: "分支" }, content: [{ type: "text", text: "" }], metadata: { output } },
  time: { created: 1, completed: 2 },
})

describe("memory card", () => {
  test("a save shows its body, tags, scope and trigger", () => {
    expect(memoryItems(save({ text: "分支用短横线", tags: ["git"], scope: "project", trigger: "pp" }))).toEqual([
      { text: "分支用短横线", tags: ["git"], scope: "project", triggers: ["pp"] },
    ])
  })

  test("a search shows every entry its value returned", () => {
    expect(
      memoryItems(
        listing({
          query: "分支",
          entries: [
            { id: "mem_a", scope: "project", text: "分支用短横线", tags: ["git"], topic: ["pp"] },
            { id: "mem_b", scope: "global", text: "回复简洁", tags: [] },
          ],
        }),
      ),
    ).toEqual([
      { text: "分支用短横线", tags: ["git"], scope: "project", triggers: ["pp"] },
      { text: "回复简洁", tags: [], scope: "global", triggers: [] },
    ])
  })

  test("nothing to show falls back to the raw card", () => {
    expect(memoryItems(listing({}))).toEqual([])
    expect(memoryItems(save({ text: "   " }))).toEqual([])
    expect(memoryItems({ ...listing({}), name: "bash" })).toEqual([])
  })
})

describe("memory notice label", () => {
  const label = (values: unknown) =>
    memoryNoticeLabel({ t: (key: string) => key } as unknown as ReturnType<typeof useI18n>, values)

  test("names the scope it loaded", () => {
    expect(label([{ hash: "a", text: "用 bun", scope: "project" }])).toBe("ui.answer.notice.memoryProject")
    expect(label([{ hash: "b", text: "回复简洁", scope: "global" }])).toBe("ui.answer.notice.memoryGlobal")
    expect(
      label([
        { hash: "a", text: "用 bun", scope: "project" },
        { hash: "b", text: "回复简洁", scope: "global" },
      ]),
    ).toBe("ui.answer.notice.memoryBoth")
  })

  test("a row of tombstones reports a removal", () => {
    expect(label([{ hash: "removed", topic: ["旧"] }])).toBe("ui.answer.notice.memoryRemoved")
    // An older load row also states no body or scope, so only the hash can tell the two apart.
    expect(label([{ topic: ["旧"] }])).toBe("ui.answer.notice.memory")
  })

  test("a mixed row still reads as a load", () => {
    expect(
      label([
        { hash: "a", text: "用 bun", scope: "project" },
        { hash: "removed", topic: ["旧"] },
      ]),
    ).toBe("ui.answer.notice.memoryProject")
  })
})
