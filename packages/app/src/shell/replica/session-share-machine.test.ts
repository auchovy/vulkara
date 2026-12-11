import type { FleetMachine } from "@vulkara/client/promise"
import { expect, test } from "bun:test"
import { closed, transition } from "./session-share-machine"

const machine = (id: string, online = true): FleetMachine => ({
  id,
  name: id,
  version: "1.0.0",
  platform: "win32",
  lastSeen: "2026-12-11T12:00:00.000Z",
  online,
})

const anchor = { x: 320, y: 200 }

const opened = transition(closed, { type: "open", attempt: 1, title: "Fix the drag", anchor })

test("a drag opens the panel and closes it again", () => {
  expect(opened).toEqual({
    type: "open",
    attempt: 1,
    title: "Fix the drag",
    anchor,
    machines: { type: "loading" },
  })
  expect(transition(opened, { type: "close" })).toBe(closed)
  expect(closed).toEqual({ type: "off" })
})

test.each([
  {
    name: "one online peer",
    reachable: true,
    machines: [machine("mac"), machine("self"), machine("asleep", false)],
    expected: { type: "ready", machines: [machine("mac")], target: undefined },
  },
  {
    name: "no peer awake",
    reachable: true,
    machines: [machine("self"), machine("asleep", false)],
    expected: { type: "empty" },
  },
  {
    name: "an unreachable relay",
    reachable: false,
    machines: [machine("mac")],
    expected: { type: "unreachable" },
  },
])("the listing shows $name", ({ reachable, machines, expected }) => {
  const listed = transition(opened, { type: "listed", attempt: 1, reachable, machines, self: "self" })

  expect(listed).toEqual({ ...opened, machines: expected })
})

test("an answer for an older drag leaves the panel alone", () => {
  const stale = transition(opened, {
    type: "listed",
    attempt: 0,
    reachable: true,
    machines: [machine("mac")],
    self: "self",
  })

  expect(stale).toBe(opened)
})

test("a failed status reads as an unreachable relay", () => {
  expect(transition(opened, { type: "failed", attempt: 1 })).toEqual({
    ...opened,
    machines: { type: "unreachable" },
  })
})

test("the hover marks one machine and keeps the same state when it does not move", () => {
  const ready = transition(opened, {
    type: "listed",
    attempt: 1,
    reachable: true,
    machines: [machine("mac"), machine("pc")],
    self: "self",
  })

  const hovered = transition(ready, { type: "hover", target: "pc" })

  expect(hovered).toEqual({
    ...opened,
    machines: { type: "ready", machines: [machine("mac"), machine("pc")], target: "pc" },
  })
  expect(transition(hovered, { type: "hover", target: "pc" })).toBe(hovered)
  expect(transition(hovered, { type: "hover", target: undefined })).toEqual({
    ...opened,
    machines: { type: "ready", machines: [machine("mac"), machine("pc")], target: undefined },
  })
})

test("a hover before the list arrives writes nothing", () => {
  expect(transition(opened, { type: "hover", target: "mac" })).toBe(opened)
  expect(transition(closed, { type: "hover", target: "mac" })).toBe(closed)
})

test("an answer that lands after the drop cannot reopen the panel", () => {
  const dropped = transition(opened, { type: "close" })

  expect(transition(dropped, { type: "listed", attempt: 1, reachable: true, machines: [machine("mac")], self: "self" })).toBe(
    dropped,
  )
})
