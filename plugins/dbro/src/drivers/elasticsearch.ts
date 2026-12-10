import { Rejected } from "../driver.js"
import { httpDriver } from "./http.js"

/**
 * Elasticsearch documents these as read endpoints and uses POST for them, so a body-bearing search stays possible while
 * `_bulk`, `_update_by_query`, `_delete_by_query`, `_reindex`, `_refresh` and the rest stay out. Every other read answers
 * GET, which is why GET needs no path whitelist.
 */
const READ_POST = [
  "_search",
  "_msearch",
  "_count",
  "_field_caps",
  "_analyze",
  "_explain",
  "_validate",
  "_rank_eval",
  "_search_shards",
  "_sql",
  "_async_search",
  "_eql",
  "_mget",
  "_resolve",
] as const

export const elasticsearch = httpDriver("elasticsearch", {
  probe: ["GET /_cluster/health"],
  rule(sent) {
    if (sent.method !== "POST") return sent.path
    const operation = new URL(sent.path, "http://host").pathname
      .split("/")
      .filter(Boolean)
      .find((segment) => segment.startsWith("_"))
      ?.toLowerCase()
    if (!operation || !(READ_POST as readonly string[]).includes(operation))
      throw new Rejected(
        `POST "${sent.path}" is not a read endpoint. Use GET to read, or POST one of ${READ_POST.join(" / ")}.`,
      )
    return sent.path
  },
})
