import { Client } from "pg"
import { budget, finish, type Driver } from "../driver.js"
import { check } from "../gate.js"
import { joinNotes, requireReadOnly, rowLimitNote, table } from "../sql.js"

export const pg: Driver = {
  dialect: "pg",
  probe: ["select 1"],
  async run(request) {
    const started = Date.now()
    const statement = check(request.statement, "pg")
    const { connection } = request

    const client = new Client({
      host: connection.host,
      port: connection.port,
      user: connection.user,
      password: connection.password ?? "",
      database: connection.database,
      connectionTimeoutMillis: Math.round(connection.timeout * 1000),
    })

    const outcome = await budget(request, () => void client.end().catch(() => {}), async () => {
      await client.connect()
      await client.query("BEGIN")
      await requireReadOnly(() => client.query("SET TRANSACTION READ ONLY"))
      await client.query(`SET LOCAL statement_timeout = ${Math.round(connection.timeout * 1000)}`)

      const result = await client.query(statement)
      const headers = result.fields.map((field) => field.name)
      const rows = result.rows.slice(0, request.maxRows).map((row) => headers.map((name) => row[name]))
      const note = result.rows.length > request.maxRows ? rowLimitNote(request.maxRows) : undefined

      await client.query("ROLLBACK").catch(() => {})
      return { text: table(headers, rows), note: joinNotes(note) }
    })

    return finish(started, statement, outcome.text, outcome.note)
  },
}
