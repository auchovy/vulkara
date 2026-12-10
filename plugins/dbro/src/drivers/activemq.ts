import { Rejected } from "../driver.js"
import { httpDriver } from "./http.js"

/**
 * Jolokia separates reading from acting by operation: `read`, `list`, `search` and `version` inspect MBeans, while
 * `exec`, `write` and `create` change the broker. ActiveMQ's own message REST API is left out entirely because a message
 * GET consumes it.
 */
const READ = new Set(["version", "read", "list", "search"])

export const activemq = httpDriver("activemq", {
  // Classic serves Jolokia under /api, Artemis under /console; the doctor tries both.
  probe: ["GET /api/jolokia/version", "GET /console/jolokia/version"],
  rule(sent) {
    if (sent.method !== "GET" && sent.method !== "HEAD")
      throw new Rejected("ActiveMQ reads over Jolokia use GET only; exec and write change broker state.")
    checkJolokia(sent.path)
    return sent.path
  },
})

function checkJolokia(path: string) {
  const match = /^\/(?:api|console)\/jolokia(?:$|[?#]|\/([^/?#]+))/.exec(path)
  if (!match)
    throw new Rejected(
      "ActiveMQ reads go through Jolokia: /api/jolokia/read/<mbean> (Artemis serves the same under /console/jolokia).",
    )
  const operation = match[1]
  if (operation !== undefined && !READ.has(operation.toLowerCase()))
    throw new Rejected(`Jolokia "${operation}" is not a read. Only version / list / search / read are allowed.`)
}
