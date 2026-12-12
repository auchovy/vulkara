# Performance probes

`perf/*.probe.ts` are one-interaction measurements that print raw CDP counters, DOM facts and caller stacks. They
exist for cases the bench suites cannot run on this machine: `strobe` refuses a SoftwareGpu, and these probes need a
real window anyway. They are not benchmarks — a probe locates a cost, a bench decides whether a change moved it.

Every probe drives the e2e mock server and a production build. No transcript, message or model call reaches a
provider, so a run costs nothing.

## Run

From `packages/app`:

```sh
bun run build
bun e2e/utils/serve.ts --host 127.0.0.1 --port 63520
```

In another terminal:

```sh
bun perf/restore.probe.ts --port 63520 --label before
```

- `--port` must match the server above. Defaults differ between probes, so pass it explicitly.
- The probes launch Chrome through Playwright with `headless: false`; a real window must be able to open.
- Point them at the served build. Never attach them to the desktop app window the user is working in.
- Results are only comparable within the same machine and session: the first run pays module parse and first style.

## The mock and the fixtures

- `e2e/utils/mock-server.ts` serves sessions, pages of messages, session status and an SSE stream.
- `fixtures/large.ts` holds four simulated transcripts: `ses_drift_a` (110 turns, idle), `ses_drift_b` (80, idle),
  `ses_drift_run1` (70, running with a live tail) and `ses_drift_run2` (45, running). `messages`, `status`,
  `lastUser` and `liveAssistant` are exported for the probes.
- `fixtures/revert.ts` is the 72-turn stress transcript with a staged revert.
- `fixtures/home.ts` and `fixtures/tabs.ts` install the home rows and the open tabs.
- A running transcript stays running: `sessionStatus` marks the session busy and the probe pushes
  `session.text.delta` events into `window.__mockServerStreams[server]` for the whole leave/return window.
- Mid-transcript paging needs one interceptor. The mock answers its own `cursor_N` tokens, while the app pages with
  the cursor `encodeListCursor` builds (`base64url({ id, order, direction })`). `drift.probe.ts` registers a route
  after the mock and answers those pages from the same fixture; without it `loadAround` gets a 400, the restore
  misses, and every return lands at the end. Playwright matches the newest route first, so register after the mock
  and `route.fallback()` for everything else.

## drift.probe.ts

Leaves a transcript partway up, switches to another session, switches back, and reports whether the row the app
remembered lands where the reader left it.

| Flag | Default | Meaning |
| ---- | ------- | ------- |
| `--port` | `63520` | Served build. |
| `--label` | `drift` | Prefix on every line. |
| `--fraction` | `0.45` | Scroll position to park at, as a fraction of the transcript height. |
| `--pages` | `4` | Page-ups before parking, so the anchor sits outside the first page and the return takes the real `loadAround` path. |
| `--cv` | off | Injects `[data-answer-key]{content-visibility:auto;contain-intrinsic-size:auto <size>}`. |
| `--size` | `240` | The intrinsic estimate used with `--cv`. |
| `--only` | all | One session id. |
| `--diag` | off | Dumps the top-edge hit test, duplicate answer keys and the saved row's rects. |
| `--trace` | off | Logs the restore gate and every `scrollTop` write. |

Before it measures, the probe polls until three consecutive samples agree on scroll offset, scroll height, the top
row and the saved position. `settle=` prints those samples; a run whose settle never stabilizes is not a
measurement.

Output:

```text
<label> <session> mode=base running=false left={...} savedLeft={"key":"...","offset":99} leftRowTop=-99 finalRowTop=-99
  <label> <session> t=0 {...}
  <label> <session> drift=0.0 stale=0.0 final-key=...
```

- `drift` — the saved row's top after the return minus its top when the reader left. `0.0` is exact.
- `stale` — `leftRowTop + savedLeft.offset`. `0.0` means the app saved the row from the layout the reader actually
  saw; a non-zero value means the saved anchor already pointed somewhere else before the switch.
- `left` and the `t=` samples carry the viewport offset, height, top visual row and the restore gate state.

Reference result (four sessions, build at `76358f1822`): without `--cv`, 4/4 runs had `drift=0.0 stale=0.0`. With
`--cv --size 240`, 4/4 had a stale anchor and drift between `-8` and `-3005` px, and the total height of
`ses_drift_a` fell 45% (124386 → 67802). Row-level `content-visibility` is therefore a simulation only: it breaks
both the "the row's box is its content" invariant and the top-edge measurement the position save relies on.

## restore.probe.ts

