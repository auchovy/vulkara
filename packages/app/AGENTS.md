## Priorities

- Prioritise, in this order: stability, simplicity, performance.
- Visual rules for screens and components follow `docs/standard/design/` at the repository root (see Client UI in the root `AGENTS.md`). The Typography, Fonts, and Scrolling sections below are implementation-level constraints; where they conflict with the design spec, the design spec wins.
- Before changing session or timeline code, benchmark it against `origin/master` with strobe (`packages/app/perf/README.md`): `strobe bench packages/app/perf/<area>.bench.ts --base origin/master --head .`.

## Debugging

- NEVER try to restart the app, or the server process, EVER.

## Local Dev

- The primary development target is the Electron client: `bun run dev:desktop` at the repository root. Accept UI and interaction changes there; do not deliver after confirming only in the TUI or the plain Web build.
- `vulkara dev web` proxies `https://vulk.auchovy.com`, so local UI/CSS changes will not show there.
- Start the split Web services only when debugging a Web-only problem (LAN, browser compatibility, non-secure context): the backend with `bun dev serve --port 4096` at the repository root, the app with `bun dev -- --port 4444` in `packages/app`, then open `http://localhost:4444`.

## Insecure Origins (HTTP LAN)

The Web UI is served over plain HTTP on non-localhost LAN and Tailscale origins (`isSecureContext === false`). This rule applies across `app`, `ui`, `session-ui` and `gui-plugins` window code.

- Never call `crypto.randomUUID()` directly in renderer or browser code; it is `[SecureContext]`-only and throws `TypeError: crypto.randomUUID is not a function` on plain HTTP origins. Always use `uuid()` from `@vulkara/util/uuid`.
- Guard any other `[SecureContext]`-only Web API (`crypto.subtle`, `navigator.clipboard`, `navigator.serviceWorker`) with a non-secure fallback.

## SolidJS

- Always prefer `createStore` over multiple `createSignal` calls

## State Machines

This section is the single source for lifecycle state across `app`, `ui`, `session-ui`, `gui-plugins` and `desktop`. Anything that moves through phases (loading, submitting, connecting, retrying, dragging, revealing, quitting) is an explicit state machine. Precedents: `src/composer/machine.ts`, `src/session/requests/auto-approve-machine.ts`, `packages/desktop/src/main/deep-links/machine.ts`, `packages/gui-plugins/src/terminal/machine.ts`, `packages/ui/src/hooks/list-machine.ts`.

