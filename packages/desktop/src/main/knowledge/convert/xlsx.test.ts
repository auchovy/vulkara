import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import ExcelJS from "exceljs"
import { xlsxToMarkdown } from "./xlsx"

describe("xlsxToMarkdown", () => {
  test("keeps a sheet whose hyperlink label is rich text", async () => {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet("账号")
    sheet.getCell("A1").value = "环境"
    // ExcelJS reads such a label back as a rich text object rather than a string, and the exported
    // sheets really carry them; a sheet must not collapse to nothing because of one cell.
    sheet.getCell("A2").value = {
      text: { richText: [{ text: "10.199.10.46" }, { text: ":5236" }] },
      hyperlink: "http://10.199.10.46:5236",
    } as ExcelJS.CellValue
    const bytes = new Uint8Array(await workbook.xlsx.writeBuffer())

    const text = await Effect.runPromise(xlsxToMarkdown(bytes))

    expect(text).toContain("10.199.10.46:5236")
  })
})
