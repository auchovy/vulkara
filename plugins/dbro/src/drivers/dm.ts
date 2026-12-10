import dmdb from "dmdb"
import { budget, finish, type Driver } from "../driver.js"
import { check } from "../gate.js"
import { joinNotes, requireReadOnly, rowLimitNote, table } from "../sql.js"

export const dm: Driver = {
  dialect: "dm",
  probe: ["select 1"],
  async run(request) {
    const started = Date.now()
    const statement = check(request.statement, "dm")
    const { connection } = request

    let client: dmdb.Connection | undefined
    const outcome = await budget(request, () => void client?.close().catch(() => {}), async () => {
      client = await dmdb.getConnection({
        user: connection.user,
        password: connection.password ?? "",
        connectString: `${connection.host}:${connection.port}`,
        autoCommit: false,
      })
      const session = client

      // Session setup runs first; the read-only transaction then guards the statement itself.
      if (connection.database) await session.execute(schemaStatement(connection.database))
      await requireReadOnly(() => session.execute("SET TRANSACTION READ ONLY"))

      const result = await session.execute<unknown[]>(statement, {}, { maxRows: request.maxRows })
      const rows = result.rows ?? []
      const headers = metadataNames(result.metaData)
      const shaped = rows.length > 0 && !Array.isArray(rows[0]) ? toObjectRows(headers, rows) : { headers, rows }
      const note = rows.length >= request.maxRows ? rowLimitNote(request.maxRows) : undefined

      await session.rollback().catch(() => {})
      return { text: table(shaped.headers, shaped.rows), note: joinNotes(note) }
    })

    return finish(started, statement, outcome.text, outcome.note)
  },
}

function schemaStatement(schema: string) {
  return /^[A-Za-z_][A-Za-z0-9_$#]*$/.test(schema)
    ? `SET SCHEMA ${schema}`
    : `SET SCHEMA "${schema.replaceAll('"', '""')}"`
}

/** 达梦 returns column names through `metaData`, which may be flat or one array per result set. */
function metadataNames(metaData: unknown) {
  if (!Array.isArray(metaData)) return []
  return metaData.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return []
    if (Array.isArray(entry))
      return entry.flatMap((item) => (item && typeof item === "object" && "name" in item ? [String(item.name)] : []))
    return "name" in entry ? [String(entry.name)] : []
  })
}

/** 达梦 returns row objects unless `outFormat` asks for arrays. */
function toObjectRows(headers: readonly string[], rows: readonly unknown[]) {
  const names = headers.length > 0 ? headers : Object.keys((rows[0] ?? {}) as object)
  return {
    headers: names,
    rows: rows.map((row) => names.map((name) => (row as Record<string, unknown>)[name])),
  }
}
