export * as BGE from "./index.js"

import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { DIMENSIONS, MODEL, QUERY_PREFIX, RECIPE, RECIPES, recipeFor, type Recipe } from "./recipe.js"

/**
 * The one bge/llama.cpp client: protocol constants, the `/v1/embeddings` client over
 * llama-server's embedding mode (`--embedding --pooling cls`), and the resolution order
 * every consumer shares (an `VULKARA_EMBEDDING_URL` server, then the app-managed
 * `VULKARA_LLAMA_SERVER` + `VULKARA_EMBED_MODEL` pair, then absent — a designed fallback,
 * not an error). Memory stamps these constants into stored vectors; knowledge embeds its
 * chunks with the same recipe, so scores stay comparable across consumers.
 *
 * Two callers exist:
 * - the owner of the runtime calls `createEmbedder()`, which spawns the managed server when
 *   the environment asks for it;
 * - every other consumer calls `connectEmbedder()`, which only connects to a running server
 *   and never spawns a second one.
 *
 * `Embedder` mirrors the port in `@vulkara/memory`; structural typing keeps the two
 * compatible without this low-level package depending on the memory subsystem.
 */

export { DIMENSIONS, FALLBACK, MODEL, PRIMARY, QUERY_PREFIX, RECIPE, RECIPES, recipeFor } from "./recipe.js"
export type { Recipe } from "./recipe.js"

/** The memory subsystem's embedding port. See `packages/memory/src/types.ts`. */
export interface Embedder {
  readonly dimensions: number
  /** Identifies the model + prefix recipe. Changing it invalidates every stored vector, which
   *  is why it is stamped on the row rather than trusted from the adapter. */
  readonly version: string
  readonly embed: (text: string) => Promise<readonly number[]>
  /** The write path embeds in batches; a missing batch stays unscored rather than failing the save. */
  readonly embedAll: (texts: readonly string[]) => Promise<readonly (readonly number[])[]>
}

const BATCH = 16

const TIMEOUT_MS = 30_000

const PROBE_TIMEOUT_MS = 1_200

export interface ServerOptions {
  readonly baseUrl: string
  readonly dimensions?: number
  readonly timeoutMs?: number
  /** Sent as `model` in the request body; llama-server only logs it. */
  readonly model?: string
}

export interface FetchInit {
  readonly method: string
  readonly headers: Record<string, string>
  readonly body: string
}

export type FetchLike = (
  url: string,
  init: FetchInit,
) => Promise<{ status: number; text: () => Promise<string>; json: () => Promise<unknown> }>

export interface ManagedOptions {
  readonly binary: string
  readonly model: string
  readonly port: number
  readonly dimensions?: number
  readonly readyTimeoutMs?: number
}

/** One model file the runtime may serve, paired with the recipe its dimensions and version follow. */
export interface ModelCandidate {
  readonly path: string
  readonly recipe: Recipe
}

/** The managed runtime: a binary plus the models to try, primary first. */
export interface ManagedTarget {
  readonly binary: string
  readonly models: readonly ModelCandidate[]
  readonly port: number
  readonly readyTimeoutMs?: number
}

export type EmbeddingTarget = { baseUrl: string } | ManagedTarget

/** One array per input, in order; a mismatch means the server batched differently than we asked,
 *  which would silently misalign stored vectors against their rows. */
function parseVectors(rows: unknown, expected: number, dimensions: number): readonly number[][] {
  if (!Array.isArray(rows) || rows.length !== expected)
    throw new Error(`embedding server returned ${Array.isArray(rows) ? rows.length : "??"} vectors for ${expected} texts`)
  return rows.map((row, index) => {
    const vector = (row as { embedding?: unknown }).embedding

    if (!Array.isArray(vector) || vector.length !== dimensions || vector.some((value) => typeof value !== "number"))
      throw new Error(`embedding server vector ${index} is not ${dimensions} numbers`)
    return vector as number[]
  })
}

