export * as MemorySubsystem from "./subsystem.js"
import { MemoryInject } from "./inject.js"
import { MemoryLifecycle } from "./lifecycle.js"
import { MemoryQuery } from "./query.js"
import { resolveSettings } from "./settings.js"
import { MemoryTokens, TURN_MIN_EVIDENCE, TURN_MIN_OVERLAP } from "./tokens.js"
import type {
  BrowseFilter,
  ChannelStatus,
  Embedder,
  Hit,
  MemoryRecord,
  MemoryType,
  Scope,
  ScopeListing,
  Settings,
  Store,
  TurnDecision,
  TurnResult,
} from "./types.js"
import { scopeKey } from "./types.js"

export interface SaveInput {
  readonly scope: Scope
  readonly projectID?: string
  readonly pluginID?: string
  readonly type: MemoryType
  readonly text: string
  readonly tags?: readonly string[]
  /** Surface forms (e.g. abbreviations) that must pull this entry into the turn verbatim.
   *  The model names these explicitly; nothing is derived from the text, because a guessed
   *  form is a promise the entry never made ("pp/cc" answered neither "pp" nor "cc"). */
  readonly triggers?: readonly string[]
  /** Provenance for the session index channel; `user` and `plugin` saves leave it unset. */
  readonly sessionID?: string
  readonly id?: string
}

export interface SaveResult {
  readonly record: MemoryRecord
  readonly duplicate: boolean
  /** `near` is a token-overlap match and `semantic` a vector match on differently-worded
   *  text: either way an existing entry covers the same ground, so the caller updates
   *  instead of inserting, and never gets a silent overwrite of text an earlier context
   *  already cited. */
  readonly duplicateMode?: "exact" | "near" | "semantic"
  readonly duplicateScore?: number
}

export interface SubsystemOptions {
  readonly store: Store
  readonly embedder?: Embedder
  readonly settings?: Partial<Settings>
  readonly clock?: () => string
}

export interface SearchOptions {
  readonly query: string
  readonly scopes: readonly string[]
  readonly limit?: number
}

export interface SearchResult {
  readonly records: readonly MemoryRecord[]
  readonly total: number
  readonly truncated: boolean
  readonly channels: TurnDecision["channels"]
}

export interface UpdatePatch {
  readonly text?: string
  readonly tags?: readonly string[]
  readonly type?: MemoryType
  /** Replaces the entry's trigger set wholesale; omitted leaves it untouched. */
  readonly triggers?: readonly string[]
}

export interface Subsystem {
  readonly settings: Settings
  /** Compute the turn's retrieval once; the caller reuses the block across every step. */
  readonly onTurn: (input: { query: string; scopes: readonly string[] }) => Promise<TurnResult>
  readonly save: (input: SaveInput) => Promise<SaveResult>
  readonly update: (id: string, patch: UpdatePatch) => Promise<MemoryRecord | undefined>
  readonly supersede: (id: string, byID: string) => Promise<boolean>
  readonly remove: (id: string) => Promise<boolean>
  /** The active row for an id, never a superseded version. Ownership checks read this first. */
  readonly get: (id: string) => Promise<MemoryRecord | undefined>
  readonly search: (input: SearchOptions) => Promise<SearchResult>
  readonly list: (scope: string, limit?: number) => Promise<ScopeListing>
  readonly browse: (filter: Omit<BrowseFilter, "limit" | "offset"> & { limit?: number; offset?: number }) => Promise<ScopeListing>
  readonly history: (id: string) => Promise<readonly MemoryRecord[]>
  readonly addTrigger: (id: string, text: string) => Promise<boolean>
  /** The session index channel: one-time list of what this session saved. Renders empty when
   *  the setting is off or the session stored nothing. */
  readonly sessionIndex: (input: { scope: string; sessionID: string }) => Promise<MemoryInject.RenderedBlock>
  /** ids whose stored vector came from another model or prefix recipe — the rebuild queue. */
  readonly staleVectorIds: (scopes: readonly string[]) => Promise<readonly string[]>
}

const NEAR_DUP_CANDIDATES = 20

/**
 * The facade binds policy (which channels may auto-inject, budgets, thresholds, lifecycle
 * rules) to the ports. Everything here is pure orchestration: no fs, no sql, no subprocess.
 */
