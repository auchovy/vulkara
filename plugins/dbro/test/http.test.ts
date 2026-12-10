import { afterAll, describe, expect, test } from "bun:test"
import { Rejected, type Request } from "../src/driver.js"
import { activemq } from "../src/drivers/activemq.js"
import { elasticsearch } from "../src/drivers/elasticsearch.js"
import { Status, parse } from "../src/drivers/http.js"
import { rabbitmq } from "../src/drivers/rabbitmq.js"

/** Everything the gate lets through lands here, so a rejected statement can be proven never to leave the process. */
const seen: Array<{ method: string; path: string }> = []

const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const url = new URL(request.url)
    seen.push({ method: request.method, path: url.pathname + url.search })
    if (url.pathname === "/missing") return new Response("nope", { status: 404 })
    if (url.pathname === "/moved") return new Response(null, { status: 302, headers: { location: "/final" } })
    return Response.json({ method: request.method, path: url.pathname, body: await request.text() })
  },
})

afterAll(() => server.stop(true))

function query(statement: string, body?: string): Request {
  return {
    connection: { host: "127.0.0.1", port: server.port!, user: "", timeout: 5 },
    statement,
    body,
    maxRows: 10,
  }
}

describe("http statement", () => {
  test("reads a bare path as GET", () => {
    expect(parse("/_search")).toEqual({ method: "GET", path: "/_search" })
  })

  test("takes the body as a separate argument", () => {
    expect(parse("POST /orders/_search", '{"size": 1}')).toEqual({
      method: "POST",
      path: "/orders/_search",
      body: '{"size": 1}',
    })
  })

  test("refuses a body inside the statement line", () => {
    expect(() => parse('POST /orders/_search\n{"size": 1}')).toThrow(Rejected)
  })

  test("refuses a body on a read", () => {
    expect(() => parse("GET /_search", '{"query": {}}')).toThrow(Rejected)
  })

  test("refuses verbs that are not reads", () => {
    for (const verb of ["PUT", "DELETE", "PATCH", "TRACE"])
      expect(() => parse(`${verb} /orders`)).toThrow(Rejected)
  })
})

describe("elasticsearch", () => {
  test("sends a POST search and returns the body", async () => {
    const result = await elasticsearch.run(query("POST /orders/_search", '{"size": 1}'))
    expect(result.statement).toBe("POST /orders/_search")
    expect(JSON.parse(result.text)).toEqual({ method: "POST", path: "/orders/_search", body: '{"size": 1}' })
  })

  test("refuses a write before anything is sent", async () => {
    seen.length = 0
    for (const statement of ["POST /_bulk", "PUT /orders/_doc/1", "DELETE /orders", "POST /orders/_update_by_query"])
      await expect(elasticsearch.run(query(statement))).rejects.toThrow(Rejected)
    expect(seen).toEqual([])
  })

  test("refuses a path that would leave the configured host", async () => {
    seen.length = 0
    for (const statement of [
      String.raw`GET /\evil.example/x`,
      "GET //evil.example/x",
      "GET http://evil.example/x",
      "GET https:/evil.example/x",
    ])
      await expect(elasticsearch.run(query(statement))).rejects.toThrow(Rejected)
    expect(seen).toEqual([])
  })

  test("does not follow a redirect", async () => {
    await expect(elasticsearch.run(query("GET /moved"))).rejects.toMatchObject({ status: 302 })
  })

  test("surfaces a non-2xx response with its status", async () => {
    await expect(elasticsearch.run(query("GET /missing"))).rejects.toMatchObject({ status: 404 })
    await expect(elasticsearch.run(query("GET /missing"))).rejects.toBeInstanceOf(Status)
  })
})

describe("rabbitmq", () => {
  test("mounts a path under /api", async () => {
    await rabbitmq.run(query("GET /queues?page=2"))
    expect(seen.at(-1)).toEqual({ method: "GET", path: "/api/queues?page=2" })
  })

  test("refuses anything but GET", async () => {
    await expect(rabbitmq.run(query("POST /api/queues"))).rejects.toThrow(Rejected)
  })
})

describe("activemq", () => {
  test("reads a Jolokia MBean", async () => {
    await activemq.run(query("GET /api/jolokia/read/org.apache.activemq:type=Broker,brokerName=localhost"))
    expect(seen.at(-1)?.path).toBe("/api/jolokia/read/org.apache.activemq:type=Broker,brokerName=localhost")
  })

  test("refuses exec and the message REST API", async () => {
    for (const statement of [
      "GET /api/jolokia/exec/org.apache.activemq:type=Broker,brokerName=localhost/removeQueue",
      "GET /api/message/queue/orders?type=queue",
    ])
      await expect(activemq.run(query(statement))).rejects.toThrow(Rejected)
  })
})
