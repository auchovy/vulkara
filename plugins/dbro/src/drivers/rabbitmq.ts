import { Rejected } from "../driver.js"
import { httpDriver } from "./http.js"

export const rabbitmq = httpDriver("rabbitmq", {
  probe: ["GET /api/overview"],
  rule(sent) {
    if (sent.method !== "GET" && sent.method !== "HEAD")
      throw new Rejected("The RabbitMQ management API reads over GET; publishing and purging use other tools.")
    return withApi(sent.path)
  },
})

/** The management plugin mounts everything under /api, so `/queues` and `/api/queues` mean the same endpoint. */
function withApi(path: string) {
  const index = path.search(/[?#]/)
  const base = index < 0 ? path : path.slice(0, index)
  const query = index < 0 ? "" : path.slice(index)
  const normalized = base === "/api" || base.startsWith("/api/") ? base : `/api${base === "/" ? "" : base}`
  return `${normalized}${query}`
}