export function createSubsystem(options: SubsystemOptions): Subsystem {
  const settings = resolveSettings(options.settings)
  const store = options.store
  const clock = options.clock ?? (() => new Date().toISOString())

  const onTurn = async (input: { query: string; scopes: readonly string[] }): Promise<TurnResult> => {
    if (settings.inject === "off" || input.query.trim() === "") {
      return { injectBlock: "", entries: [], decision: emptyLedger(input, settings.inject) }
    }
    const fuzzy = await fuzzyChannel(input.query, input.scopes)
    const split =
      fuzzy.status === "ran"
        ? MemoryQuery.applyThreshold(fuzzy.ranked, fuzzy.threshold, fuzzy.topK)
        : { hits: [] as Hit[], near: [] as Hit[] }
    const eligible = split.hits.filter((hit) => MemoryLifecycle.isInjectable(hit.record.type))
    const fused = MemoryQuery.fuse([eligible], fuzzy.topK)
    const rendered = MemoryInject.renderBlock(
      fused.map((hit) => hit.record),
      settings.maxInjectedChars,
    )
    const ids = (hits: readonly Hit[]) => hits.map((hit) => hit.record.id)
    return {
      injectBlock: rendered.block,
      entries: rendered.injected,
      decision: {
        mode: settings.inject,
        scope: input.scopes.join("+"),
        query: input.query,
        channels: { trigger: fuzzy.trigger, vector: fuzzy.vector, lexical: fuzzy.lexical },
        triggerHits: fuzzy.channel === "trigger" ? ids(eligible) : [],
        vectorHits: fuzzy.channel === "vector" ? ids(eligible) : [],
        lexicalHits: [],
        injected: rendered.injected.map((record) => record.id),
        skipped: [
          ...fuzzy.evidenceMisses.map((hit) => ({ id: hit.record.id, reason: "no_evidence" as const })),
          ...split.near.map((hit) => ({ id: hit.record.id, reason: "below_threshold" as const })),
          ...split.hits
            .filter((hit) => !MemoryLifecycle.isInjectable(hit.record.type))
            .map((hit) => ({ id: hit.record.id, reason: "auto_inject_type" as const })),
          ...rendered.omitted.map((record) => ({ id: record.id, reason: "budget" as const })),
        ],
        injectedChars: rendered.block.length,
      },
    }
  }

  const save = async (input: SaveInput): Promise<SaveResult> => {
    const scope = scopeKey(input.scope, input.scope === "global" ? undefined : (input.projectID ?? input.pluginID))
    // Dedup reads across the scope flip: one habit saved once globally and once into a
    // project is two corpus entries for one fact — scope oscillation is how six "pp" rows grew.
    const dedupScopes = dedupScopeKeys(input, scope)
    const draft = await buildRecord(input, input.id ?? newID(), 1, clock())
    for (const candidate of dedupScopes) {
      const exact = await store.findByTextHash(draft.textHash, candidate)
      if (exact !== undefined) return { record: exact, duplicate: true, duplicateMode: "exact", duplicateScore: 1 }
    }
    // A failed dedup read proceeds as a plain insert: a rare duplicate row is fixable by
    // supersede later, a lost save is not.
    const groups = await Promise.all(
      dedupScopes.map((candidate) => store.lexicalCandidates(draft.tokens, candidate, NEAR_DUP_CANDIDATES).catch(() => [])),
    )
    const near = MemoryLifecycle.findDuplicate(groups.flat(), draft.tokens, settings.nearDuplicateThreshold)
    // Duplicate saves keep the original id: a reference already handed to the model in
    // earlier context must never dangle.
    if (near !== undefined) return { record: near.record, duplicate: true, duplicateMode: "near", duplicateScore: near.score }
    // Containment is lexical, so a re-worded copy of the same fact passes it; the stored
    // vector is the gate that sees through paraphrase. Reuse the draft embedding — asking
    // the embedder twice per save would double the write cost.
    if (options.embedder !== undefined && draft.embedding !== undefined) {
      const scored = await MemoryQuery
        .vectorScored(store, draft.embedding, options.embedder.version, settings.vectorScanLimit, dedupScopes)
        .catch(() => [])
      const semantic = scored.find(
        (hit) => hit.record.id !== draft.id && hit.score >= settings.semanticDuplicateThreshold,
      )
      if (semantic !== undefined)
        return { record: semantic.record, duplicate: true, duplicateMode: "semantic", duplicateScore: semantic.score }
    }
    await store.insert(draft)
    for (const trigger of normalizedTriggers(input.triggers ?? [])) await addTrigger(draft.id, trigger)
    if (input.sessionID !== undefined) await store.addSource({ memoryID: draft.id, kind: "session", ref: input.sessionID })
    return { record: draft, duplicate: false }
  }

  const update = async (id: string, patch: UpdatePatch) => {
    const previous = await store.get(id)
    if (previous === undefined) return undefined
    const text = patch.text === undefined ? previous.text : patch.text.trim()
    const tags = patch.tags === undefined ? previous.tags : MemoryLifecycle.normalizeTags(patch.tags)
    // Re-embedding follows a text change only; keeping the old vector when the text is
    // untouched avoids a subprocess round-trip for a tags-only edit.
    const vectors =
      patch.text === undefined || options.embedder === undefined
        ? { embedding: previous.embedding, embedVersion: previous.embedVersion }
        : await embed(options.embedder, text).then((embedding) => ({
            embedding,
            embedVersion: embedding === undefined ? undefined : options.embedder?.version,
          }))
    const next = MemoryLifecycle.nextRow(previous, { text, tags, type: patch.type ?? previous.type, ...vectors }, clock())
    await store.revise(next)
    // Triggers belong to the model that named them, never to a guess at the new text: a
    // text edit alone must not invent or drop a surface form the entry never declared.
    if (patch.triggers !== undefined) {
      await store.removeTriggers(id)
      for (const trigger of normalizedTriggers(patch.triggers)) await addTrigger(id, trigger)
    }
    return next
  }

  const browse = async (filter: Omit<BrowseFilter, "limit" | "offset"> & { limit?: number; offset?: number }) =>
    store.browse({
      scope: filter.scope,
      type: filter.type,
      status: filter.status,
      tag: filter.tag,
      limit: filter.limit ?? settings.browseLimit,
      offset: filter.offset ?? 0,
    })

  const search = async (input: SearchOptions): Promise<SearchResult> => {
    const trigger = await MemoryQuery.triggerRank(store, input.query, input.scopes)
    const vector =
      options.embedder === undefined
        ? { ranked: [], status: "skipped" as ChannelStatus }
        : await MemoryQuery.vectorRank(store, options.embedder, settings.vectorScanLimit, input.query, input.scopes)
    const lexical = await MemoryQuery.lexicalRank(store, settings.lexicalScanLimit, input.query, input.scopes)
    const channels = { trigger: trigger.status, vector: vector.status, lexical: lexical.status }
    const vectorHits = MemoryQuery.applyThreshold(vector.ranked, settings.vectorThreshold, settings.vectorTopK * 3).hits
    const lexicalHits = MemoryQuery.applyThreshold(lexical.ranked, settings.lexicalThreshold, settings.lexicalTopK * 3).hits
    // Interleaved, not concatenated: with a small `limit` (the tool default is 5) a vector
    // channel that merely passed its own threshold would otherwise starve the lexical one out
    // of every slot. Search is the deep-dive path — it shows each channel's best.
    const listings = await Promise.all(input.scopes.map((scope) => store.listRecent(scope, settings.maxEntries)))
    return {
      records: MemoryQuery.fuse([trigger.ranked, weave(vectorHits, lexicalHits)], input.limit ?? 20).map((hit) => hit.record),
      total: listings.reduce((sum, listing) => sum + listing.total, 0),
      truncated: listings.some((listing) => listing.truncated),
      channels,
    }
  }

  const sessionIndex = async (input: { scope: string; sessionID: string }) => {
    if (settings.sessionIndex === "off") return { block: "", injected: [], omitted: [] }
    const records = await store.findCached("session", input.sessionID, input.scope, settings.maxEntries)
    return MemoryInject.renderSessionIndex(records, settings.maxInjectedChars)
  }

  const staleVectorIds = async (scopes: readonly string[]) => {
    if (options.embedder === undefined) return []
    const records = (await Promise.all(scopes.map((scope) => store.listRecent(scope, settings.vectorScanLimit)))).flatMap(
      (listing) => listing.records,
    )
    return MemoryLifecycle.staleEmbeddings(records, options.embedder.version)
  }

  return {
    settings,
    onTurn,
    save,
    update,
    supersede,
    remove,
    get: (id) => store.get(id),
    search,
    list: (scope, limit) => store.listRecent(scope, limit ?? settings.maxEntries),
    browse,
    history: (id) => store.history(id),
    addTrigger,
    sessionIndex,
    staleVectorIds,
  }

  async function supersede(id: string, byID: string) {
    if (id === byID) return false
    const target = await store.get(id)
    const replacement = await store.get(byID)
    if (target === undefined || replacement === undefined) return false
    await store.removeTriggers(id)
    return store.supersede(id, byID)
  }

  async function remove(id: string) {
    if ((await store.get(id)) === undefined) return false
    await store.remove(id)
    await store.removeTriggers(id)
    return true
  }

  async function addTrigger(id: string, text: string) {
    const record = await store.get(id)
    if (record === undefined) return false
    await store.addTrigger({ memoryID: id, text: MemoryTokens.normalize(text) })
    return true
  }

  async function buildRecord(input: SaveInput, id: string, version: number, createdAt: string): Promise<MemoryRecord> {
    const text = input.text.trim()
    const embedding = options.embedder === undefined ? undefined : await embed(options.embedder, text)
    return {
      id,
      scope: input.scope,
      // A global save may carry the session's project purely for dedup; the record itself
      // is not project-scoped, so the stored key must stay `global`.
      projectID: input.scope === "global" ? undefined : input.projectID,
      pluginID: input.pluginID,
      type: input.type,
      status: "active",
      version,
      text,
      tags: MemoryLifecycle.normalizeTags(input.tags),
      textHash: MemoryLifecycle.hashText(MemoryTokens.normalize(text)),
      tokens: MemoryTokens.tokenize(text),
      embedding,
      embedVersion: embedding === undefined ? undefined : options.embedder?.version,
      createdAt,
      updatedAt: clock(),
    }
  }

  /**
   * The fuzzy half of the turn. Vectors when an embedder is configured; the lexical index when
   * there is none AND as the fallback when embedding broke — a missing binary must not cost the
   * turn its retrieval. `trigger` mode turns the fuzzy half off entirely: nothing but an exact
   * surface form reaches the request then.
   */
  async function fuzzyChannel(query: string, scopes: readonly string[]): Promise<Fuzzy> {
    if (settings.inject === "trigger" || options.embedder === undefined) return triggerFuzzy(query, scopes, "skipped")
    const vector = await MemoryQuery.vectorRank(store, options.embedder, settings.vectorScanLimit, query, scopes)
    if (vector.status !== "ran") return triggerFuzzy(query, scopes, vector.status)
    const corroborated = corroborate(vector.ranked, query)
    const corroboratedIDs = new Set(corroborated.map((hit) => hit.record.id))
    const evidenceMisses = vector.ranked
      .filter((hit) => hit.score >= settings.vectorThreshold && !corroboratedIDs.has(hit.record.id))
      .slice(0, settings.vectorTopK)
    const split = MemoryQuery.applyThreshold(corroborated, settings.vectorThreshold, settings.vectorTopK)
    if (split.hits.length > 0)
      return {
        ranked: corroborated,
        status: "ran",
        channel: "vector",
        threshold: settings.vectorThreshold,
        topK: settings.vectorTopK,
        trigger: "skipped",
        vector: "ran",
        lexical: "skipped",
        evidenceMisses,
      }
    // Semantic retrieval returned nothing above the cut. Fall back to a whole surface form
    // rather than token overlap: "帮我pp一下" must hit `pp` without splitting the sentence,
    // and a bare "继续" must not drag in every note that happens to contain it.
    return triggerFuzzy(query, scopes, "ran", evidenceMisses)
  }

  /** The precise fallback: one exact surface form (`pp`, `push code`, a quoted term) and
   *  nothing else. `inject: "trigger"` uses it as the only channel. */
  async function triggerFuzzy(
    query: string,
    scopes: readonly string[],
    vector: ChannelStatus,
    evidenceMisses: readonly Hit[] = [],
  ): Promise<Fuzzy> {
    const trigger = await MemoryQuery.triggerRank(store, query, scopes)
    return {
      ranked: trigger.ranked,
      status: trigger.status,
      channel: "trigger",
      threshold: 1,
      topK: settings.vectorTopK,
      trigger: trigger.status,
      vector,
      lexical: "skipped",
      evidenceMisses,
    }
  }
}

