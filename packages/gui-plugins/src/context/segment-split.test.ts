import { describe, expect, test } from "bun:test"
import { SegmentSplit } from "./segment-split.js"

const message = (id: string, type: string, text = "") => ({ id, type, text })

/**
 * L6–L8 are the non-cached region and L3 is the cached prefix, so the split follows what a request has
 * already read. Getting this wrong is not a display detail: it decides whether a running turn looks free.
 */
describe("SegmentSplit", () => {
  test("puts a turn's earlier steps under L3 once it has sent them", () => {
    const messages = [
      message("u1", "user", "do it"),
      message("a1", "assistant"),
      message("a2", "assistant"),
      message("a3", "assistant"),
    ]

    const { settled, latest } = SegmentSplit.split(messages)

    // Three steps of one turn are three cached messages; only the fourth waits to be read.
    expect(settled.map((entry) => entry.id)).toEqual(["u1", "a1", "a2"])
    expect(latest.map((entry) => entry.id)).toEqual(["a3"])
  })

  test("keeps only the newest message in L7", () => {
    const messages = [message("a1", "assistant"), message("a2", "synthetic"), message("a3", "assistant")]

    expect(SegmentSplit.split(messages).latest).toHaveLength(1)
    expect(SegmentSplit.split(messages).latest[0]?.id).toBe("a3")
  })

  test("leaves L3 empty when nothing has been sent yet", () => {
    const { settled, latest } = SegmentSplit.split([message("u1", "user", "first")])

    expect(settled).toEqual([])
    expect(latest).toHaveLength(1)
  })

  test("has nothing in either band for an empty window", () => {
    expect(SegmentSplit.split([])).toEqual({ settled: [], latest: [] })
  })

  test("groups by user message without deciding the segment", () => {
    const groups = SegmentSplit.group([
      message("u1", "user", "first"),
      message("a1", "assistant"),
      message("a2", "assistant"),
      message("u2", "user", "second"),
      message("a3", "assistant"),
    ])

    expect(groups.map((entry) => entry.label)).toEqual(["first", "second"])
    expect(groups[0]?.messages.map((entry) => entry.id)).toEqual(["u1", "a1", "a2"])
    expect(groups[1]?.messages.map((entry) => entry.id)).toEqual(["u2", "a3"])
  })

  test("gives a message before any user message its own group", () => {
    const groups = SegmentSplit.group([message("c1", "compaction", "summary"), message("a1", "assistant")])

    expect(groups).toHaveLength(1)
    expect(groups[0]?.id).toBe("c1")
    expect(groups[0]?.messages.map((entry) => entry.id)).toEqual(["c1", "a1"])
  })

  test("keeps a group whose turn opened after a checkpoint under L3", () => {
    // A compaction window with no user message left in it: every assistant step still splits per message.
    const messages = [
      message("c1", "compaction", "summary"),
      message("a1", "assistant"),
      message("a2", "assistant"),
    ]
    const { settled, latest } = SegmentSplit.split(messages)

    expect(settled.map((entry) => entry.id)).toEqual(["c1", "a1"])
    expect(latest.map((entry) => entry.id)).toEqual(["a2"])
  })
})