/** The client over a running llama-server. Batches internally; keeps a warm server fast. */
export function createServerEmbedder(options: ServerOptions, fetchImpl?: FetchLike): Embedder {
  const dimensions = options.dimensions ?? DIMENSIONS
  // The version must follow the width actually served, or a fallback model would stamp its vectors
  // with the primary recipe and every later read would score across two different models.
  const version = RECIPES.find((candidate) => candidate.dimensions === dimensions)?.version ?? RECIPE
  const timeout = options.timeoutMs ?? TIMEOUT_MS
  const fetch: FetchLike =
    fetchImpl ??
    ((url, init) => globalThis.fetch(url, { ...init, signal: AbortSignal.timeout(timeout) }))
  const embedBatch = async (texts: readonly string[]): Promise<readonly number[][]> => {
    const out: number[][] = []
    for (let start = 0; start < texts.length; start += BATCH) {
      const response = await fetch(`${options.baseUrl}/v1/embeddings`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input: texts.slice(start, start + BATCH), model: options.model ?? MODEL }),
      })
      if (response.status < 200 || response.status >= 300)
        throw new Error(`embedding server ${options.baseUrl} responded ${response.status}: ${(await response.text()).slice(0, 200)}`)
      const body = (await response.json()) as { data?: unknown }
      out.push(...parseVectors(body.data, Math.min(BATCH, texts.length - start), dimensions))
    }
    return out
  }
  return {
    dimensions,
    version,
    embed: async (text) => (await embedBatch([QUERY_PREFIX + text]))[0] ?? [],
    embedAll: async (texts) => embedBatch(texts),
  }
}

/** llama.cpp's embedding-mode argv; the memory sidecar spawns with exactly this. */
export function buildServerArgs(options: ManagedOptions): string[] {
  return [
    options.binary,
    "-m",
    options.model,
    "--embedding",
    "--pooling",
    "cls",
    "--embd-normalize",
    "2",
    // Knowledge chunks run to ~700 tokens; llama.cpp's default 512 physical batch rejects them with a
    // 500 before the model ever sees the text, which used to leave every chunk without a vector.
    "--ubatch-size",
    "1024",
    "--port",
    String(options.port),
    "--log-disable",
  ]
}

/**
 * The managed server belongs to this process, not to whichever Location, session or plugin happened
 * to ask first: those scopes come and go while the server keeps serving. Tying it to the host here
 * means nothing above can kill it mid-life, and quitting the host does not leave a 100+ MB stray
 * behind for the next start to adopt.
 */
const children = new Set<ReturnType<typeof spawn>>()
let keepsChildren = false

function keepWithHost(child: ReturnType<typeof spawn>) {
  children.add(child)
  child.once("exit", () => children.delete(child))
  if (keepsChildren) return
  keepsChildren = true
  process.once("exit", () => {
    for (const running of children) running.kill()
  })
}