Leaves a scrolled 72-turn session and returns, collecting CDP `RecalcStyleDuration`, `LayoutDuration`, scroll-read
counts, DOM census and, with `--trace`, per-recalculation element counts.

| Flag | Default | Meaning |
| ---- | ------- | ------- |
| `--port`, `--label`, `--runs` | `63999`, `unknown`, `3` | As above. |
| `--top` | off | Leave at the end instead of 45%, which skips the restore machine. |
| `--nohas` | off | Drops every `:has()` rule before leaving. |
| `--noready` | off | Drops the `data-markdown-ready` rules before leaving. |
| `--cv` / `--size` | off / `240` | Row-level `content-visibility:auto` and its estimate. |
| `--detach` / `--hide` | off | Leaves and returns without / with `display:none` instead of the app's dispose. |
| `--chain` | off | Prints the row's 12 ancestors. |
| `--trace` | off | CDP trace with the largest style recalculations. |

Each run prints `landed=` (scrolled, height, top row), `return-reads`, `wheel-reads`, `scrolled`, `styles=`,
`slow reads` and the trace totals. Reference: the return costs 1.85–1.99 s of `RecalcStyle` in 24–33 recalculations;
reinserting the same tree costs 0.89–0.92 s; with row-level `content-visibility` it costs 0.18 s; wheel reads stay
around 0.53 s in every variant.

## stage.probe.ts

Switches between mounted conversations and reports what the shell's session stage did with them: how many layers
exist, which one paints, whether each still holds its messages, whether a parked layer can take focus, and whether
the transcript the probe stamped before the switch came back. Files the invariants behind keeping sessions mounted:
one painted layer, no rebuild on a return, nothing painted while a non-session route is on screen, and keystrokes
in the painted conversation only (`keptDOM` is the stamp count, so `0` means the layer was rebuilt).

```sh
bun perf/stage.probe.ts --port 63520 --label stage
```

| Flag | Default | Meaning |
| ---- | ------- | ------- |
| `--port`, `--label` | `63999`, `stage` | As above. |

## undo.probe.ts

Types `/undo` into the composer key by key, presses Enter, and lets the mock's `onRevertStage` push
`session.revert.staged`. Records per-key mutations, caller stacks, selector costs and recalculation sizes.

| Flag | Default | Meaning |
| ---- | ------- | ------- |
| `--port`, `--label`, `--runs` | `63999`, `unknown`, `2` | As above. |
| `--command` | `undo` | Command typed after `/`. |
| `--plain` | off | Types `abcde` instead of a command, to separate typing from the suggestion list. |
| `--arrows` | off | Types `/` and then moves the highlight with ArrowDown. |
| `--matrix` | off | Moves the highlight once and reports the smallest listener update. |
| `--warm` | off | Types the command once before measuring. |
| `--mut` | off | Mutation counts per keystroke. |
| `--stacks` | off | Caller stacks per keystroke, by time. |
| `--hasinfo` | off | Selector inventory and sizes. |
| `--slim` | off | Removes all but the last three rows. |
| `--mute` | off | `content-visibility:hidden` on the rows. |
| `--cv` | off | Row-level `content-visibility:auto`. |
| `--trace` | off | CDP trace: hot selectors, mutation and invalidation reasons, element counts. |

## navigation.probe.ts

Reports the `navigation.bench.ts` "new session from a session" case as CDP counters and long tasks, with a median at
the end.

| Flag | Default | Meaning |
| ---- | ------- | ------- |
| `--port`, `--label`, `--runs` | `63999`, `unknown`, `3` | As above. |
| `--session` | `source` | Session to start from. |
| `--rail` | `0` | Use the rail's new-session button. |

Output per run: `wall`, `task`, `script`, `layout`, `style`, `layouts`, `styles`, the three longest long tasks, the
layout-read tally and the slowest call sites, then a `MEDIAN` line.

## sidebar-drag.probe.ts

Drags the first sidebar row down the list and reports frame gaps, long tasks, layout/style counters, rect reads and the
DOM writes that happened. It exists because the sidebar drag draws its own feedback, and a regression is invisible
until the list stutters under the pointer.

