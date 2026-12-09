import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { markSessionLinks, sessionReferenceText, setupSessionLinks } from "./markdown-session-links"

const first = "ses_0123456789abcdefghijklmnop"

const second = "ses_abcdefghijklmnopqrstuvwxyz"

const title = (id: string) => ({ [first]: "Auth middleware", [second]: "Release notes" })[id]

beforeAll(() => GlobalRegistrator.register())

afterAll(() => GlobalRegistrator.unregister())

test("keeps the label and tooltip of a link written as [label](@session:…)", () => {
  const root = document.createElement("div")
  root.innerHTML = `<p>from: <a href="@session:${first}" title="@Auth middleware (${first}) · build">@Auth middleware · build</a></p>`
  markSessionLinks(root, title)

  const button = root.querySelector<HTMLButtonElement>("button[data-session-id]")
  expect(button?.dataset.sessionId).toBe(first)
  expect(button?.textContent).toBe("@Auth middleware · build")
  expect(button?.title).toBe(`@Auth middleware (${first}) · build`)
  expect(button?.getAttribute("type")).toBe("button")
  expect(root.querySelector("a")).toBeNull()
})

test("keeps the label written into a session link when the session is no longer cached", () => {
  const root = document.createElement("div")
  root.append(sessionReferenceText(`from [@Auth](@session:${first})`, () => undefined))

  expect(root.querySelector("button")?.textContent).toBe("@Auth")
  expect(root.querySelector("code")).toBeNull()
})

test("links complete IDs in prose and inline code without changing fenced code or existing links", () => {
  const root = document.createElement("div")
  root.innerHTML = `<p>Open ${first}, then <code>${second}</code>. See <a href="/docs">${first}</a>.</p><pre><code>${first}</code></pre>`
  markSessionLinks(root, title)

  const links = root.querySelectorAll<HTMLButtonElement>("button[data-session-id]")
  expect([...links].map((button) => button.dataset.sessionId)).toEqual([first, second])
  expect(links[0]?.textContent).toBe("Auth middleware")
  expect(links[1]?.textContent).toBe("Release notes")
  expect(root.querySelector("pre button")).toBeNull()
  expect(root.querySelector("a button")).toBeNull()
  expect(root.textContent).toBe(`Open Auth middleware, then Release notes. See ${first}.${first}`)
})

test("ignores incomplete IDs, identifiers, code snippets and IDs in URLs", () => {
  const root = document.createElement("div")
  root.innerHTML = `<p>ses_123 and x${first} and ${first}more and <code>${first}extra</code> and <a href="https://example.com/${first}">${first}</a></p>`
  markSessionLinks(root, title)
  expect(root.querySelector("button")).toBeNull()
})

test("does not link an unparsed fenced block while the markdown worker is pending", () => {
  const root = document.createElement("div")
  root.innerHTML = `\`\`\`text<br>${first}<br>\`\`\``
  markSessionLinks(root, title)
  expect(root.querySelector("button")).toBeNull()
})

test("delegates keyboard-activated clicks to the latest rendered ID", () => {
  const root = document.createElement("div")
  const opened: string[] = []
  const dispose = setupSessionLinks(root, () => (id) => opened.push(id))
  root.innerHTML = `<p>${first}</p>`
  markSessionLinks(root, title)
  root.querySelector("button")?.click()
  root.innerHTML = `<p><code>${second}</code></p>`
  markSessionLinks(root, title)
  root.querySelector("button")?.click()
  expect(opened).toEqual([first, second])
  expect(root.querySelector("button")?.getAttribute("type")).toBe("button")
  dispose()
  root.querySelector("button")?.click()
  expect(opened).toEqual([first, second])
})

test("unknown IDs stay mono; tokens and bare IDs follow current titles and deletion", () => {
  const root = document.createElement("div")
  root.innerHTML = `<p>@session:${first} and ${second} and ses_short</p>`
  markSessionLinks(root, (id) => (id === first ? "Original" : undefined))
  expect(root.querySelector("button")?.textContent).toBe("Original")
  expect(root.querySelector("code")?.textContent).toBe(second)
  expect(root.querySelectorAll("button").length).toBe(1)
  markSessionLinks(root, () => "Renamed <session>")
  expect([...root.querySelectorAll("button")].map((link) => link.textContent)).toEqual([
    "Renamed <session>",
    "Renamed <session>",
  ])
  expect(root.querySelector("session")).toBeNull()
  markSessionLinks(root, () => undefined)
  expect(root.querySelector("button")).toBeNull()
  expect([...root.querySelectorAll("code")].map((code) => code.textContent)).toEqual([`@session:${first}`, second])
})
