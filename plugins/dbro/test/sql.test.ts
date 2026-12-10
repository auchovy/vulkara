import { describe, expect, test } from "bun:test"
import { requireReadOnly, rowLimitNote, table } from "../src/sql.js"

describe("table", () => {
  test("renders a fixed-width table with a row count", () => {
    expect(
      table(
        ["id", "name"],
        [
          [1, "a"],
          [2, "b"],
        ],
      ),
    ).toBe(
      ["+----+------+", "| id | name |", "+----+------+", "| 1  | a    |", "| 2  | b    |", "+----+------+", "(2 rows)"].join(
        "\n",
      ),
    )
  })

  test("reports a statement that returned no columns", () => {
    expect(table([], [])).toBe("OK")
  })

  test("keeps nulls and buffers readable", () => {
    expect(table(["a"], [[null], [Buffer.from("hi")]])).toContain("[Buffer 2 bytes]")
  })
})

describe("read-only transaction", () => {
  test("turns a refusal into a failure instead of a warning", async () => {
    await expect(requireReadOnly(() => Promise.reject(new Error("not supported")))).rejects.toThrow(
      /refused a read-only transaction/,
    )
  })

  test("passes a supported engine through", async () => {
    await expect(requireReadOnly(async () => "ok")).resolves.toBeUndefined()
  })
})

describe("row limit", () => {
  test("names the limit so the model knows to narrow the query", () => {
    expect(rowLimitNote(200)).toContain("200 rows")
  })
})