- Model the lifecycle as one discriminated union (`type` or `status` tag) in its own module next to the feature (`machine.ts`, or `<feature>-machine.ts` when the folder already has one). It is the single source of truth: no booleans, nullable "in-flight" fields, `WeakSet`s, generation counters or closure variables beside it that also encode the phase. Data that exists only in a phase lives inside that phase's variant.
- Write one pure `transition(state, event)` over a closed event union that returns the next state, or `{ state, effects }`. No I/O, timers, signals, `await` or `Date.now()` inside it. An event that does not apply to the current state returns the same state object, so it is visible in the code and writes no signal.
- Keep only phases the user can observe. Merge phases nothing distinguishes, and model a variation as a field, not a new variant (for example a `gesture` field instead of one variant per input device). Fewer, real variants beat a faithful copy of every step.
- Derive the UI with pure selectors or a `view(state)`: disabled, busy, spinner, error text, which panel or tab shows. Components read selectors; they never branch on side flags or re-check the phase themselves. In the main process, every consumer (quit handlers, menus, IPC) branches only on selectors of the machine.
- Run async work in a thin driver at the edge. The driver turns effects into calls, dispatches the results back as events, and owns timers and abort controllers. Tie its cleanup to the owner's lifetime (`onCleanup`, `ctx.onCleanup`), and dispatch a `disposed` event rather than keeping a disposed flag.
- Reject stale results inside the machine. Carry an attempt id in the state variant and in each result event, and ignore a result whose id is not current. A machine that only moves forward can match on the phase instead; each timeout event names its phase.
- Claim work synchronously. Leave `idle` in the same event that starts the work, before the first `await` (image resolution, a request, a dynamic import). A guard checked before an `await` and set after it lets a second Enter, click or retry through.
- Every async path ends in a state. A failure, timeout or cancel is a transition, never a log line or a silent `return`. Give a request that can hang a bounded fallback (a reveal timeout, a phase timeout) so the UI cannot stay hidden, disabled or "Loading" forever.
- A result that arrives late can still have side effects. When the user went back but the server already saved the change (a key, a credential), keep the state and emit only the refresh effect. When a timeout cuts a batch short, report the real outcome of the parts that finished and time out only the rest.
- Serialize operations that touch the same data through one queue in the machine (`active` plus `pending`), including actions that look independent (steer, remove, reorder, undo). A side path that skips the queue can resurrect what another operation removed.
- On an identity change (another session, server, window or credential), move to a new target with a new attempt instead of carrying the previous target's error, controller or result forward.
- On hot paths (scroll, pointer, resize, streaming), keep the machine allocation-free: return the same object when nothing changes, reuse event objects, and keep frozen singleton states. Benchmark with strobe as the Priorities section requires. Shared or frozen singleton states are safe only in signals and plain variables. Solid store writes (`setStore(path, obj)`, `reconcile`) merge into the object already in the store, so state written into a store never shares an object between two entries or with a module constant: replace it whole (`produce` replacement, or a signal), or build fresh objects with a factory (`createFileTreeState()`), and test through the real store with two entries.
- Test the pure transition. Replay the bug's event sequence as a regression that fails on the old logic, then cover stale attempts and every exit (success, failure, timeout, cancel, dispose). Build events the way production builds them (through the real decoder, without fields the wire never carries), or the test passes on routes production never takes. These tests need no DOM, timers or mocks.
- Name new driver inputs so they cannot collide with existing ones (`appState`, not a second `state`), and wire Solid reads of machine state into `<Match>` and `<Show>` with keyed matches or memos so a branch never reads a value another branch already narrowed.

## Suspense

A flash, a blanked area, a dialog that resizes or a reset scroll on first open almost always means a read entered Suspense. Do not ship UI that reads async data without the guard below.

- Reading `resource()` suspends while it loads. So does `resource.latest` until the resource has resolved once: before the first value, `latest` behaves like a plain read. `resource.loading` and `resource.state` never suspend.
- Guard every render-time read on state, and show the data you already have until then:

  ```ts
  const loaded = () => resource.state === "ready" || resource.state === "refreshing"
  const items = () => (loaded() ? resource.latest : cached) ?? []
  ```

  Precedent: `src/new-session/workspace/controller.ts` (`worktreesLoaded`).

- When the source can change (a drilled project, a selected session), include its key in the fetched value and use the result only when the key matches. Otherwise `latest` shows the previous key's data while the next loads.
- A `<Suspense>` boundary only chooses what blanks; it does not prevent the suspension. Without a local boundary, the nearest one is often a whole dialog or route.
- Suspend only on purpose, on first load, with a comment that says why.

## UI Components and Styles

- Every control on screen is a component from `@vulkara/ui`. Before writing markup for a button, input, dialog, menu, tooltip, segmented switch, badge or toggle, find the existing component; `packages/ui/AGENTS.md` lists where each one lives and what each group owns.
- An app file does not define its own base control. A local `<div class="…">` with several `<button>`s standing in for a segmented switch, a local confirmation footer alert, or a local input shell is a bug, not a variant: extend the shared component instead.
- Visual rules come from `docs/design-language.md`, which outranks local judgement. Colours, radii, spacing, type and motion in this package use the semantic tokens and the `patterns/` rules, never literals.
- This package styles layout and page-specific composition. Anything re-used by a second screen moves into `packages/ui` with a story, not into a shared app CSS file.
- Do not import across packages' sources (`@vulkara/ui/src/…`, `@vulkara/session-ui/src/…`) or re-export a UI component from `app`.

## Typography

