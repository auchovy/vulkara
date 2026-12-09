import { describe, expect, test } from "bun:test"
import { knowledgeImports } from "./import-status"

describe("knowledgeImports", () => {
  test("ends the run it started", () => {
    knowledgeImports.begin("library-ended")
    knowledgeImports.upload("library-ended", { read: 1, total: 2, current: "" })

    expect(knowledgeImports.get("library-ended")?.stage).toBe("upload")

    knowledgeImports.end("library-ended")

    expect(knowledgeImports.get("library-ended")).toBeUndefined()
  })

  test("ignores progress for a run nobody follows", () => {
    knowledgeImports.update({
      libraryID: "library-unfollowed",
      stage: "scan",
      current: "",
      processed: 0,
      total: 0,
      kept: 0,
      duplicates: 0,
      similar: 0,
      skipped: 0,
    })

    expect(knowledgeImports.get("library-unfollowed")).toBeUndefined()
  })
})
