import { expect, test } from "bun:test"
import { shouldHandlePasteAsAttachment } from "./interaction"

test("handles clipboard files, and native images only when the clipboard has no text", () => {
  expect(shouldHandlePasteAsAttachment(clipboard(), false)).toBe(false)
  expect(shouldHandlePasteAsAttachment(clipboard(), true)).toBe(true)
  expect(shouldHandlePasteAsAttachment(clipboard(["text/plain"]), true)).toBe(false)
  expect(shouldHandlePasteAsAttachment(clipboard([], [{ kind: "file" }]), false)).toBe(true)
})

test("handles oversized pasted text as an attachment", () => {
  expect(shouldHandlePasteAsAttachment(clipboard(["text/plain"], [], "short"), true)).toBe(false)
  expect(shouldHandlePasteAsAttachment(clipboard(["text/plain"], [], "x".repeat(8000)), false)).toBe(true)
  expect(shouldHandlePasteAsAttachment(clipboard(["text/plain"], [], "line\n".repeat(121)), false)).toBe(true)
})

function clipboard(types: string[] = [], items: Array<{ kind: string }> = [], text = "") {
  return { types, items, getData: (type: string) => (type === "text/plain" ? text : "") }
}
