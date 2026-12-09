import { expect, test } from "bun:test"
import { publishSessionCommands, selectedSessionCommands } from "./session-command-registry"

const options = (title: string) => () => [{ id: "session.undo", title }]

test("selects only the published commands of the requested session", () => {
  const a = publishSessionCommands({ key: "a", kind: "session", options: options("A") })
  const b = publishSessionCommands({ key: "b", kind: "session", options: options("B") })

  expect(selectedSessionCommands("session", "a")?.options()[0]?.title).toBe("A")
  expect(selectedSessionCommands("session", "b")?.options()[0]?.title).toBe("B")
  expect(selectedSessionCommands("session", "missing")).toBeUndefined()

  a()
  b()

  expect(selectedSessionCommands("session", "a")).toBeUndefined()
})