- Use `--line-height-compact` (`20px`) for `13px` compact UI text and `--line-height-base` (`22px`) for body text.
- Do not use `leading-none`, `line-height: 1`, or a `13px` line height for normal text. Descenders clip inside truncation and overflow containers.
- Keep control and row heights explicit. Fix font metrics directly rather than using transforms, negative margins, or clip-padding compensation.

## Fonts

Users choose three fonts in Settings > Appearance. Every surface uses one of these roles. This section is the single source for font rules across `app`, `ui`, `session-ui`, `gui-plugins` and `desktop`.

**Fonts have one source.** `@vulkara/ui/font` (`<Font ui code terminal />`) is the only place a chosen family is applied: it writes the three CSS variables below on first render and on every settings change. The role stacks are declared once, in `packages/ui/src/styles/tokens/theme.css`, as `--font-family-sans-default`, `--font-family-mono-default` and `--font-family-terminal-default`; `--font-family-sans|mono|terminal` alias them, and `<Font>` only puts the stored family in front of the role's list. Never declare a family list anywhere else — no second stack in TypeScript, no local `font-family` literal or fallback in a component's CSS. A surface reads a variable. `--font-family-serif` is the knowledge desk's reading stack; it is a surface stack, not a user role, so `<Font>` never prepends a choice to it.

| Role          | Use for                                                                   | Use                                                                                                   |
| ------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| UI font       | Prose, labels, titles, controls                                           | Inherit, or `var(--font-family-sans)`, `var(--v2-font-family-sans)`, `font-sans`                      |
| Code font     | Shell commands, fenced code, paths shown as code, diffs, logs, tool input | `var(--font-family-mono)`, `var(--v2-font-family-code)`, `font-mono`, or a `<code>` / `<pre>` element |
| Terminal font | Terminal output only                                                      | `appearance.font("mono")` from the GUI plugin SDK                                                     |

