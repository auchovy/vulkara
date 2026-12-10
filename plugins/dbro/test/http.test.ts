import { describe, expect, test } from "bun:test"
import * as HttpClient from "../src/http.js"

describe("http read-only gate", () => {
  test("admits GET and HEAD on any path", () => {
    expect(HttpClient.check("elasticsearch", "GET", "/_search")).toBe("/_search")
    expect(HttpClient.check("elasticsearch", "GET", "/orders/_search?q=*")).toBe("/orders/_search?q=*")
    expect(HttpClient.check("elasticsearch", "HEAD", "/orders")).toBe("/orders")
    expect(HttpClient.check("elasticsearch", "head", "/_cat/indices?format=json")).toBe("/_cat/indices?format=json")
  })

  test("admits POST only on Elasticsearch's read endpoints", () => {
    for (const path of [
      "/_search",
      "/orders/_search",
      "/orders/_count",
      "/_msearch",
      "/_field_caps",
      "/_analyze",
      "/orders/_explain/1",
      "/_sql",
    ])
      expect(HttpClient.check("elasticsearch", "POST", path, "{}")).toBe(path)

    for (const path of [
      "/_bulk",
      "/_refresh",
      "/orders/_update/1",
      "/orders/_update_by_query",
      "/orders/_delete_by_query",
      "/_reindex",
      "/orders/_doc/1",
      "/_scripts/my_script/_execute",
      "/",
    ])
      expect(() => HttpClient.check("elasticsearch", "POST", path, "{}")).toThrow(HttpClient.Rejected)
  })

  test("rejects write methods and bodies on reads", () => {
    expect(() => HttpClient.check("elasticsearch", "PUT", "/orders/_doc/1")).toThrow(HttpClient.Rejected)
    expect(() => HttpClient.check("elasticsearch", "DELETE", "/orders")).toThrow(HttpClient.Rejected)
    expect(() => HttpClient.check("elasticsearch", "GET", "/_search", "{}")).toThrow(HttpClient.Rejected)
    expect(() => HttpClient.check("rabbitmq", "POST", "/api/queues", "{}")).toThrow(HttpClient.Rejected)
    expect(() => HttpClient.check("activemq", "POST", "/api/jolokia/read/a:b")).toThrow(HttpClient.Rejected)
  })

  test("refuses a path that would retarget the request", () => {
    expect(() => HttpClient.check("elasticsearch", "GET", "//evil.example/_search")).toThrow(HttpClient.Rejected)
    expect(() => HttpClient.check("elasticsearch", "GET", "http://evil.example/_search")).toThrow(HttpClient.Rejected)
    expect(() => HttpClient.check("elasticsearch", "GET", "")).toThrow(HttpClient.Rejected)
  })

  test("mounts RabbitMQ paths under /api", () => {
    expect(HttpClient.check("rabbitmq", "GET", "/queues")).toBe("/api/queues")
    expect(HttpClient.check("rabbitmq", "GET", "/api/queues")).toBe("/api/queues")
    expect(HttpClient.check("rabbitmq", "GET", "/api/queues?page=2&page_size=10")).toBe("/api/queues?page=2&page_size=10")
    expect(HttpClient.check("rabbitmq", "GET", "/")).toBe("/api")
    expect(HttpClient.check("rabbitmq", "GET", "/api")).toBe("/api")
  })

  test("allows only Jolokia read operations on ActiveMQ", () => {
    for (const path of [
      "/api/jolokia/version",
      "/api/jolokia/read/org.apache.activemq:type=Broker,brokerName=localhost/QueueSize",
      "/api/jolokia/search/org.apache.activemq:*",
      "/api/jolokia/list/org.apache.activemq",
      "/console/jolokia/read/org.apache.activemq:type=Broker,brokerName=localhost",
      "/api/jolokia",
    ])
      expect(HttpClient.check("activemq", "GET", path)).toBe(path)

    for (const path of [
      "/api/jolokia/exec/org.apache.activemq:type=Broker,brokerName=localhost/removeQueue",
      "/api/jolokia/write/org.apache.activemq:type=Broker,brokerName=localhost/foo",
      "/api/message/queue/orders?type=queue",
      "/api/jolokia/exec",
    ])
      expect(() => HttpClient.check("activemq", "GET", path)).toThrow(HttpClient.Rejected)
  })

  test("rejects an unknown method instead of guessing", () => {
    expect(() => HttpClient.check("rabbitmq", "TRACE", "/api/queues")).toThrow(HttpClient.Rejected)
  })
})