| Flag | Default | Meaning |
| ---- | ------- | ------- |
| `--port` | `63520` | Served build. |
| `--label` | `unknown` | Prefix on every line. |
| `--runs` | `3` | Contexts to measure; the last line is the median. |
| `--projects` / `--per-project` | `1` / `60` | Fixture shape; the list pages in 50 rows at a time. |
| `--moves` / `--distance` | `40` / `240` | Pointer steps and the distance travelled, in px. |
| `--step-delay` | `8` | Milliseconds between steps. |
| `--mode` | `drag` | `hover` moves over the same rows without pressing, to tell the drag from the pointer. |
| `--route` | `session` | `home` renders Home's own list, which answers for the sidebar; keep `session`. |
| `--no-anim` | off | Makes `Element.animate` a no-op, to separate a transition from the measurement. |
| `--trace` | off | Trace with the style and layout work broken down. |

Reference (51 rows, 40 moves, before this change and after): before, `Feedback` rewrote the carried row and
`OptimisticSortingPlugin` physically moved it on every pointer move, so frames ran at p95 50.5 ms with a 340 ms long
task at drag start. After, `p95 10.8–10.9 ms`, `style/move ≈ 10.7 ms`, and the drag start's longest task is about
125 ms. The frame statistics include the 200 ms after the pointer release, so read `frameMax` with the long-task list.

## scroll.probe.ts

Turns real wheel events over the sidebar's session list and reports, per frame, whether the list moved backwards, whether
a fixed row moved back down the screen, whether `scrollHeight` or a row's height changed, and which frame the app itself
stalled. It exists because "the list jitters while I scroll" has two very different causes — lost frames and lost
position — and only the trace says which one is happening.

| Flag | Default | Meaning |
| ---- | ------- | ------- |
| `--port` | `63520` | Served build. |
| `--label` | `scroll` | Prefix on every line. |
| `--count` | `500` | Sessions the mock creates. |
| `--first-page` | `0` | Rows the mock answers on the first page regardless of the requested limit; 0 keeps the server's page size. |
| `--passes` | `3` | Wheel passes. |
| `--steps` / `--delta` / `--delay` | `90` / `60` / `6` | Wheel count, pixels per step, milliseconds between steps. |
| `--pointer` | `list` | `outside` parks the pointer away from the list, `offscreen` addresses the wheel to the list while the pointer sits outside the window. |
| `--bare` | off | Only frame gaps and the offset: no hit tests or rects, so the sampler cannot dirty layout itself. |
| `--nomask` | off | Drops the scroll column's edge mask. |
| `--fadeprops` | off | Registers `--sidebar-fade-top`/`-bottom` as non-inheriting custom properties. |
| `--countio` | off | Counts `IntersectionObserver` construction. |
| `--trace` | off | Chrome trace: longest events, totals by event name, and the children of the longest one. |
| `--profile` | off | CPU profile of the wheel pass. |

Read `back`/`backPx`/`anchorBack` as lost position: a wheel that only turns down must never move the offset or a fixed row
back. Read `frameP95`/`frameMax` and `longFrames` as lost frames: `longFrames` names the app function that held the frame
and how much of it was *forced* style and layout.

Two facts about the served list worth knowing before reading a run:

- The mock answers a numeric offset cursor while the app decodes `Session.ListCursor` (base64url JSON with an anchor), so
  the first page is also the last one and the list never pages. `--first-page` makes one long page instead, which is what
  a person with a long list scrolls.
- `paging.cursor` is per `createSessionInbox()` instance while `["inbox-sessions"]` is shared by every instance that mounts,
  so only the instance that started the fetch can page. A cached query gives the sidebar no cursor at all.

Reference (2000 rows, 300 steps of 120 px, pointer over the list): `back=0 anchorBack=0`, `frameP50 10.5`, `frameP95 20.6`,
and a one-off 0.9–1.1 s frame at the first scroll, attributed to `measureFades` forcing a full-list style recalculation
(`forced ≈ 910 ms`) when it toggles `data-fade-top` and then reads `scrollHeight`.

## Adding a probe

- Copy the shape of an existing file: `prepare()` installs the mock, timeline settings, projects and tabs; then wait
  for a real row (`[data-message-id="..."]`), never a fixed timeout.
- Register route interceptors after `mockVulkaraServer` and fall back for everything else; Playwright matches the
  newest route first.
- Wait for a stable layout before sampling (three equal samples), and take the "left" snapshot you will compare
  against from the same evaluation as the state you report.
- Keep the oxlint header. These files silence the anti-slop style rules on purpose: they are diagnostic plumbing,
  not product code.

## Limits

- The mock is not the server: these numbers are renderer costs, not end-to-end latency.
- Any `--cv`, `--mute`, `--slim` or `--detach` run changes the document; treat it as an experiment, not as the
  app's behavior.
- A probe that never settles, or a mock that logs a 400 for a cursor page, invalidates the run.
