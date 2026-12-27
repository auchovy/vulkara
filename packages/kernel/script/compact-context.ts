#!/usr/bin/env bun

/**
 * Rewrites stored assistant messages so their `metadata.context` records only the identities of the injected
 * bodies: `{ key, chars, bytes, hash }` instead of `{ key, chars, text }`. The bodies go to `instruction_blob`
 * once per content hash, the same table the Step writes them to.
 *
 * The rewrite is idempotent and cursor-based, so an interrupted run resumes where it stopped. Rows written by
 * the current app already carry no body and are skipped. Run `--vacuum` after the rewrite to return the freed
 * pages to the filesystem.
 *
 * Usage:
 *   bun script/compact-context.ts --db ~/.local/share/vulkara/vulkara-local.db [--batch 500] [--vacuum] [--dry-run]
 */

import { Database } from "bun:sqlite"
import { createHash } from "crypto"
import os from "os"
import path from "path"
import { parseArgs } from "util"

type Entry = {
  chars?: number
  text?: string
  bytes?: number
  hash?: string
  items?: Entry[]
  [field: string]: unknown
}

const encoder = new TextEncoder()

// Matches `Instructions.hash`: sha256 over canonical JSON, which is `JSON.stringify` for a string.
const hashOf = (text: string) => createHash("sha256").update(JSON.stringify(text)).digest("hex")

const args = parseArgs({
  args: process.argv.slice(2),
  options: {
    db: { type: "string" },
    batch: { type: "string", default: "500" },
    vacuum: { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
  },
})

const databasePath = args.values.db ?? path.join(os.homedir(), ".local/share/vulkara/vulkara.db")
const batchSize = Number(args.values.batch)
const dryRun = args.values["dry-run"]

const db = new Database(databasePath, { readonly: dryRun })
db.exec("PRAGMA busy_timeout = 5000")

const pragma = (name: "page_count" | "page_size") =>
  (db.query(`PRAGMA ${name}`).get() as Record<string, number>)[name]!
const size = () => pragma("page_count") * pragma("page_size")

console.log(`database: ${databasePath}`)
console.log(`size: ${(size() / 1024 / 1024).toFixed(0)} MB`)

const blocks = new Map<string, string>()

/** Replaces a body with its identity, keeping every field this version does not know about. */
function compact(entry: Entry): Entry {
  if (typeof entry.text !== "string") return entry
  const { text, ...rest } = entry
  const hash = hashOf(text)
  blocks.set(hash, text)
  return { ...rest, bytes: encoder.encode(text).length, hash }
}

/** Returns the input array itself when no record carried a body, so a second pass over a row changes nothing. */
function compactItems(items: Entry[] | undefined): Entry[] | undefined {
  if (items === undefined) return undefined
  let changed = false
  const rows = items.map((item) => {
    const next = compact(item)
    if (next !== item) changed = true
    return next
  })
  return changed ? rows : items
}

function compactContext(context: unknown): { context: unknown; changed: boolean } {
  if (!Array.isArray(context)) return { context, changed: false }
  let changed = false
  const rows = context.map((source: Entry) => {
    const next = compact(source)
    const items = compactItems(next.items)
    const row = items === next.items ? next : { ...next, items }
    if (row !== source) changed = true
    return row
  })
  return { context: rows, changed }
}

const insertBlock = db.query("INSERT INTO instruction_blob (hash, value) VALUES (?, ?) ON CONFLICT DO NOTHING")
const selectBatch = db.query(
  `SELECT id, json_extract(data, '$.metadata.context') AS context, length(data) AS bytes
   FROM session_message
   WHERE type = 'assistant' AND json_type(data, '$.metadata.context') IS NOT NULL AND id > ?
   ORDER BY id LIMIT ?`,
)
const updateRow = db.query("UPDATE session_message SET data = json_set(data, '$.metadata.context', json(?)) WHERE id = ?")

let cursor = ""
let scanned = 0
let rewritten = 0
let saved = 0
const started = Date.now()

for (;;) {
  const rows = selectBatch.all(cursor, batchSize) as { id: string; context: string; bytes: number }[]
  if (rows.length === 0) break
  cursor = rows[rows.length - 1]!.id
  scanned += rows.length
  blocks.clear()
  const writes: [string, string][] = []

  for (const row of rows) {
    const result = compactContext(JSON.parse(row.context))
    if (!result.changed) continue
    const context = JSON.stringify(result.context)
    writes.push([context, row.id])
    saved += row.bytes - context.length
  }

  if (!dryRun && writes.length > 0) {
    db.transaction(() => {
      for (const [hash, text] of blocks) insertBlock.run(hash, JSON.stringify(text))
      for (const [context, id] of writes) updateRow.run(context, id)
    })()
  }
  rewritten += writes.length
  console.log(
    `scanned ${scanned} · rewritten ${rewritten} · saved ~${(saved / 1024 / 1024).toFixed(0)} MB · ${((Date.now() - started) / 1000).toFixed(0)}s`,
  )
}

console.log(`done: ${rewritten} rows rewritten${dryRun ? " (dry run, nothing written)" : ""}`)

if (args.values.vacuum && !dryRun) {
  console.log("vacuuming…")
  db.exec("VACUUM")
  console.log(`size after vacuum: ${(size() / 1024 / 1024).toFixed(0)} MB`)
}

db.close()
