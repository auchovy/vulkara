import type { SessionMessageAssistant, SessionMessageAssistantTool, SessionMessageInfo } from "@vulkara/client/promise"
import { Option, Schema } from "effect"
import { currentToolInput, currentToolOutput } from "../message/current-tool-state"
import { turnSources } from "../sources/sources"

export type MemoryReference = {
  readonly kind: "memory"
  readonly id: string
  readonly text: string
  readonly tags: readonly string[]
  readonly scope?: string
}

export type KnowledgeReference = {
  readonly kind: "knowledge"
  readonly id: string
  readonly library: string
  readonly path: string
  readonly part: number
  readonly text: string
}

export type DocumentReference = {
  readonly kind: "document"
  readonly id: string
  readonly path: string
}

export type WebReference = {
  readonly kind: "web"
  readonly id: string
  readonly url: string
  readonly title?: string
  readonly site: string
}

/** One thing a turn leaned on: a settled memory, a knowledge hit, a file it read, or a web page it met. */
export type Reference = MemoryReference | KnowledgeReference | DocumentReference | WebReference

const memoryRow = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  text: Schema.optionalKey(Schema.String),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
  scope: Schema.optionalKey(Schema.String),
})

const decodeMemories = Schema.decodeUnknownOption(Schema.Array(memoryRow))

const decodeReadInput = Schema.decodeUnknownOption(Schema.Struct({ path: Schema.String }))

/** The core knowledge tool writes each hit as a `[library] path (part n)` heading over its excerpt. */
const knowledgeHeading = /^\[([^\]\n]+)\] (.+) \(part (\d+)\)$/

/**
 * What the turn that ends at `answer` leaned on. The memory settlement rows sit in the same turn as the answer, so
 * they are read from the transcript instead of the step's context sources, which leave memory out for the same reason.
 */
export function turnReferences(messages: readonly SessionMessageInfo[], answer: string): Reference[] {
  const end = messages.findIndex((message) => message.id === answer)

  if (end === -1) return []

  let start = end

  while (start > 0 && !startsTurn(messages[start - 1]!)) start -= 1

  let stop = end + 1

  while (stop < messages.length && !startsTurn(messages[stop]!)) stop += 1

  return collect(messages.slice(start, stop))
}

/** How many references each assistant message's turn used, keyed by message id. */
export function referenceCounts(messages: readonly SessionMessageInfo[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>()
  let start = 0

  const flush = (end: number) => {
    const slice = messages.slice(start, end)
    const total = collect(slice).length

    if (total > 0)
      for (const message of slice) if (message.type === "assistant") counts.set(message.id, total)

    start = end
  }

  for (let index = 0; index < messages.length; index += 1) {
    if (!startsTurn(messages[index]!)) continue

    flush(index)
    start = index + 1
  }

  flush(messages.length)

  return counts
}

const startsTurn = (message: SessionMessageInfo) => message.type === "user" || message.type === "shell"

function collect(messages: readonly SessionMessageInfo[]) {
  const entries: Reference[] = []
  const seen = new Set<string>()

  const add = (reference: Reference) => {
    const key = referenceKey(reference)

    if (seen.has(key)) return
    seen.add(key)
    entries.push(reference)
  }

  for (const message of messages) {
    if (message.type === "synthetic") {
      const rows = Option.getOrUndefined(decodeMemories(message.metadata?.memories)) ?? []

      for (const row of rows) {
        const text = row.text?.trim()

        if (!text) continue

        const id = row.id ?? text
        const tags = row.tags ?? []

        add(
          row.scope === undefined
            ? { kind: "memory", id, text, tags }
            : { kind: "memory", id, text, tags, scope: row.scope },
        )
      }

      continue
    }

    if (message.type !== "assistant") continue

    for (const content of message.content) {
      if (content.type !== "tool") continue

      if (content.name === "knowledge_search") for (const reference of knowledgeReferences(content)) add(reference)

      if (content.name !== "read" || content.state.status !== "completed") continue

      const path = Option.getOrUndefined(decodeReadInput(currentToolInput(content)))?.path

      if (path) add({ kind: "document", id: path, path })
    }
  }

  const assistants = messages.filter((message): message is SessionMessageAssistant => message.type === "assistant")

  for (const source of turnSources(assistants).sources)
    add(
      source.title === undefined
        ? { kind: "web", id: source.url, url: source.url, site: source.site }
        : { kind: "web", id: source.url, url: source.url, site: source.site, title: source.title },
    )

  return entries
}

function knowledgeReferences(tool: SessionMessageAssistantTool) {
  const output = currentToolOutput(tool)

  if (!output) return []

  const references: KnowledgeReference[] = []
  let heading: { library: string; path: string; part: number } | undefined
  let body: string[] = []

  const flush = () => {
    if (!heading) return

    const text = body.join("\n").trim()

    if (text) references.push({ kind: "knowledge", id: `${heading.library}|${heading.path}|${heading.part}`, ...heading, text })

    heading = undefined
    body = []
  }

  for (const line of output.split("\n")) {
    const match = knowledgeHeading.exec(line)

    if (match) {
      flush()

      const library = match[1]
      const path = match[2]
      const part = Number(match[3])

      if (library && path && Number.isInteger(part)) heading = { library, path, part }

      continue
    }

    if (heading) body.push(line)
  }

  flush()

  return references
}

function identity(reference: Reference) {
  switch (reference.kind) {
    case "memory":
      return `memory:${reference.id}`
    case "knowledge":
      return `knowledge:${reference.id}`
    case "document":
      return `document:${reference.path}`
    case "web":
      return `web:${reference.url}`
  }
}

/** A reference's stable key, for row identity and expansion state. */
export function referenceKey(reference: Reference) {
  return identity(reference)
}
