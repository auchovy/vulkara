import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildServerArgs, createServerEmbedder, DIMENSIONS, FALLBACK, PRIMARY, QUERY_PREFIX, RECIPE, resolveEmbedding } from "@vulkara/bge"

/**
 * Protocol tests for the llama-server embedding adapter with an injected fetch: batching, the
 * BGE query prefix, response validation and failure propagation. Real-model quality is gated
 * by `packages/memory/spike/real-vector.ts`, not here.
 */
const ok = (vectors: number[][]) => async () => ({
  status: 200,
  text: async () => "",
  json: async () => ({ data: vectors.map((embedding) => ({ embedding })) }),
})
const dim = (seed: number) => Array.from({ length: DIMENSIONS }, (_, i) => (seed * DIMENSIONS + i) / 1_000_000)
const options = { baseUrl: "http://127.0.0.1:18080" }

test("embedAll batches inputs and keeps vector order", async () => {
  const calls: { url: string; body: { input: string[] } }[] = []
  const embedder = createServerEmbedder(options, async (url, init) => {
    const body = JSON.parse(init.body) as { input: string[] }
    calls.push({ url, body })
    return {
      status: 200,
      text: async () => "",
      json: async () => ({ data: body.input.map((_, i) => ({ embedding: dim(i) })) }),
    } as never
  })
  const texts = Array.from({ length: 20 }, (_, index) => `条目 ${index}`)
  const result = await embedder.embedAll(texts)
  expect(embedder.version).toBe(RECIPE)
  expect(embedder.dimensions).toBe(DIMENSIONS)
  expect(result.length).toBe(20)
  expect(calls.length).toBe(2)
  expect(calls[0]!.url).toBe("http://127.0.0.1:18080/v1/embeddings")
  expect(calls[0]!.body.input.length).toBe(16)
  expect(calls[1]!.body.input.length).toBe(4)
  expect(calls[1]!.body.input[0]).toBe("条目 16")
})

test("embed carries the BGE query prefix; embedAll leaves passages bare", async () => {
  const inputs: string[] = []
  const embedder = createServerEmbedder(options, async (_url, init) => {
    inputs.push(...(JSON.parse(init.body).input as string[]))
    return { status: 200, text: async () => "", json: async () => ({ data: [{ embedding: dim(1) }] }) } as never
  })
  await embedder.embed("分支怎么命名")
  await embedder.embedAll(["分支怎么命名"])
  expect(inputs[0]).toBe(QUERY_PREFIX + "分支怎么命名")
  expect(inputs[1]).toBe("分支怎么命名")
})

test("count, shape and status failures reject — the caller degrades the vector channel", async () => {
  const short = createServerEmbedder(options, async () => ({
    status: 200,
    text: async () => "",
    json: async () => ({ data: [{ embedding: dim(1) }] }),
  }))
  await expect(short.embedAll(["一", "二"])).rejects.toThrow("1 vectors for 2 texts")

  const wrongDims = createServerEmbedder(options, ok([[1, 2, 3]]))
  await expect(wrongDims.embed("x")).rejects.toThrow(`is not ${DIMENSIONS} numbers`)

  const broken = createServerEmbedder(options, async () => ({
    status: 503,
    text: async () => "model load failed",
    json: async () => ({}),
  }))
  await expect(broken.embed("x")).rejects.toThrow("responded 503: model load failed")
})

test("buildServerArgs carries the exact spike recipe: cls pooling, L2 normalization, quiet logs", () => {
  const args = buildServerArgs({ binary: "llama-server", model: "bge.gguf", port: 18081 })
  expect(args).toEqual(["llama-server", "-m", "bge.gguf", "--embedding", "--pooling", "cls", "--embd-normalize", "2", "--ubatch-size", "1024", "--port", "18081", "--log-disable"])
})

test("resolveEmbedding prefers a running server, then the env-managed runtime with its fallback, else absent", () => {
  const previous = { ...process.env }
  const dir = mkdtempSync(join(tmpdir(), "bge-resolve-"))
  const primary = join(dir, "bge-base-zh-v1.5-q8_0.gguf")
  const fallback = join(dir, "bge-small-zh-v1.5-q8_0.gguf")
  const binary = "C:\\bin\\llama-server.exe"

  try {
    delete process.env.VULKARA_EMBEDDING_URL
    delete process.env.VULKARA_LLAMA_SERVER
    delete process.env.VULKARA_EMBED_MODEL
    delete process.env.VULKARA_EMBED_MODEL_FALLBACK
    delete process.env.VULKARA_EMBED_PORT
    expect(resolveEmbedding()).toBeUndefined()

    process.env.VULKARA_EMBEDDING_URL = "http://127.0.0.1:19999"
    expect(resolveEmbedding()).toEqual({ baseUrl: "http://127.0.0.1:19999" })
    delete process.env.VULKARA_EMBEDDING_URL

    process.env.VULKARA_LLAMA_SERVER = binary
    expect(resolveEmbedding()).toBeUndefined()

    // A path that does not exist is dropped, so a failed download cannot reach a spawn.
    process.env.VULKARA_EMBED_MODEL = primary
    process.env.VULKARA_EMBED_PORT = "19123"
    expect(resolveEmbedding()).toBeUndefined()

    writeFileSync(primary, "")
    expect(resolveEmbedding()).toEqual({ binary, models: [{ path: primary, recipe: PRIMARY }], port: 19123 })

    // The preferred file is gone: the committed fallback still resolves, and it resolves alone.
    rmSync(primary)
    writeFileSync(fallback, "")
    process.env.VULKARA_EMBED_MODEL_FALLBACK = fallback
    expect(resolveEmbedding()).toEqual({ binary, models: [{ path: fallback, recipe: FALLBACK }], port: 19123 })
  } finally {
    process.env = previous
    rmSync(dir, { recursive: true, force: true })
  }
})