interface Fuzzy {
  readonly ranked: readonly Hit[]
  readonly status: ChannelStatus
  readonly channel: "vector" | "trigger"
  readonly threshold: number
  readonly topK: number
  readonly trigger: ChannelStatus
  readonly vector: ChannelStatus
  readonly lexical: ChannelStatus
  readonly evidenceMisses: readonly Hit[]
}

/** 自动注入的向量候选必须带有充分的词汇佐证：真实记忆库里同主题长中文文本的余弦基线偏高，
 *  bge-base 对无关查询也能给到 0.6 以上，单靠绝对阈值分不开噪声与无关内容；同时要求查询
 *  覆盖率，避免长句里零星命中几个通用 bigram 就注入。显式 search 不走这个门禁。 */
function corroborate(ranked: readonly Hit[], query: string): Hit[] {
  const tokens = new Set(MemoryTokens.tokenize(query))
  return ranked.filter(
    (hit) =>
      MemoryTokens.evidenceCount(tokens, hit.record.tokens) >= TURN_MIN_EVIDENCE &&
      MemoryTokens.tokenOverlap(tokens, hit.record.tokens) >= TURN_MIN_OVERLAP,
  )
}

/** Alternates two ranked lists, preserving each list's internal order. */
function weave(a: readonly Hit[], b: readonly Hit[]): Hit[] {
  const out: Hit[] = []
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    if (a[index] !== undefined) out.push(a[index])
    if (b[index] !== undefined) out.push(b[index])
  }
  return out
}

