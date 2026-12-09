export * as SessionContextText from "./context-text.js"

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
export interface Source {
  readonly key: string
  readonly chars: number
  readonly text: string
  readonly items?: ReadonlyArray<{ readonly name: string; readonly chars: number; readonly text: string }>
}

/** The identity a Step records: no body, so a message never repeats the prefix it sent. */
export interface ContextRecord {
  readonly key: string
  readonly chars: number
  readonly bytes: number
  readonly hash: string
  readonly items?: ReadonlyArray<{ readonly name: string; readonly chars: number; readonly bytes: number; readonly hash: string }>
}

const encoder = new TextEncoder()

const bytesOf = (text: string) => encoder.encode(text).length

/** Reduces each source to its identity and collects the bodies, keyed by content hash. */
export function reduce(sources: ReadonlyArray<Source>): {
  readonly records: ReadonlyArray<ContextRecord>
  readonly bodies: ReadonlyMap<string, string>
} {
  const bodies = new Map<string, string>()
  const remember = (text: string) => {
    const hash = Instructions.hash(text)
    bodies.set(hash, text)
    return hash
  }
  const records = sources.map((source) => ({
    key: source.key,
    chars: source.chars,
    bytes: bytesOf(source.text),
    hash: remember(source.text),
    ...(source.items === undefined
      ? {}
      : {
          items: source.items.map((item) => ({
            name: item.name,
            chars: item.chars,
            bytes: bytesOf(item.text),
            hash: remember(item.text),
          })),
        }),
  }))
  return { records, bodies }
}

/** Writes bodies once per content hash. A body already stored under its hash is left as it is. */
export const store = Effect.fnUntraced(function* (db: DatabaseService, bodies: ReadonlyMap<string, string>) {
  if (bodies.size === 0) return
  const rows = [...bodies].map(([hash, text]) => ({ hash: Instructions.Hash.make(hash), value: text }))
  yield* db.insert(InstructionBlobTable).values(rows).onConflictDoNothing().run().pipe(Effect.orDie)
})
