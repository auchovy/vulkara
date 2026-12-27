# Memory Subsystem Package Guide

`@vulkara/memory` is the decision core of the memory system: retrieval fusion, injection
rendering, dedup and lifecycle rules, expressed as pure TypeScript over narrow ports. It owns
no IO, no Effect services, no layers — everything that touches a database, a subprocess, a
network, or a session lives in `@vulkara/kernel` adapters that implement the ports here.

## Package Boundary

- **Zero runtime dependencies.** No `effect`, no `@vulkara/schema`, no `bun:*` imports in
  `src/`. The package must stay runnable in any host (bun, node, tests) exactly as written.
  DevDependencies only carry the typecheck toolchain.
- The wire contract's canonical source stays `@vulkara/schema/memory` until the Phase 6
  contract extension; this package defines the internal record model (`MemoryRecord`) that
  the Phase 6 schema aligns to. Do not import schema to "share" types — the model is
  intentionally richer (type/status/version/embedding) and conversion happens in the core
  adapter.
- Ports (`Store`, `Embedder`, clock) are plain interfaces over Promises. Core wraps them in
  Effect layers at its own boundary; nothing in this package may know about that wrapping.
- Determinism rule: given the same records, settings and clock, every output (candidate
  order, injection block bytes) must be byte-identical. This is what makes the per-turn
  dynamic section safe to re-send every step without breaking provider prompt caches — an
  unstable renderer silently invalidates the whole cached prefix and multiplies cost.
- Thresholds are per-embedder configuration, not universal constants. Measured 2026-11 with
  the fake: relevant query/entry pairs score 0.12-0.27 and the unrelated noise floor reaches
  ~0.20 on a bulk corpus. Never "fix" a test by moving `DEFAULT_SETTINGS` toward the fake's
  range — override `settings` locally instead, as `test/vector.test.ts` and the `test/metrics.test.ts`
  sweep do. The real auto-inject operating point is calibrated on the live 14-entry corpus:
  `spike/real-eval.ts` replays real `memory_log` prompts through the running bge-base-zh-v1.5
  (llama-server); the cosine cutoff `vectorThreshold: 0.38` is only auxiliary (positive floor
  0.392, unrelated candidate sharing one bigram 0.373 — see `DEFAULT_SETTINGS`) because real
  homogeneous Chinese memory corpora inflate unrelated cosines to 0.5-0.63, and auto-inject
  additionally requires distinctive lexical evidence (`distinctiveEvidence`, see below).
  `spike/real-vector.ts` remains the synthetic 421-entry golden spike. The bundle now ships
  bge-small-zh-v1.5; these thresholds have not been re-calibrated against it yet.

## Acceptance Gate

- Every behavior added here must be testable as input → output in `test/` with the
  in-memory reference store and the deterministic fake embedder. If a test cannot be
  written that way, the logic is misplaced (belongs in the core adapter, not the subsystem).
- Run from this directory: `bun test`. Never from the repo root.
- The golden set in `test/fixtures.ts` gates retrieval quality: a change that regresses
  recall on it must not land without an explicit note here explaining why.
- `test/metrics.test.ts` is the acceptance gate in numbers, measured on the 421-entry corpus
  (`bulkFiller`) rather than a toy set, because the design input is ten-thousand-entry
  long-term use. The no-embedder turn is a degraded mode and its gate says so: auto-inject
  recall 3/9 (trigger gold only, measured 0.333). Before 2026-12 this read 0.85 because the
  bigram fallback served the semantic queries; that recall came from over-injection, so the
  gate moved with its cause, not in place of it. Search recall@5 = 1.0 (measured 1.0); false
  injection on unrelated queries = 0; injection precision ≥ 0.75 (measured 1.0); mean injected
  characters ≤ 300 and ≤ 25% of the legacy 4000-char window (measured 221 / 5.6%); byte
  stability 1.0; vector-equipped inject recall ≥ 2× the old key-ordered window (measured 0.889
  vs 0.33) and search recall ≥ 0.9 vs the old substring match (measured 0.12). Fake-calibrated
  vector gates (inject recall ≥ 0.66, search ≥ 0.9 — measured 0.889 / 1.0 at threshold 0.12):
  the fake is not semantic, so no per-case semantic assertion rides on it. The real operating point was measured 2026-12-16 with `spike/real-vector.ts` on
  bge-base-zh-v1.5 (needs a running `llama-server --embedding`, not part of `bun test`; the
  script now includes `INJECT_GOLD` so semantic auto-inject cases count): recall 1.0, precision
  0.9, search@5 1.0, false injection 0, mean 221 chars, byte stability 1.0 at threshold 0.4.
  Threshold 0.45 drops semantic recall to 0.667, so 0.4 is the floor until a different model
  or scoring normalization is calibrated. The bundle now ships bge-small-zh-v1.5; re-run the
  spikes before changing thresholds on the strength of these bge-base numbers. Lowering a
  gate is a decision, not a test fix: state the measured before/after.
- The bulk corpus must survive its own dedup: 400 fillers must yield 400 inserts (measured
  worst pair containment 0.70 vs the 0.85 gate). Repeating whole topic sentences inside filler
  text collapses the corpus (measured 400 → 153 and → 246 with earlier templates) and silently
  voids every scale-dependent gate — `test/corpus` and the dedup test guard this.