- Each font row in Settings › Appearance is a searchable picker over the families installed on the machine: `systemFontFamilies` in `src/runtime/platform/fonts.ts` reads them from `platform.listSystemFonts` (desktop: Chromium's Local Font Access API, which the main grants to renderer windows with the `local-fonts` permission in `packages/desktop/src/main/windows/security.ts`; web: the same API directly, or nothing when it is unavailable). Its first row is always Default, which stores nothing and resolves to the role's built-in stack. When the list is empty, the picker shows Default plus the stored family, which stays listed so it can still be replaced. `normalizeFontFamily` in `@vulkara/ui/font` sanitizes any stored value before it is embedded in inline CSS.
- Inline code inside Markdown prose is code: chips, link labels and URL chips keep the code font so they read as literals, not prose (6c7aabc99a); plain text links use the UI font. Fenced code, shell commands and tool output keep the code font.
- Never write a literal family (`Consolas`, `monospace`, `system-ui`) in production CSS, classes, inline styles, canvas `font` strings or widget options. A literal ignores the user's setting.
- The app ships no font file: `packages/app/src/index.css` has no `@font-face` and must not gain one, and no font package belongs in a dependency list. Every UI face comes from the system. Functional assets outside the UI roles — the Office previews' `.ttf` set in `packages/gui-plugins/src/microsoft-office` and KaTeX's math faces — are the only bundled fonts, tied to documents that carry their own typography.
- `packages/ui/src/styles/tokens/theme.css` owns the three role stacks: UI `--font-family-sans-default` is `"PingFang SC", "Noto Sans SC", "Microsoft YaHei", serif` (macOS renders PingFang SC, Linux Noto Sans SC, and `Microsoft YaHei` before the generic keeps Windows' default UI off SimSun), so a stored Latin-only family still lands on a sans CJK face; code `--font-family-mono-default` is `Menlo, "SF Mono", "JetBrains Mono", "Fira Code", Consolas, "Liberation Mono", Courier, "PingFang SC", "Microsoft YaHei"` (no bare `monospace` tail, so Windows CJK never falls back to SimSun); terminal `--font-family-terminal-default` is `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` (xterm draws fixed cells itself, so a bare `monospace` tail is safe there). `<Font>` composes a stored family with the role's stack this way; a stored `system-ui` — the retired picker's "System" sentinel — still means the role's default stack. The interface's default weight is `--font-weight-ui`, which aliases `--font-weight-regular` (`400`) and is set once on `html` in `packages/ui/src/styles/base.css`; the interface therefore uses the system CJK face's own Regular, and `--font-weight-medium` (`500`) is the face a surface names when it wants emphasis. A literal `font-weight` in a component is a second configuration point: read the token. In a class list a weight is `font-regular`, `font-medium` or `font-bold` — never `font-[400]`, `[font-weight:440]` or a numeric inline style. Text keeps macOS's subpixel antialiasing and font smoothing, switched on once on `:root` in `base.css`; do not override `-webkit-font-smoothing` per surface, and do not set a weight on `body` from an entry HTML or a component.
- Show shell commands with the timeline shell metrics: code font, `13px`, weight `400`, `-0.04px` letter spacing. Do not invent another size for the same content.
- Prefer weight tokens (`font-medium`, `var(--font-weight-medium)`) over literal weights. Mono at `600` or more renders the bold face, so reserve it for real emphasis.
- Do not read font settings directly. `src/settings/model.tsx` writes them to the CSS variables above, and the plugin host passes the terminal font through `appearance.font`.

## Loading Indicators

This section is the single source for loading indicators across `app`, `ui`, `session-ui`, `gui-plugins` and `desktop`.

- The dot-matrix `Spinner` (`@vulkara/ui/spinner`, and `SessionProgressIndicatorV2` and `ActivityRing`, which render it) means the AI is working: a running session, turn, subagent or tool call. Use it only for those states.
- Every other loading state uses `Loader` (`@vulkara/ui/loader`): page, pane and file loads, browser reload, search, connecting, authenticating, sending, installing. Use a purpose-built indicator only when the state has one, such as the titlebar update ring.
- Choose the indicator at each call site. Never restyle a shared indicator (`Loader`, `ActivityRing`, `Spinner`) to look like another one; that silently changes every caller.

## Scrolling

This section is the single source for scroll containers across `app`, `ui`, `session-ui`, `gui-plugins` and `desktop`.

- Pages, panels and documents scroll with a plain element: `overflow-y-auto` (or `overflow-x-auto`, `overflow-auto`) plus `min-h-0` or a max height. `packages/ui/src/styles/scrollbar.css` gives every native scrollbar the shared thumb. Do not add `ScrollView` to fix how a scrollbar looks.
- Menus, popovers, dropdowns and the result lists in pickers and dialogs scroll with `MenuScroll` (`@vulkara/ui/menu-scroll`). A native scrollbar there takes 8px, more than the rows' 4-6px inset, so the end inset grows whenever the list overflows. `MenuScroll` hides the native scrollbar on pointer devices and draws the shared thumb over the rows; touch devices and high-contrast modes keep the native one.
  - Put the list's padding on the viewport (`viewportClass`), not on the menu surface, so rows scroll to the edge under the thumb.
  - Use `viewportRef` for scroll-into-view and keyboard reveal. Style a grid of rows through `[data-slot="menu-scroll-content"]`, the element that holds them.
- Mark each scroll container with `data-scrollable`. Nested-scroll handling (the timeline, Home, `createAutoScroll`) uses it to let the inner container scroll first. `MenuScroll` marks its viewport itself.
- Use one element when it both sizes and scrolls. Add an outer wrapper only for something that must stay put while the content scrolls, such as `::before` and `::after` edge fades: the wrapper is `relative flex flex-col min-h-0` and owns the fades, and the inner element is `min-h-0 flex-1 overflow-y-auto`.
- A native scrollbar takes 8px from layout while the content overflows. Where text would visibly rewrap at that moment (the composer, text fields), add `scrollbar-gutter: stable` and subtract `var(--scrollbar-size, 0px)` from the end padding. Do not do this in a menu or list; use `MenuScroll`.
- A ref runs before the element's children render and before it is in the document. Restore a scroll position from `onMount` or a frame later, not in the ref.
- `ScrollView` (`@vulkara/ui/scroll-view`) is only for the session timeline and Home, which draw the thumb in an external track (`thumbContainer`) and, in the timeline, correct it for virtualized rows. Use it again only for one of those needs, and not for menus.
- Never set `scrollbar-width: thin`, `scrollbar-width: auto` or `scrollbar-color`. Chromium then ignores the shared style and draws the native Windows scrollbar. Hide a scrollbar only with `no-scrollbar` or `scrollbar-width: none`.

## Localization

- NEVER hardcode user-visible English strings in production code. ALWAYS use an i18n key for visible copy, placeholders, accessible labels, tooltips, menus, dialogs, toasts, empty states, and displayed errors.
- Chinese is the first language of the client UI. Feature work writes the Simplified Chinese copy in `zh.ts` together with each new key; `en.ts` stays the typed key source and the runtime fallback. Every other locale lands separately after language review.
- Render count-sensitive copy only through `language.plural(baseKey, count, params)`. Never select or pass `.zero`, `.one`, `.two`, `.few`, `.many`, or `.other` variants to `language.t(...)`.
- When migrating existing copy to i18n, preserve the English text byte-for-byte unless the task explicitly requests a copy change.
- NEVER change existing English text or English keys to facilitate translation. English is intentional, designer-written source copy; adapt locale-specific translations and i18n mechanics around it.
- Keep locale complexity behind the shared typed i18n APIs. Feature and component code should use `language.t(...)` for ordinary copy and `language.plural(baseKey, count, params)` for count-sensitive copy. It must not inspect the locale, call `Intl.PluralRules`, construct or select plural-category keys such as `.one` or `.other`, or branch on locale-specific grammar.
- Do not compose translated count phrases or sentence fragments in feature components. Add a focused language-context operation that owns plural selection and composition when one UI concept needs coordinated keys.
- Prefer complete translated phrases. Do not concatenate grammatical fragments or make call sites assemble sentences. Keep placeholders to irreducible dynamic values such as names, paths, and counts.
- If a translation cannot be expressed by the current API, deepen the shared language/UI i18n module so one typed call owns locale selection, plural resolution, fallback, and interpolation. Do not leak that machinery into product code.
- Do not translate from model knowledge alone. Verify terminology and grammar with Unicode CLDR locale/plural data, Microsoft Localization Style Guides and terminology, Apple localization/style guidance and localized platform UI, Mozilla localization style guides, Mozilla Pontoon, and the Firefox localization corpus at `github.com/mozilla-l10n/firefox-l10n`.
- For developer-facing terminology, prefer the words already used by the target language's developer community over literal dictionary translations. Cross-check maintained localized developer products such as Firefox, KDE, and VS Code; use at least two independent corpora when they are available. If established practice keeps an English loanword or acronym, keep it rather than inventing a translation.
- Translate complete UI phrases in context. A glossary hit is evidence, not permission to translate word-by-word. Check terse labels such as session, prompt, agent, model, fork, shell, terminal, workspace, and worktree in the same grammatical role before choosing a term.
- Before a locale is ready, audit recurring concepts for one consistent translation and review every value that still equals English. Classify retained English as a product name, provider/tool name, URL, code token, keyboard legend, acronym, asset name, or established borrowing; translate unexplained leftovers.
- In translation review notes, name the corpora used and call out uncertain or region-specific terminology so native speakers can focus review where it matters.
- Also use the relevant language authority or official dictionary for the locale (for example RAE/Fundéu, FranceTerme, Duden, TDK, Kotus/Kielitoimiston sanakirja, Språkrådet/Bokmålsordboka, Rada Języka Polskiego/PWN, the Russian and Arabic language academies, the Ukrainian Orthography, Taiwan MOE dictionaries, or the Royal Society of Thailand). Treat the English dictionary as the semantic source of truth and preserve placeholders, code identifiers, product names, and keyboard labels.

## Tests

A test must pay for its upkeep. Before adding one, answer three questions: which observable contract does it protect, which credible regression makes it fail, and why does no existing test already catch that regression. If any answer is missing, do not add the test.

- One contract, one owner. Test each behavior once, at the strongest boundary that observes it: the area's e2e keeper suite, or the owning module's unit test. Extend an existing table or keeper case before creating a file.
- Do not unit-test what an e2e keeper already proves, what a dependency does (for example `@pierre/trees`), config that passes values through, or source text (import or string greps). Source text is fair game only when that text is the contract, such as a persisted key.
- Never add production seams for tests: no test-only exports, parameters such as `now`, `delay` or `budget`, flags, globals, or `data-*` attributes. Control time with `setSystemTime` from `bun:test` and drive the real entry point.
- A test must be able to fail. Do not assert values the code under test produced, mock the behavior you assert, use soft assertions for the order the test guards, or leave `rejects`/`resolves` un-awaited. A regression test must fail on the code before the fix.
- Do not repeat a case per theme, text direction, viewport or channel. Use one table, and only when the behavior differs.
- When you delete or move coverage, name the test that still proves the contract. When you move a contract, mutate its owner once and confirm the new test fails.
- A contract proven by a `packages/session-ui/component-tests` test does not also get an app e2e copy.

## Performance probes

`perf/*.probe.ts` measure one interaction with Playwright and the CDP performance counters, for cases `strobe` cannot run on this machine (it refuses a SoftwareGpu). They print raw counters instead of a verdict: use them to locate a cost, and keep the bench suites for numbers a change has to move. No probe calls a provider; every transcript comes from the e2e mock server. Full flags, output lines and reference measurements: `perf/PROBES.md`.

```sh
bun run build                                  # in packages/app
bun e2e/utils/serve.ts --host 127.0.0.1 --port 63520 &
bun perf/restore.probe.ts --port 63520 --label before
```

`--port` must match the server, and the probes open a real Chrome window (`headless: false`). The mock server answers its own `cursor_N` pages; a probe that restores mid-transcript also answers the app's `encodeListCursor` pages, because otherwise `loadAround` gets a 400 and the restore falls through to the end.

| Probe | Reports |
| ----- | ------- |
| `drift.probe.ts` | Leaves each simulated transcript partway up, switches away and back, and reports where the saved row lands (`--cv` adds row-level `content-visibility:auto`, `--size` sets its estimate; `--fraction`, `--pages` and `--only` control the parked position and scope). |
| `restore.probe.ts` | Style and layout recalculation, scroll reads and task time while leaving and returning to a scrolled session; `--cv`, `--detach`, `--hide`, `--nohas`, `--noready` and `--trace` isolate one candidate cost. |
| `stage.probe.ts` | Which session layers are mounted, which one paints, whether a parked layer keeps its DOM and refuses focus, and what a non-session route does to them. |
| `undo.probe.ts` | The composer path of `/undo` on the 72-turn stress transcript, keystroke by keystroke; `--matrix`, `--warm`, `--cv`, `--mut` and `--trace` narrow the cost. |
| `navigation.probe.ts` | The `navigation.bench.ts` "new session from a session" case as counters and long tasks. |

`perf/fixtures/large.ts` holds four simulated transcripts (two idle, two mid-stream) and `perf/fixtures/revert.ts` the stress transcript with a staged revert; both are mock-only and cost no tokens. `--trace` adds gate and scroll-write detail, and `drift.probe.ts --diag` dumps the top-edge hit test, duplicate answer keys and the saved row's rect.

These files are diagnostic plumbing, not product code: each silences the anti-slop style rules at the top for that reason instead of copying product style.

## Tool Calling

- ALWAYS USE PARALLEL TOOLS WHEN APPLICABLE.

## Browser Automation

Open web pages in the system Chrome, not inside an agent window: `open -a "Google Chrome" <url>`. For scripted checks against the running desktop app, attach Playwright over CDP with `noDefaults: true` (see Live Desktop Diagnostics in the root `AGENTS.md`). The `agent-browser` CLI is not installed in this fork; do not write instructions or scripts that assume it.
