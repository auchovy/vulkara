import { expect, test } from "bun:test"
import { hasMarkdownSyntax } from "./markdown-syntax"

const id = "ses_0123456789abcdefghijklmnop"

test("reads a written session mention as plain mention text, not markdown", () => {
  expect(hasMarkdownSyntax(`[@Auth](@session:${id}) @a.ts`)).toBe(false)
  expect(hasMarkdownSyntax(`see [@Auth](@session:${id}) and @a.ts`)).toBe(false)
})

test("still detects markdown beside a session mention", () => {
  expect(hasMarkdownSyntax(`**bold** [@Auth](@session:${id})`)).toBe(true)
  expect(hasMarkdownSyntax(`- [@Auth](@session:${id})`)).toBe(true)
  expect(hasMarkdownSyntax("[docs](https://example.com)")).toBe(true)
})