- Save dedup runs three gates over a cross-scope candidate set (a project save also reads
  `global`, a global save also reads the originating project key): text hash (exact), token
  containment ≥ `nearDuplicateThreshold`, and embedding cosine ≥ `semanticDuplicateThreshold`
  when an embedder is configured. The semantic gate exists because containment is lexical:
  measured 2026-11 in the live corpus, six paraphrases of one "pp" habit saved by different
  models in different sessions each passed the 0.85 gate and all six injected on every turn.
  The 0.92 default is a conservative placeholder, NOT yet calibrated against the real bge
  models — the fake embedder is not semantic and dev runs carry no embedder. Calibrate with a
  spike before moving it, same rule as `vectorThreshold`.

## Layout

- `types.ts` — record model, settings, port interfaces, result shapes.
- `tokens.ts` — CJK bigram + ASCII word tokenizer for the search channel, plus
  `surfaceForms` for the turn's trigger fallback. It never manufactures a trigger out of a
  CJK run.
- `settings.ts` — one boundary validation of `Settings` (hostile config falls back, never
  disables a channel).
- `lifecycle.ts` — injectable-type partition, text hashing, tag normalization, symmetric
  containment for near-dedup, `nextRow`/`supersededRow` version transforms, staleness.
- `query.ts` — channel scoring and fusion ranking.
- `inject.ts` — budget packing and the request-tail injection block renderer.
- `subsystem.ts` — the facade: `onTurn`, `save`, `update`, `supersede`, `remove`, `search`,
  `list`, `browse`, `history`, `addTrigger`, `sessionIndex`, `staleVectorIds`.
- `evaluate.ts` — the metric harness (corpus in, numbers out); the test gates and the future
  real-embedder spike both consume it, so "recall" has exactly one definition.
- `reference.ts` — in-memory `Store` and deterministic `Embedder` for tests and dry runs.

## Invariants

- `mem_*` ids never change: updates bump `version` on the same id, dedup keeps the original
  id. References handed to a model in earlier context must never dangle.
- Injection defaults to zero: only trigger-exact hits and threshold-passing vector candidates
  reach the request. The old "every step, up to the budget" full-scan window is gone for good
  — do not reintroduce it.
- The turn runs trigger lookup and the vector channel independently and fuses
  `[trigger, vector]` with trigger priority: a vector hit must never suppress a trigger hit.
  Only candidates that actually passed their gate are returned — never pad to `vectorTopK`.
  A vector candidate participates in auto-injection only when the query and entry share
  distinctive lexical evidence: text evidence must be >= 1 and text + tag evidence must reach
  `TURN_MIN_DISTINCTIVE` (a non-generic word token weighs 2, a non-generic CJK bigram weighs 1,
  generic bigrams such as 「不要」「用户」「服务」 weigh 0; the static lists live in
  `src/generic_cjk.txt` and `src/generic_ascii.txt` so they can be tuned from real logs without
  touching code). The static lists are deliberate, not corpus DF: the live corpus has 14 entries
  and DF cannot separate 「一个」 from 「文案」. Tags supplement a real single-domain-word match
  (「文案」「注释」), while a lone incidental bigram (「删掉」「置的」「对不」) or path segment
  cannot pass alone. Candidates above `vectorThreshold` that fail the lexical gate are logged as
  `no_evidence`; candidates that pass but fall below the calibrated `vectorThreshold` are logged
  as `below_threshold`. Explicit `search` does not apply the lexical gate — semantic search stays
  lenient. This is the guard for real homogeneous corpora where bge-base gives unrelated long
  Chinese sentences cosine 0.5-0.63 while relevant real prompts can start at 0.392 — a pure
  threshold either injects noise or drops recall (live `memory_log`, 2026-12-16: seq 4250
  injected 3 unrelated memories; sparse positives sharing only one bigram like 「文案」 or
  「注释」 were dropped by the old coverage gate, and a 1-bigram floor later let 删掉/置的/对不
  noise back in).
  Trigger lookup uses the whole query and the surface forms it carries (`surfaceForms`) in
  `memory_trigger`. A trigger exists only when the model declared it on save or update: nothing
  is mined out of the entry's text, because an inferred form is a promise the entry never made
  ("pp/cc" answered neither "pp" nor "cc"). Each declared form is its own array item; a combined
  string such as `pp/cc` is rejected at the tool boundary. It never tokenizes: tokenizing CJK is
  what made "继续" a 1.0 match on every containing entry and injected noise on every such turn
  (live `memory_log`, 2026-11-27). A CJK sentence that is nobody's trigger therefore injects
  nothing — that is the intended trade.
- The query sent to the embedder is clipped to `EMBEDDING_QUERY_LIMIT` (450 Unicode code
  points, safe under the 512-token bge window with the 19-token Chinese query prefix); trigger
  lookup and lexical search keep the full normalized query.
- Trigger lookup is not a semantic stand-in. Without an embedder, a natural-language Chinese
  query injects nothing; only an entry whose declared triggers survive the query's surface-form
  extraction does. Do not "improve" recall by tokenizing the turn again.
- `search` keeps the lenient lexical channel (`Store.lexicalCandidates`, token index) because
  the user asked explicitly. A channel's candidate source is its index, never a recency
  window; `maxEntries` is only a page size for `list`. Measured 2026-11: sourcing lexical
  candidates from a recency window scored 0.22 recall on the 421-entry corpus because the
  entries worth retrieving are the oldest ones — the quieter twin of the kv kernel's
  newest-100 cap.
- Embedding failure degrades the vector channel silently; the trigger fallback must keep
  working without any embedder present.
