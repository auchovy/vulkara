import oracledb from "oracledb"
import { budget, finish, type Driver } from "../driver.js"
import { check } from "../gate.js"
import { joinNotes, requireReadOnly, rowLimitNote, table } from "../sql.js"

export const oracle: Driver = {
  dialect: "oracle",
  probe: ["select 1"],
  async run(request) {
    const started = Date.now()
    const statement = check(request.statement, "oracle")
    const { connection } = request

    let client: oracledb.Connection | undefined
    const outcome = await budget(request, () => void client?.break().catch(() => {}), async () => {
      // Thin mode: no Instant Client, so `database` is the service name in `host:port/service`.
      client = await oracledb.getConnection({
        user: connection.user,
        password: connection.password ?? "",
        connectString: `${connection.host}:${connection.port}/${connection.database ?? ""}`,
      })
      const session = client
      session.callTimeout = Math.max(1, connection.timeout) * 1000

      await requireReadOnly(() => session.execute("SET TRANSACTION READ ONLY"))

      const result = await session.execute<unknown[]>(statement, {}, {
        maxRows: request.maxRows + 1,
        outFormat: oracledb.OUT_FORMAT_ARRAY,
      })
      const rows = (result.rows ?? []).slice(0, request.maxRows)
      const headers = (result.metaData ?? []).map((column) => column.name)
      const note = (result.rows?.length ?? 0) > request.maxRows ? rowLimitNote(request.maxRows) : undefined

      await session.rollback().catch(() => {})
      return { text: table(headers, rows), note: joinNotes(note) }
    })

    return finish(started, statement, outcome.text, outcome.note)
  },
}