export async function createManagedEmbedder(options: ManagedOptions): Promise<{ embedder: Embedder; stop: () => void }> {
  const args = buildServerArgs(options)
  // Windows opens a console window for every spawned console process; embedding is a background
  // service, so hide it. The option is ignored on other platforms.
  const child = spawn(args[0], args.slice(1), { stdio: "ignore", windowsHide: true })
  keepWithHost(child)
  // A failed spawn (missing execute bit, wrong architecture, a half-written download) is emitted
  // as an event; without a listener it becomes an uncaught exception and takes the backend down
  // instead of degrading to the lexical channel.
  let spawnError: Error | undefined
  child.once("error", (error) => {
    spawnError = error
  })
  // A port already held by another runtime makes llama-server exit immediately; catching that turns
  // a 20-second wait into an actionable message.
  let exitCode: number | undefined
  child.once("exit", (code) => {
    exitCode = code ?? -1
  })
  const deadline = Date.now() + (options.readyTimeoutMs ?? 20_000)
  const baseUrl = `http://127.0.0.1:${options.port}`
  while (true) {
    if (spawnError) throw spawnError
    if (exitCode !== undefined) throw new Error(`llama-server exited with code ${exitCode} before becoming ready on port ${options.port}`)
    try {
      const probe = await fetch(`${baseUrl}/v1/models`)
      if (probe.ok) break
    } catch {}
    if (Date.now() > deadline) {
      child.kill()
      throw new Error(`llama-server did not become ready on port ${options.port}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  return { embedder: createServerEmbedder({ baseUrl, dimensions: options.dimensions ?? DIMENSIONS }), stop: () => child.kill() }
}

/**
 * Resolution order: an already-running server (`VULKARA_EMBEDDING_URL`, development and the
 * spike), then the app-managed runtime (`VULKARA_LLAMA_SERVER` + `VULKARA_EMBED_MODEL`, with
 * `VULKARA_EMBED_MODEL_FALLBACK` behind it). Undefined means the vector channel is absent and
 * consumers degrade to their lexical path — the designed fallback, not an error.
 *
 * A configured path that does not exist is dropped here, so a failed build download turns into
 * "use the fallback model" instead of a spawn that dies on a missing file.
 */
export function resolveEmbedding(): EmbeddingTarget | undefined {
  const url = process.env.VULKARA_EMBEDDING_URL

  if (url !== undefined && url !== "") return { baseUrl: url }
  const binary = process.env.VULKARA_LLAMA_SERVER
  if (binary === undefined) return undefined

  const models = [process.env.VULKARA_EMBED_MODEL, process.env.VULKARA_EMBED_MODEL_FALLBACK]
    .flatMap((path) => (path === undefined || path === "" ? [] : [{ path, recipe: recipeFor(path) }]))
    .flatMap((candidate) => (candidate.recipe === undefined || !existsSync(candidate.path) ? [] : [{ path: candidate.path, recipe: candidate.recipe }]))
    .filter((candidate, index, all) => all.findIndex((other) => other.recipe.version === candidate.recipe.version) === index)

  if (models.length === 0) return undefined
  return { binary, models, port: Number(process.env.VULKARA_EMBED_PORT ?? 18081) }
}

/**
 * Where a running server would listen: the explicit URL wins, otherwise the shared port the
 * managed runtime binds. Always defined, so a consumer probes before trusting it.
 */
export function resolveServerUrl(): string {
  const url = process.env.VULKARA_EMBEDDING_URL

  if (url !== undefined && url !== "") return url.replace(/\/+$/, "")
  return `http://127.0.0.1:${Number(process.env.VULKARA_EMBED_PORT ?? 18081)}`
}

/** Reachable now; undefined means the lexical fallback applies. */
export async function probeServer(baseUrl: string, timeoutMs = PROBE_TIMEOUT_MS): Promise<string | undefined> {
  try {
    const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(timeoutMs) })
    return response.ok ? baseUrl : undefined
  } catch {
    return undefined
  }
}

/**
 * A listening port is not proof of the right model: a stale llama-server from an older install (or
 * a hand-started one) can hold it, and every later embedding would then fail on the dimension check
 * while the app looks healthy. One tiny embedding settles it. Throws when the port answers with the
 * wrong model, because silently adopting it hides the fault until retrieval quality collapses.
 */
async function adoptServer(baseUrl: string, timeoutMs?: number): Promise<{ embedder: Embedder; stop: () => void } | undefined> {
  const host = await probeServer(baseUrl, timeoutMs)
  if (host === undefined) return undefined
  const dimensions = await serverDimensions(host)
  const recipe = RECIPES.find((candidate) => candidate.dimensions === dimensions)
  if (recipe === undefined)
    throw new Error(
      `embedding server on ${host} returned ${dimensions ?? "no"} dimensions, which is neither ${RECIPES.map((candidate) => `${candidate.model} (${candidate.dimensions})`).join(" nor ")}; stop the process holding the port so the shared runtime can start`,
    )
  return { embedder: createServerEmbedder({ baseUrl: host, dimensions, model: recipe.model }), stop: () => {} }
}

/** The width a listening server actually produces; undefined when it does not answer. */
async function serverDimensions(baseUrl: string): Promise<number | undefined> {
  try {
    const response = await fetch(`${baseUrl}/v1/embeddings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: ["embedding runtime check"], model: MODEL }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!response.ok) return undefined
    const body = (await response.json()) as { data?: { embedding?: unknown }[] }
    const vector = body.data?.[0]?.embedding
    return Array.isArray(vector) ? vector.length : undefined
  } catch {
    return undefined
  }
}

/**
 * Connect a consumer that does not own the runtime: probe the shared server and return a client,
 * or undefined to stay lexical. Never spawns a second server.
 */
export async function connectEmbedder(timeoutMs?: number): Promise<Embedder | undefined> {
  return (await adoptServer(resolveServerUrl(), timeoutMs))?.embedder
}

/** Best-effort bridge between the two resolution shapes; undefined stays undefined. */
export async function createEmbedder(): Promise<{ embedder: Embedder; stop: () => void } | undefined> {
  const target = resolveEmbedding()

  if (target === undefined) return undefined
  if ("baseUrl" in target) return { embedder: createServerEmbedder(target), stop: () => {} }
  return createManagedEmbedder({ ...target, model: target.models[0]!.path, dimensions: target.models[0]!.recipe.dimensions })
}

/**
 * Process-wide owner of the shared runtime. Memory, knowledge and the server boot step all call it,
 * so a client that starts and never retrieves still has a warm model, and two consumers can never
 * race into two spawns on the same port. An already-listening server is adopted instead of
 * duplicated, which is what a restarted backend meets when the previous one left the process behind.
 *
 * The promise lives on `globalThis` because a bundled host can include this module twice (one copy
 * per entry chunk); a module-scoped variable would then allow two spawns on the same port. A failed
 * start is not kept: a missing or broken runtime is often temporary (a model still downloading, a
 * port a dying process has not released), and the vector channel has to come back on its own the
 * next time somebody needs it.
 */
const MANAGED = Symbol.for("vulkara.bge.managedEmbedder")

export function ensureEmbedder(): Promise<{ embedder: Embedder; stop: () => void } | undefined> {
  const holder = globalThis as { [MANAGED]?: ReturnType<typeof startEmbedder> }
  holder[MANAGED] ??= startEmbedder().catch((error) => {
    delete holder[MANAGED]
    throw error
  })
  return holder[MANAGED]
}

/**
 * Drops the shared client once the process behind it stopped answering, so the next caller resolves
 * the runtime again and starts the managed server. A runtime this process owns is stopped first; an
 * adopted one reports a no-op stop and stays with its owner.
 */
export function forgetEmbedder(): void {
  const holder = globalThis as { [MANAGED]?: ReturnType<typeof startEmbedder> }
  const previous = holder[MANAGED]
  delete holder[MANAGED]
  if (previous !== undefined) void previous.then((runtime) => runtime?.stop()).catch(() => undefined)
}

/** The embedder alone, for consumers that read it but do not own its process. */
export async function sharedEmbedder(): Promise<Embedder | undefined> {
  return (await ensureEmbedder())?.embedder
}

async function startEmbedder(): Promise<{ embedder: Embedder; stop: () => void } | undefined> {
  const target = resolveEmbedding()

  if (target === undefined) return undefined
  if ("baseUrl" in target) return adoptServer(target.baseUrl)
  const adopted = await adoptServer(`http://127.0.0.1:${target.port}`)
  if (adopted !== undefined) return adopted
  return startManaged(target)
}

/** Primary first, then the committed fallback, so a failed download still yields a working model. */
async function startManaged(target: ManagedTarget): Promise<{ embedder: Embedder; stop: () => void }> {
  let failure: unknown
  for (const model of target.models) {
    try {
      return await createManagedEmbedder({
        binary: target.binary,
        model: model.path,
        dimensions: model.recipe.dimensions,
        port: target.port,
        readyTimeoutMs: target.readyTimeoutMs,
      })
    } catch (error) {
      failure = error
    }
  }
  throw failure
}
