import path from "node:path"
import { VULKARA_CHANNEL } from "./version"

export function databasePath(data: string) {
  const filename =
    process.env.VULKARA_DB ??
    (["latest", "dev", "beta", "next", "prod"].includes(VULKARA_CHANNEL) ||
    process.env.VULKARA_DISABLE_CHANNEL_DB === "1" ||
    process.env.VULKARA_DISABLE_CHANNEL_DB === "true"
      ? "vulkara.db"
      : `vulkara-${VULKARA_CHANNEL.replace(/[^a-zA-Z0-9._-]/g, "-")}.db`)
  return filename === ":memory:" ? filename : path.resolve(data, filename)
}
