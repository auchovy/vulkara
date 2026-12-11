import { expect, test } from "bun:test"
import { rankSessionTitle } from "./session-match"

test.each([
  { title: "VULKARA CONSOLE", query: "open con", rank: 1 },
  { title: "VULKARA CONSOLE", query: "VULKARA CONSOLE", rank: 0 },
  { title: "VULKARA CONSOLE", query: "vulkara console", rank: 0 },
  { title: "VULKARA CONSOLE", query: "console", rank: 2 },
  { title: "VULKARA CONSOLE", query: "VULKARA CONSOLE ", rank: undefined },
  { title: "VULKARA CONSOLE", query: "VULKARA CONSOLE on", rank: undefined },
  { title: "HOME", query: "HOME ", rank: undefined },
  { title: "HOME", query: "home", rank: 0 },
  { title: "Home office", query: "home", rank: 1 },
  { title: "Back home", query: "home", rank: 2 },
  { title: "foobar", query: "foo bar", rank: undefined },
  { title: "foo bar", query: "foo bar", rank: 0 },
  { title: "console", query: "sole", rank: undefined },
  { title: "vulkara console", query: "code", rank: undefined },
  { title: "ocdev/sample-open-dev", query: "sample-open-dev", rank: 3 },
  { title: "ocdev/sample-open-dev", query: "ocdev/sample-open-dev", rank: 0 },
  { title: "ocdev/sample-open-dev", query: "ocdev", rank: 1 },
  { title: "ocdev/sample-open-dev", query: "open-dev", rank: 3 },
  { title: "ocdev/sample-open-dev", query: "plugin", rank: undefined },
  { title: "fix(auth): refresh tokens", query: "refresh", rank: 2 },
  { title: "my_notes.md", query: "notes", rank: 3 },
  { title: "后端接口修复", query: "后端", rank: 1 },
  { title: "修复后端接口", query: "后端", rank: 3 },
  { title: "修复后端接口", query: "端", rank: 3 },
  { title: "后端api", query: "api", rank: 3 },
  { title: "VULKARA CONSOLE", query: "后端", rank: undefined },
])("$query against $title: $rank", (row) => {
  expect(rankSessionTitle(row.title, row.query)).toBe(row.rank)
})
