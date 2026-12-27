import { Effect } from "effect"
import type { DatabaseMigration } from "../migration.js"

/**
 * Shortens every memory id to `mem_<8 hex>`, and rewrites the settled rows already in transcripts.
 *
 * The long form was a UUID: 32 hex digits riding every `<mem id="...">` a turn carries, 24 of them pure cost
 * because an id is only ever compared, never ordered. The short form keeps the prefix and eight hex digits of
 * the same UUID, so a reference a user already read still resolves to the same entry.
 *
 * The transcript half cannot be skipped. Those rows name their memories in metadata; leaving one behind on the
 * old id would make the reader treat a live memory as unsettled (and re-deliver it) while the store answers the
 * old id as absent — exactly the "the user deleted it" statement that must never be invented. Their text is
 * rewritten too: the older `[memory <id>]` line was what the pre-policy reader understood, and the current
 * policy reads `<mem id topic seq>`.
 */
const migration: DatabaseMigration.Migration = {
  id: "20261130120000_short_memory_ids",
  up(tx) {
    return Effect.gen(function* () {
      const ids = yield* tx.all<{ id: string }>(`SELECT id FROM memory GROUP BY id ORDER BY min(rowid)`)
      // Idempotent by construction: only ids that are still long are moved, so a second run over an already
      // migrated database does nothing. A whole-table `UPDATE ... WHERE id = ?` would be a no-op for the same
      // reason — it rewrites the rows whose id still matches, and none do.
      const short = new Map(
        ids
          .filter((row) => row.id.length > 12)
          .map((row) => [row.id, `mem_${row.id.replaceAll("-", "").slice(4, 12)}`] as const),
      )
      // Triggers are already normalized surface forms, so they are the memory's topic by the same rule the
      // runtime uses. Read them before the ids move, because they key on the id.
      const triggers = yield* tx.all<{ memory_id: string; text: string }>(
        `SELECT memory_id, text FROM memory_trigger ORDER BY text`,
      )
      const topics = new Map<string, string[]>()
      for (const row of triggers) {
        const id = short.get(row.memory_id) ?? row.memory_id
        const list = topics.get(id)
        if (list === undefined) topics.set(id, [row.text])
        else list.push(row.text)
      }

      // Which tables actually reference a memory id, asked of the database: `memory_delivery` existed in an
      // earlier design and may still be present in an upgraded file, while a fresh one never had it. Updating a
      // table that does not exist fails the whole migration, so the list is discovered, not assumed.
      const referencing = (
        yield* tx.all<{ name: string }>(
          `SELECT name FROM sqlite_master WHERE type = 'table'
            AND name IN ('memory_token', 'memory_trigger', 'memory_source', 'memory_delivery')`,
        )
      ).map((row) => row.name)
      for (const [from, to] of short) {
        // `superseded_by` names a different entry, so it moves on its own pass: rewriting the column to the
        // shortened form of the row being updated would point every revision at itself.
        yield* tx.run(`UPDATE memory SET id = ${quote(to)} WHERE id = ${quote(from)}`)
        yield* tx.run(`UPDATE memory SET superseded_by = ${quote(to)} WHERE superseded_by = ${quote(from)}`)
        for (const table of referencing) {
          yield* tx.run(`UPDATE ${table} SET memory_id = ${quote(to)} WHERE memory_id = ${quote(from)}`)
        }
      }

      const rows = yield* tx.all<{ id: string; session_id: string; data: string }>(
        `SELECT id, session_id, data FROM session_message
          WHERE type = 'synthetic' AND json_extract(data, '$.metadata.memories') IS NOT NULL
          ORDER BY session_id, seq`,
      )
      const seq = new Map<string, number>()
      for (const row of rows) {
        const data = JSON.parse(row.data) as {
          text?: string
          metadata?: { memories?: ReadonlyArray<{ id?: string; hash?: string }> }
        }
        const memories = data.metadata?.memories
        if (!Array.isArray(memories) || data.text === undefined) continue
        // Already in the current shape: its ids were shortened on an earlier run, and re-rendering it would
        // rebuild the body from a line that is no longer there. This is what makes a second run a no-op.
        if (data.text.startsWith("<memory>")) continue
        const next = (seq.get(row.session_id) ?? 0) + 1
        seq.set(row.session_id, next)
        // The metadata has to move with the text. It is what a later turn reads back to decide whether a
        // memory is already settled, so an id left behind on the old form makes a live memory look unsettled
        // while the store answers the old id as absent — a deletion the user never made.
        const lines = memories.flatMap((memory) => {
          if (typeof memory.id !== "string" || typeof memory.hash !== "string") return []
          const before = memory.id
          const id = short.get(before) ?? before
          memory.id = id
          const stored = topics.get(id)
          const attr = stored === undefined ? "" : ` topic="${stored.join(",")}"`
          if (memory.hash === "removed") return [`<mem id="${id}"${attr} seq="${next}" state="removed"/>`]
          // The body is looked up by the id the old line actually used, which is the pre-shortened one.
          return [`<mem id="${id}"${attr} seq="${next}">${bodyOf(data.text!, before)}</mem>`]
        })
        if (lines.length === 0) continue
        data.text = ["<memory>", ...lines, "</memory>"].join("\n")
        yield* tx.run(`UPDATE session_message SET data = ${quote(JSON.stringify(data))} WHERE id = ${quote(row.id)}`)
      }
    })
  },
}

/** The body the old line carried for `id`, with its line breaks folded so one memory stays one line. */
function bodyOf(text: string, id: string) {
  const line = text.split("\n").find((value) => value.startsWith(`[memory ${id}`))
  if (line === undefined) return ""
  const close = line.indexOf("] ")
  return (close === -1 ? "" : line.slice(close + 2)).replaceAll(/\s*\n\s*/g, " ").trim()
}

function quote(value: string) {
  return `'${value.replaceAll("'", "''")}'`
}

export default migration
