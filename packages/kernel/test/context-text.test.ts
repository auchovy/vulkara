import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Database } from "@vulkara/kernel/database/database"
import { AppNodeBuilder } from "@vulkara/kernel/effect/app-node-builder"
import { LayerNode } from "@vulkara/util/effect/layer-node"
import { Instructions } from "@vulkara/kernel/instructions/index"
import { SessionContextText } from "@vulkara/kernel/session/context-text"
import { InstructionBlobTable } from "@vulkara/kernel/session/sql"
import { testEffect } from "./lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node])))

describe("SessionContextText", () => {
  test("reduces each source to its identity and keeps one body per content hash", () => {
    const { records, bodies } = SessionContextText.reduce([
      { key: "system", chars: 5, text: "hello" },
      { key: "session", chars: 5, text: "hello" },
    ])

    expect(records).toEqual([
      { key: "system", chars: 5, bytes: 5, hash: Instructions.hash("hello") },
      { key: "session", chars: 5, bytes: 5, hash: Instructions.hash("hello") },
    ])
    expect([...bodies]).toEqual([[Instructions.hash("hello"), "hello"]])
  })

  test("sizes bytes rather than characters and reduces each record item", () => {
    const { records, bodies } = SessionContextText.reduce([
      { key: "memory", chars: 3, text: "记忆", items: [{ name: "mem_1", chars: 3, text: "记忆" }] },
    ])

    expect(records).toEqual([
      {
        key: "memory",
        chars: 3,
        bytes: 6,
        hash: Instructions.hash("记忆"),
        items: [{ name: "mem_1", chars: 3, bytes: 6, hash: Instructions.hash("记忆") }],
      },
    ])
    expect(bodies.size).toBe(1)
  })

  it.effect("stores a body once per hash, so a repeated step writes nothing new", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const bodies = new Map([[Instructions.hash("hello"), "hello"]])

      yield* SessionContextText.store(db, bodies)
      yield* SessionContextText.store(db, bodies)

      const rows = yield* db.select().from(InstructionBlobTable).all().pipe(Effect.orDie)
      expect(rows).toEqual([{ hash: Instructions.hash("hello"), value: "hello" }])
    }),
  )
})
