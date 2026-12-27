export * as SessionContextText from "./context-text.js"

// PMT ISSUE [261226]: 统计来源、记录归约与尺寸口径统一由 @vulkara/context 的 ContextReport 提供，这里只保留持久化适配。
import { ContextReport } from "@vulkara/context"
/**
 * Splits the context a Step reports into the identities it records and the bodies it stores once.
 *
 * The bodies share `instruction_blob` with the instruction subsystem: both are content-addressed instruction text,
 * so a body already on disk under its hash is written once no matter how many steps sent it.
 */

import { Effect } from "effect"
import type { Database } from "../database/database.js"
import { Instructions } from "../instructions/index.js"
import { InstructionBlobTable } from "./sql.js"

type DatabaseService = Database.Interface["db"]

/** One injected body as the Step reports it, before it is reduced to an identity. */
export type Source = ContextReport.Rendered

/** The identity a Step records: no body, so a message never repeats the prefix it sent. */
export type ContextRecord = ContextReport.Record

// PMT ISSUE [261226]: 来源归约规则移入 ContextReport，哈希仍使用指令子系统的内容寻址口径。
export const reduce = (sources: ReadonlyArray<Source>) => ContextReport.reduce(sources, Instructions.hash)

/** Writes bodies once per content hash. A body already stored under its hash is left as it is. */
export const store = Effect.fnUntraced(function* (db: DatabaseService, bodies: ReadonlyMap<string, string>) {
  if (bodies.size === 0) return
  const rows = [...bodies].map(([hash, text]) => ({ hash: Instructions.Hash.make(hash), value: text }))
  yield* db.insert(InstructionBlobTable).values(rows).onConflictDoNothing().run().pipe(Effect.orDie)
})
