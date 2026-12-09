export * as MemoryEmbedding from "./embedding.noop.js"

import type { Embedder } from "@vulkara/memory"
import { DIMENSIONS, QUERY_PREFIX, RECIPE } from "@vulkara/bge/recipe"
import type { FetchLike, ManagedOptions, ServerOptions } from "@vulkara/bge"

/**
 * Non-bun runtimes (workerd) have no subprocess story for llama-server: the vector channel is
 * simply absent there, and the subsystem keeps trigger + lexical. The real adapter lives in
 * `@vulkara/bge`; this file only keeps the same surface without its runtime.
 */
export type { FetchInit, FetchLike, ManagedOptions, ServerOptions } from "@vulkara/bge"
export { DIMENSIONS, QUERY_PREFIX, RECIPE }

export function createServerEmbedder(_options: ServerOptions, _fetchImpl?: FetchLike): Embedder {
  throw new Error("memory embedding is unavailable on this runtime")
}

export function buildServerArgs(options: ManagedOptions): string[] {
  return ["llama-server-unavailable", options.model]
}

export async function createManagedEmbedder(_options: ManagedOptions): Promise<{ embedder: Embedder; stop: () => void }> {
  throw new Error("memory embedding is unavailable on this runtime")
}

export function resolveEmbedding(): { baseUrl: string } | ManagedOptions | undefined {
  return undefined
}

export function resolveServerUrl(): string {
  return ""
}

export async function probeServer(_baseUrl: string, _timeoutMs?: number): Promise<string | undefined> {
  return undefined
}

export async function connectEmbedder(_timeoutMs?: number): Promise<Embedder | undefined> {
  return undefined
}

export async function createEmbedder(): Promise<{ embedder: Embedder; stop: () => void } | undefined> {
  return undefined
}

export async function ensureEmbedder(): Promise<{ embedder: Embedder; stop: () => void } | undefined> {
  return undefined
}

export function forgetEmbedder(): void {}

export async function sharedEmbedder(): Promise<Embedder | undefined> {
  return undefined
}
