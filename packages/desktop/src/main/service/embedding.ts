import path from "node:path"

/**
 * The installer bundles the memory vector runtime (llama-server and the bge-base-zh-v1.5 GGUF) under
 * `resources/embedding`, committed at `packages/desktop/resources/embedding` and copied per target by
 * `electron-builder.config.ts`: a shared model at the top plus one native directory per build target.
 * Pointing the two documented environment variables at it is all the sidecar needs: core's MemoryService
 * spawns a resident llama-server from them, and the sidecar inherits this process's environment.
 *
 * Targets outside the matrix (win32-arm64, linux-arm64) and a dev host with no runtime directory
 * keep the vector channel absent, so memory degrades to trigger + lexical — a designed fallback,
 * not an error. Call site: the environment step in `lifecycle/environment.ts`, which runs before any
 * sidecar spawn. `script/dev.ts` stages the same bundle into a dev cache and sets the pair itself,
 * because this step only wires a packaged install.
 */
export const EMBEDDING_TARGETS = ["win32-x64", "darwin-arm64", "darwin-x64", "linux-x64"] as const

export type EmbeddingTarget = (typeof EMBEDDING_TARGETS)[number]

/** Which bundle a platform+cpu pair uses; undefined means the install ships no vector runtime by design. */
export function embeddingTarget(platform: string, cpu: string): EmbeddingTarget | undefined {
  return EMBEDDING_TARGETS.find((target) => `${platform}-${cpu}` === target)
}

/** The llama.cpp releases ship `llama-server.exe` on Windows only; every other target uses the bare name. */
export function serverFileName(platform: string) {
  return platform === "win32" ? "llama-server.exe" : "llama-server"
}

const EMBEDDING_DIR = "embedding"

export const MODEL_FILE = "bge-base-zh-v1.5-q8_0.gguf"

/** Committed to the repository, so an install whose preferred download failed still serves. */
export const FALLBACK_MODEL_FILE = "bge-small-zh-v1.5-q8_0.gguf"

export function bundledEmbeddingEnv(input: {
  platform: NodeJS.Platform
  cpu: string
  packaged: boolean
  resourcesPath: string
  exists: (file: string) => boolean
  env: Record<string, string | undefined>
}) {
  if (!input.packaged) return {}

  const target = embeddingTarget(input.platform, input.cpu)

  if (!target) return {}

  const server = path.join(input.resourcesPath, EMBEDDING_DIR, target, serverFileName(input.platform))
  const primary = path.join(input.resourcesPath, EMBEDDING_DIR, MODEL_FILE)
  const fallback = path.join(input.resourcesPath, EMBEDDING_DIR, FALLBACK_MODEL_FILE)
  const hasPrimary = input.exists(primary)
  const hasFallback = input.exists(fallback)

  if (!input.exists(server) || (!hasPrimary && !hasFallback)) return {}

  // A pairing the user or support already set wins, so an installed build can still run against a
  // different runtime or a remote VULKARA_EMBEDDING_URL server.
  if (input.env.VULKARA_LLAMA_SERVER || input.env.VULKARA_EMBED_MODEL || input.env.VULKARA_EMBEDDING_URL) return {}

  // Either model alone is enough: the runtime resolves both paths and drops the one that is missing.
  return {
    VULKARA_LLAMA_SERVER: server,
    ...(hasPrimary ? { VULKARA_EMBED_MODEL: primary } : {}),
    ...(hasFallback ? { VULKARA_EMBED_MODEL_FALLBACK: fallback } : {}),
  }
}
