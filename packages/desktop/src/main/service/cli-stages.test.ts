import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { Effect, Layer } from "effect"

import { cleanStages } from "./cli-stages"

describe("cleanStages", () => {
  test.each([
    {
      name: "upgrade",
      staged: ["2.0.18", "2.0.19", "2.0.20"],
      current: "2.0.20",
      kept: ["2.0.20"],
    },
    {
      name: "downgrade",
      staged: ["2.0.18", "2.0.19", "2.0.20"],
      current: "2.0.18",
      kept: ["2.0.18"],
    },
    {
      name: "prerelease",
      staged: ["2.0.20", "2.1.0-beta.1", "local"],
      current: "2.1.0-beta.1",
      kept: ["2.1.0-beta.1"],
    },
    {
      name: "adopted server",
      staged: ["2.0.18", "2.0.19", "2.0.20"],
      current: "2.0.20",
      keep: ["2.0.19"],
      kept: ["2.0.19", "2.0.20"],
    },
    // A running server keeps every identity of its version, because a rebuilt copy can still be running.
    {
      name: "rebuilt adopted server",
      staged: ["2.0.19-arm64-aaa", "2.0.19-arm64-bbb", "2.0.20-arm64-ccc", "2.0.190-arm64-ddd"],
      current: "2.0.20-arm64-ccc",
      keep: ["2.0.19-arm64"],
      kept: ["2.0.19-arm64-aaa", "2.0.19-arm64-bbb", "2.0.20-arm64-ccc"],
    },
    // A repaired copy runs from a generation directory while the canonical directory of the same version remains.
    {
      name: "repaired current server",
      staged: ["2.0.20-arm64-canonical", "2.0.20-arm64-repaired", "2.0.19-arm64-old"],
      current: "2.0.20-arm64-repaired",
      keep: ["2.0.20-arm64"],
      kept: ["2.0.20-arm64-canonical", "2.0.20-arm64-repaired"],
    },
  ])("keeps only the current and adopted staged CLIs after $name", async (input) => {
    const root = mkdtempSync(path.join(tmpdir(), "vulkara-cli-stages-"))

    try {
      input.staged.forEach((version) => {
        mkdirSync(path.join(root, version))
        writeFileSync(path.join(root, version, "vulkara-cli"), version)
      })
      writeFileSync(path.join(root, "unrelated"), "")

      await Effect.runPromise(
        cleanStages(path.join(root, input.current, "vulkara-cli"), { keep: input.keep }).pipe(
          Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
        ),
      )

      expect(readdirSync(root).sort()).toEqual([...input.kept, "unrelated"].sort())
      expect(readdirSync(path.join(root, input.current))).toEqual(["vulkara-cli"])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
