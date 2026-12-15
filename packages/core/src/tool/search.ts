export * as ToolSearch from "./search.js"

import { ToolFailure } from "@vulkara/ai/effect"
import { Effect } from "effect"
import { Environment } from "../environment/index.js"
import { FileSystem } from "../filesystem.js"

export const pathType = (files: Environment.Files, absolute: string, display: string) =>
  Environment.typeFollowing(files, absolute).pipe(
    Effect.catchTag("Environment.NotFound", () =>
      Effect.fail(new ToolFailure({ message: `搜索路径不存在：${display}` })),
    ),
  )

// Fetches one result past the limit so truncation can be reported without a second search.
export const bounded = <A, E, R>(limit: number, search: (limit: number) => Effect.Effect<readonly A[], E, R>) =>
  search(limit + 1).pipe(
    Effect.timeoutOrElse({
      duration: FileSystem.DEFAULT_SEARCH_TIMEOUT_MS,
      orElse: () =>
        Effect.fail(
          new ToolFailure({
            message: `搜索在 ${FileSystem.DEFAULT_SEARCH_TIMEOUT_MS / 1_000} 秒后超时。请考虑使用更具体的路径或模式。`,
          }),
        ),
    }),
    Effect.map((items) => ({ items: items.slice(0, limit), truncated: items.length > limit })),
  )
