import { createConnection, type Connection } from "mysql2/promise"
import { budget, finish, type Driver } from "../driver.js"
import { check } from "../gate.js"
import { joinNotes, requireReadOnly, rowLimitNote, table } from "../sql.js"

export const mysql: Driver = {
  dialect: "mysql",
  probe: ["select 1"],
  async run(request) {
    const started = Date.now()
    const statement = check(request.statement, "mysql")
    const { connection } = request

    let client: Connection | undefined
    const outcome = await budget(request, () => client?.destroy(), async () => {
      client = await createConnection({
        host: connection.host,
        port: connection.port,
        user: connection.user,
        password: connection.password ?? "",
        database: connection.database,
        connectTimeout: Math.round(connection.timeout * 1000),
        // A second statement inside one string is exactly what the scanner must not have to catch.
        multipleStatements: false,
        dateStrings: true,
      })
      const session = client

      await requireReadOnly(() => session.query("START TRANSACTION READ ONLY"))

      const [raw, fields] = await session.query(statement)
      const headers = (fields ?? []).map((field) => field.name)
      const all = Array.isArray(raw) ? raw : []
      const rows = all
        .slice(0, request.maxRows)
        .map((row) => (Array.isArray(row) ? row : headers.map((name) => (row as Record<string, unknown>)[name])))
      const note = all.length > request.maxRows ? rowLimitNote(request.maxRows) : undefined

      await session.rollback().catch(() => {})
      return { text: table(headers, rows), note: joinNotes(note) }
    })

    return finish(started, statement, outcome.text, outcome.note)
  },
}
