// PMT ISSUE [261227]: 为迁入上下文模块的记忆结算、行折叠与注入渲染规则补充回归测试。
import { describe, expect, test } from "bun:test"
import { Assemble, MemoryContext } from "@vulkara/context"

const record = (name: string, text: string, topic?: ReadonlyArray<string>) => ({ name, text, topic })

describe("memory settlement", () => {
  test("states new and changed memories and tombstones only known removals", () => {
    const known = new Map([["mem_known", { hash: MemoryContext.hash("old") }]])
    const settled = MemoryContext.settle({
      known,
      delivered: [record("mem_new", "fresh", ["trigger"]), record("mem_known", "changed")],
      absent: ["mem_known", "mem_never_seen"],
      seq: 4,
    })
    expect(settled.append).toBe(
      [
        "<memory>",
        '<mem id="mem_new" topic="trigger" seq="4">fresh</mem>',
        '<mem id="mem_known" seq="4">changed</mem>',
        '<mem id="mem_known" seq="4" state="removed"/>',
        "</memory>",
      ].join("\n"),
    )
    expect(settled.removed.map((entry) => entry.name)).toEqual(["mem_known"])
  })

  test("returns no append when everything is already settled", () => {
    const known = new Map([["mem_a", { hash: MemoryContext.hash("same") }]])
    expect(MemoryContext.settle({ known, delivered: [record("mem_a", "same")], absent: [], seq: 1 })).toEqual({
      items: [],
      removed: [],
    })
  })

  test("foldRows counts all rows but reads only from epochStart and retires tombstones", () => {
    const rows = [
      { seq: 1, data: { metadata: { memories: [{ id: "mem_a", hash: "h1", topic: ["a"] }] } } },
      { seq: 2, data: { metadata: { memories: [{ id: "mem_b", hash: "h2" }, { id: "mem_a", hash: "removed" }] } } },
      { seq: 3, data: { metadata: { memories: [{ id: "mem_c", hash: "h3" }] } } },
    ]
    const state = MemoryContext.foldRows({ rows, epochStart: 2 })
    expect(state.nextSeq).toBe(4)
    // PMT ISSUE [261227]: epochStart 之后的 mem_b 与 mem_c 都保留，epoch 之前的 mem_a 已被墓碑移除。
    expect([...state.known.keys()].toSorted()).toEqual(["mem_b", "mem_c"])
    expect(state.known.get("mem_c")).toEqual({ hash: "h3", topic: undefined })
  })

  test("foldMemory keeps the highest seq per id and drops removed entries", () => {
    const folded = MemoryContext.foldMemory(
      [
        '<mem id="a" seq="1">old</mem>',
        '<mem id="a" seq="2">new</mem>',
        '<mem id="b" seq="3" state="removed"/>',
      ].join("\n"),
    )
    expect(folded).toBe(['<memory>', '<mem id="a" seq="2">new</mem>', "</memory>"].join("\n"))
  })

  test("replaceContent folds blocked plugin blocks out of user messages", () => {
    const content = [
      { type: "text", text: "typed" },
      { type: "text", text: "blocked" },
    ]
    expect(MemoryContext.replaceContent(content, new Set(["blocked"]), "replacement")).toEqual([
      { type: "text", text: "typed" },
      { type: "text", text: "replacement" },
    ])
    expect(MemoryContext.replaceContent(content, new Set(["blocked"]), "")).toEqual([
      { type: "text", text: "typed" },
    ])
    expect(MemoryContext.replaceContent(content, new Set(["missing"]), "")).toBeUndefined()
  })

  test("epoch history strips reminders and folds memory blocks", () => {
    const text = [
      "before",
      '<system-reminder key="core/date">\ntoday\n</system-reminder>',
      // PMT ISSUE [261227]: 真实渲染的 memory 块每行一个 mem 条目，按行折叠才能识别新旧 seq。
      [
        "<memory>",
        '<mem id="a" seq="1">old</mem>',
        '<mem id="a" seq="2">new</mem>',
        "</memory>",
      ].join("\n"),
    ].join("\n")
    expect(Assemble.foldEpochText(text)).toContain("before")
    expect(Assemble.foldEpochText(text)).not.toContain("system-reminder")
    expect(Assemble.foldEpochText(text)).not.toContain("old")
    expect(Assemble.foldEpochText(text)).toContain("new")
  })
})

describe("memory injection", () => {
  test("entryLine truncates long entries and appends tags", () => {
    const long = MemoryContext.entryLine({ text: "x".repeat(MemoryContext.MAX_ENTRY_CHARS + 10), tags: ["t"] })
    expect(long.length).toBe(`- ${"x".repeat(MemoryContext.MAX_ENTRY_CHARS - 1)}… (tags: t)`.length)
    expect(long.endsWith("… (tags: t)")).toBe(true)
    expect(MemoryContext.entryLine({ text: "short", tags: [] })).toBe("- short")
  })

  test("renderBlock greedily packs within its char budget and reports omitted entries", () => {
    const first = { text: "a", tags: [] }
    const second = { text: "b", tags: [] }
    // PMT ISSUE [261227]: 预算口径为 header + 换行 + 每条 line 的长度与换行，修正多算的 1 个字符。
    const budget = MemoryContext.SECTION_HEADER_CHARS + 1 + 4 + 4
    const result = MemoryContext.renderBlock([first, second], budget)
    expect(result.injected).toEqual([first, second])
    expect(result.omitted).toEqual([])
    expect(result.block.startsWith("## Relevant memory")).toBe(true)

    const tight = MemoryContext.renderBlock([first, second], budget - 1)
    expect(tight.injected).toEqual([first])
    expect(tight.omitted).toEqual([second])
    expect(MemoryContext.renderBlock([], budget)).toEqual({ block: "", injected: [], omitted: [] })
  })
})