function emptyLedger(input: { query: string; scopes: readonly string[] }, mode: Settings["inject"]): TurnDecision {
  return {
    mode,
    scope: input.scopes.join("+"),
    query: input.query,
    channels: { trigger: "skipped", vector: "skipped", lexical: "skipped" },
    triggerHits: [],
    vectorHits: [],
    lexicalHits: [],
    injected: [],
    skipped: [],
    injectedChars: 0,
  }
}

/** Trim, normalize, and dedupe the forms the model declared. No form is derived from the
 *  text: an inferred trigger answers words the entry never promised. */
function normalizedTriggers(triggers: readonly string[]): string[] {
  return [
    ...new Set(
      triggers
        .map((trigger) => MemoryTokens.normalize(trigger.trim()))
        .filter((trigger) => trigger.length >= 2),
    ),
  ]
}

function newID(): string {
  // Eight hex characters, not a UUID: the id rides every settled memory row as `<mem id="...">`, and the model
  // has to quote it back when it updates or forgets. 32 hex digits cost 24 extra characters per row per turn
  // and buy nothing — collisions at 8 hex are ~4e-10 within a single project's corpus, and an id is only ever
  // compared, never ordered.
  return `mem_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`
}

/** The scopes a save dedups against: its own key plus global, and for a global save the
 *  originating project key when the caller carries one. A project save never sees another
 *  project's rows — cross-project duplication is a corpus leak, cross-project privacy is a
 *  product boundary, and only the global key is shared ground. */
function dedupScopeKeys(input: SaveInput, scope: string): string[] {
  // A plugin's memories are its own private corpus: they never dedup against the user's scopes,
  // or a plugin save could be silently merged into a user entry (and the user's entry made
  // visible to the plugin through the duplicate result).
  if (input.scope === "plugin") return [scope]
  if (input.scope === "global")
    return input.projectID === undefined ? ["global"] : ["global", scopeKey("project", input.projectID)]
  return [scope, "global"]
}

/** Embedding is best effort at the write boundary: a missing binary must not fail a save, and
 *  the row simply carries no vector until the rebuild queue picks it up. */
async function embed(embedder: Embedder, text: string): Promise<readonly number[] | undefined> {
  const [vector] = await embedder.embedAll([text]).catch(() => [])
  return vector
}
