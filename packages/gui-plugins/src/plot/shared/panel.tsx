// PMT ISSUE [261225]: the editable expression workspace shared by the `plot2d` and `plot3d` code blocks. Both
// engines parse the same LaTeX statement syntax, so the draft persistence, expression rows, parameter sliders,
// error readouts, panel resizer, full screen target and palette live here once; each block only contributes its
// row description and graph pane.
// PMT ISSUE [261225]: restoring persisted slider overrides and observing the host colour scheme are side effects, so
// the shared workspace needs createEffect and the restricted-import escape hatch.
// PMT ISSUE [261225]: Index keeps each slider's range input mounted while only the value changes; For rebuilt the
// control on every slider tick because buildRowView returns fresh RowSlider objects, which broke pointer dragging.
// oxlint-disable-next-line no-restricted-imports -- draft hydration must subscribe to the persisted store signal.
import { batch, createEffect, createMemo, createSignal, For, Index, onCleanup, onMount, Show, type Accessor, type JSX } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { Match } from "effect"
import type { Params, Storage } from "@vulkara/vkx/gui"
import { Icon } from "@vulkara/ui/icon"
import { IconButton } from "@vulkara/ui/icon-button"
import katex from "katex"
import type { ExpressionError, Expr } from "../core/expr"
import { latexName, parseExpression, serializeExpr } from "../core/latex"
// PMT ISSUE [261225]: the parameter range editor rewrites a row's trailing `[min, max, step]`, so it reads the
// existing range through extractRange.
import { extractRange, formatValue, splitStatements, type Range } from "../core/syntax"
import { openDraft } from "../plot2d/draft"
import { SERIES_COUNT, readPalette, type PlotPalette } from "./palette"
// PMT ISSUE [261228]: every parameter slider can loop through its range as its own timeline.
import { advanceTime, TIMELINE_SPEEDS } from "./timeline"

const MIN_PANEL_WIDTH = 160

const MAX_PANEL_RATIO = 0.6

export type Translate = (key: string, params?: Params) => string

export interface PlotBlockProps {
  // PMT ISSUE [261225]: host block identity, part of the draft key so same-source blocks stay independent.
  readonly blockId: string
  readonly code: string
  readonly sessionKey: string | undefined
  readonly storage: Storage
  readonly t: Translate
}

export type PanelError =
  | ({ readonly line: number } & ExpressionError)
  | { readonly line: number; readonly kind: "assignment" }
  | { readonly line: number; readonly kind: "reserved"; readonly name: string }
  | { readonly line: number; readonly kind: "range" }
  | { readonly line: number; readonly kind: "cycle"; readonly name: string }
  | { readonly line: number; readonly kind: "value" }
  | { readonly line: number; readonly kind: "point" }
  // PMT ISSUE [261228]: a malformed trailing `{...}` restriction on a 3D surface.
  | { readonly line: number; readonly kind: "restriction" }

export type PanelParameter = {
  readonly name: string
  readonly value: number
  readonly line: number
  readonly min: number
  readonly max: number
  readonly step: number
}

// PMT ISSUE [261225]: the shared workspace only needs the parsed pieces it edits and reads back; both engines'
// document types satisfy this shape structurally.
export type PanelDocument = {
  readonly parameters: readonly PanelParameter[]
  readonly definitions: ReadonlyMap<string, { readonly line: number }>
  readonly errors: readonly PanelError[]
}

export type RowSwatch = { readonly kind: "line" | "point"; readonly series: number }

export type RowSlider = {
  readonly name: string
  readonly value: number
  readonly min: number
  readonly max: number
  readonly step: number
}

export type RowView = {
  readonly swatch?: RowSwatch
  readonly sliders: readonly RowSlider[]
  readonly readouts: readonly string[]
  readonly errors: readonly PanelError[]
}

type PlotItem = { readonly id: string; readonly latex: string }

export type GraphApi<T extends PanelDocument, E> = {
  readonly document: Accessor<T>
  readonly environment: Accessor<E>
  readonly resolved: Accessor<ReadonlyMap<string, number>>
  readonly overrides: Accessor<ReadonlyMap<string, number>>
  // PMT ISSUE [261225]: one-based rows hidden by their eye button, so both graph panes skip those curves or surfaces.
  readonly hidden: Accessor<ReadonlySet<number>>
  readonly palette: Accessor<PlotPalette | undefined>
  readonly theme: Accessor<number>
  readonly fullscreen: Accessor<boolean>
  readonly toggleFullscreen: () => void
  // PMT ISSUE [261225]: 2D point drags update parameter overrides and rewrite a row; these setters let the graph
  // pane commit those edits through the shared draft without owning a second copy of the document state.
  readonly valueOf: (name: string) => number | undefined
  readonly setValue: (name: string, value: number) => void
  readonly rewriteRow: (line: number, expr: Expr) => boolean
  readonly persistDocument: () => void
}

export type PlotWorkspaceProps<T extends PanelDocument, E> = {
  readonly blockId: string
  readonly code: string
  readonly sessionKey: string | undefined
  readonly storage: Storage
  readonly t: Translate
  readonly parse: (source: string) => T
  readonly createEnvironment: (document: T, overrides: ReadonlyMap<string, number>) => E
  readonly resolveParameters: (document: T, overrides: ReadonlyMap<string, number>) => ReadonlyMap<string, number>
  readonly describeRow: (
    document: T,
    line: number,
    environment: E,
    resolved: ReadonlyMap<string, number>,
  ) => RowView
  readonly graph: (api: GraphApi<T, E>) => JSX.Element
}

// PMT ISSUE [261228]: the source text uses function-call spelling (`sqrt(...)`, `abs(...)`), but display must use
// the LaTeX forms the serializer produces: roots, fractions, absolute bars and operator commands. Re-serialize the
// parsed AST so parser spelling and rendered spelling can never drift apart. Extract the right-hand side by finding
// the first `=` outside delimiters; an unparsable row keeps its source so its error still matches what was typed.
function toDisplayLatex(latex: string): string {
  let equals = -1
  let braces = 0
  let parens = 0

  for (let index = 0; index < latex.length && equals === -1; index++) {
    const char = latex[index] ?? ""

    if (char === "\\") {
      index++

      if (/[A-Za-z]/.test(latex[index] ?? "")) {
        while (index + 1 < latex.length && /[A-Za-z]/.test(latex[index + 1] ?? "")) index++
      }

      continue
    }

    if (char === "{") braces++
    else if (char === "}") braces = Math.max(0, braces - 1)
    else if (char === "(") parens++
    else if (char === ")") parens = Math.max(0, parens - 1)
    else if (char === "=" && braces === 0 && parens === 0) equals = index
  }

  const lhs = equals === -1 ? "" : latex.slice(0, equals).trim()
  const rhs = (equals === -1 ? latex : latex.slice(equals + 1)).trim()
  const range = extractRange(rhs)
  const parsed = parseExpression(range.kind === "range" ? range.source : rhs)

  if (!("expr" in parsed)) return latex
  const rendered = serializeExpr(parsed.expr)

  return equals === -1 ? rendered : `${lhs} = ${rendered}`
}

// PMT ISSUE [261225]: derived readouts, parameter sliders and row errors follow the same line-based rules for both
// engines, so callers only add their own swatch and point-coordinate readout.
export function buildRowView(
  document: PanelDocument,
  line: number,
  resolved: ReadonlyMap<string, number>,
  extra: { readonly swatch?: RowSwatch; readonly readouts?: readonly string[] } = {},
): RowView {
  const sliders = document.parameters.flatMap((param) =>
    param.line === line
      ? [{ name: param.name, value: resolved.get(param.name) ?? param.value, min: param.min, max: param.max, step: param.step }]
      : [],
  )

  // PMT ISSUE [261228]: parameters and derived definitions are listed below the formula line instead of being
  // pushed onto a second line under it; the slider row already shows the parameter name and value, and a derived
  // definition reads out as `<name> = <value>` beside any point coordinates.
  const derived = [...document.definitions.entries()].flatMap(([name, definition]) =>
    definition.line === line && !document.parameters.some((param) => param.name === name)
      ? [`${name} = ${formatValue(resolved.get(name) ?? Number.NaN)}`]
      : [],
  )

  return {
    swatch: extra.swatch,
    sliders,
    readouts: [...derived, ...(extra.readouts ?? [])],
    errors: document.errors.filter((error) => error.line === line),
  }
}

export function PlotWorkspace<T extends PanelDocument, E>(props: PlotWorkspaceProps<T, E>) {
  let host: HTMLDivElement | undefined
  let panel: HTMLDivElement | undefined
  let cachedPalette: PlotPalette | undefined
  const [fullscreen, setFullscreen] = createSignal(false)
  // PMT ISSUE [261225]: copying can fail when neither clipboard path works, so the button reports both outcomes.
  const [copyStatus, setCopyStatus] = createSignal<"idle" | "copied" | "failed">("idle")
  // PMT ISSUE [261225]: undefined keeps the CSS default width (240px, or 320px in full screen).
  const [panelWidth, setPanelWidth] = createSignal<number | undefined>(undefined)
  // PMT ISSUE [261225]: bumping this signal rebuilds the graph with the new palette when the colour scheme changes.
  const [theme, setTheme] = createSignal(0)
  // PMT ISSUE [261225]: hidden rows live by item id, so editing or reordering rows keeps each eye toggle attached to
  // its formula; persistence maps ids back to one-based row numbers.
  const [hiddenIds, setHiddenIds] = createSignal<ReadonlySet<string>>(new Set())
  // PMT ISSUE [261225]: the open range editor lives by parameter name here rather than in ParameterSlider, because
  // rewriting a row replaces its item object and remounts the row.
  const [rangeName, setRangeName] = createSignal<string | undefined>(undefined)
  // PMT ISSUE [261228]: parameters playing on their own timeline; a Set lets several parameters animate at once.
  const [playing, setPlaying] = createSignal<ReadonlySet<string>>(new Set())
  // PMT ISSUE [261228]: playback speed is shared by every playing parameter and cycled from the panel toolbar.
  const [speedIndex, setSpeedIndex] = createSignal(TIMELINE_SPEEDS.findIndex((speed) => speed === 1))

  // PMT ISSUE [261225]: code block props are read-only; edits go to a local draft keyed by session, block and source.
  const draft = openDraft(props.storage, props.code, props.sessionKey, props.blockId)
  let sequence = 0
  const nextId = () => `item-${++sequence}`

  // PMT ISSUE [261225]: initial rows come from the block source, one item per statement.
  const sourceItems: readonly PlotItem[] = splitStatements(props.code).map((entry, index) => ({
    id: `source-${index}`,
    latex: entry.text,
  }))

  const [edited, setEdited] = createSignal<readonly PlotItem[] | undefined>(undefined)
  const [editing, setEditing] = createSignal<{ readonly id: string; readonly text: string } | undefined>(undefined)
  // PMT ISSUE [261225]: the empty row at the end of the list is a standing input slot, as in Desmos.
  const newRowId = "plot:new-row"

  // PMT ISSUE [261225]: the saved draft wins once storage loads, while local edits stay in `edited`.
  const stored = createMemo<readonly PlotItem[] | undefined>(
    () => {
      const items = draft.value?.items

      if (!items || items.length === 0) return undefined

      // PMT ISSUE [261228]: while the persisted rows still match the block source, keep returning undefined so
      // `items()` stays on the stable source rows. Otherwise the first slider write swapped in freshly mapped draft
      // rows and rebuilt the whole list, tearing down the slider mid-drag and hitching the first drag.
      const sameRows =
        items.length === sourceItems.length && items.every((item, index) => item.latex === sourceItems[index]?.latex)

      if (sameRows) return undefined

      return items.map((item, index) => ({ id: `draft-${index}`, latex: item.latex }))
    },
    undefined,
    {
      // PMT ISSUE [261225]: slider overrides rewrite the draft too; keep the same rows when only values changed, so the
      // expression list does not remount on every slider tick.
      equals: (previous, next) =>
        previous === next ||
        (previous !== undefined &&
          next !== undefined &&
          previous.length === next.length &&
          previous.every((item, index) => item.id === next[index]?.id && item.latex === next[index]?.latex)),
    },
  )

  // PMT ISSUE [261225]: user edits win while the draft loads; otherwise the saved draft wins over the block source.
  const items = () => edited() ?? stored() ?? sourceItems

  // PMT ISSUE [261225]: named `source`, not `document`: a local `document` would shadow the browser's for full screen.
  const source = createMemo(() => items().map((item) => item.latex).join("\n"))
  const parsed = createMemo(() => props.parse(source()))

  const [values, setValues] = createStore<Record<string, number>>({})

  // PMT ISSUE [261225]: restore persisted slider overrides once storage loads; a value changed locally before that wins.
  let hydrated = false

  createEffect(() => {
    const saved = draft.value

    if (hydrated || !saved) return
    hydrated = true

    for (const [name, value] of Object.entries(saved.values)) {
      if (values[name] === undefined) setValues(name, value)
    }

    // PMT ISSUE [261225]: map the persisted hidden row numbers onto this draft's item ids once storage loads.
    const entries = items()

    const restored = saved.hidden.flatMap((line) => {
      const entry = entries[line - 1]

      return entry ? [entry.id] : []
    })

    if (restored.length > 0) setHiddenIds(new Set(restored))
  })

  // PMT ISSUE [261225]: the engines address rows by one-based line number, so translate the id set for draw filters.
  const hiddenLines = createMemo<ReadonlySet<number>>(() => {
    const ids = hiddenIds()
    const entries = items()

    return new Set(entries.flatMap((item, index) => (ids.has(item.id) ? [index + 1] : [])))
  })

  // PMT ISSUE [261225]: hiding a row only skips drawing its curve, surface or point; its parameters and functions
  // stay defined so other rows keep working.
  const toggleHidden = (item: PlotItem) => {
    const next = new Set(hiddenIds())

    if (next.has(item.id)) next.delete(item.id)
    else next.add(item.id)
    setHiddenIds(next)

    const entries = items()

    draft.set({
      items: entries.map((entry) => ({ latex: entry.latex })),
      values: { ...values },
      hidden: entries.flatMap((entry, index) => (next.has(entry.id) ? [index + 1] : [])),
    })
  }

  // PMT ISSUE [261225]: only slider overrides for parameters the current source still defines take effect.
  const overrides = createMemo<ReadonlyMap<string, number>>(() => {
    const map = new Map<string, number>()

    for (const param of parsed().parameters) {
      const value = values[param.name]

      if (value !== undefined) map.set(param.name, value)
    }

    return map
  })

  // PMT ISSUE [261225]: graph drawing and readouts share one resolver built from the current document and sliders.
  const environment = createMemo(() => props.createEnvironment(parsed(), overrides()))
  const resolved = createMemo(() => props.resolveParameters(parsed(), overrides()))

  // PMT ISSUE [261225]: an edit that changes a parameter's definition line drops its stale override so the new text
  // wins; an untouched definition keeps the newer slider or dragged value.
  const pruneOverrides = (next: readonly PlotItem[]) => {
    const rows = (entries: readonly PlotItem[], document: T) =>
      new Map(
        document.parameters.flatMap((param) => {
          const row = entries[param.line - 1]

          return row ? [[param.name, row.latex] as const] : []
        }),
      )

    const before = rows(items(), parsed())

    const after = rows(
      next,
      props.parse(next.map((item) => item.latex).join("\n")),
    )

    return Object.fromEntries(Object.entries(values).filter(([name]) => before.get(name) === after.get(name)))
  }

  // PMT ISSUE [261225]: expressions and slider overrides persist together; `prune` is for expression edits, while
  // slider and point writes keep every current override.
  const persist = (next: readonly PlotItem[], prune = false) => {
    const nextValues = prune ? pruneOverrides(next) : { ...values }

    if (prune) setValues(reconcile(nextValues))

    // PMT ISSUE [261228]: editing or deleting rows stops playback so a removed parameter can never resume later.
    if (prune && playing().size > 0) setPlaying(new Set<string>())

    setEdited(next)
    // PMT ISSUE [261225]: expression edits persist alongside the current hidden rows of the surviving item ids.
    draft.set({
      items: next.map((item) => ({ latex: item.latex })),
      values: nextValues,
      hidden: next.flatMap((item, index) => (hiddenIds().has(item.id) ? [index + 1] : [])),
    })
  }

  const persistValues = () => {
    // PMT ISSUE [261228]: one writer for slider overrides and timeline pauses, keeping the draft shape identical.
    draft.set({
      items: items().map((item) => ({ latex: item.latex })),
      values: { ...values },
      hidden: [...hiddenLines()],
    })
  }

  const speed = () => TIMELINE_SPEEDS[speedIndex()] ?? 1

  // PMT ISSUE [261228]: each parameter's timeline toggles independently, so t1, t2 and friends can run together.
  const toggleTimeline = (name: string) => {
    if (!parsed().parameters.some((param) => param.name === name)) return
    const next = new Set(playing())

    if (next.has(name)) {
      next.delete(name)
      setPlaying(next)
      // PMT ISSUE [261228]: persist the paused position once instead of writing storage on every animation frame.
      persistValues()

      return
    }

    next.add(name)
    setPlaying(next)
  }

  // PMT ISSUE [261228]: one frame loop drives every playing parameter; values update without persisting each tick.
  createEffect(() => {
    const names = playing()
    const params = parsed().parameters.filter((param) => names.has(param.name))

    if (params.length === 0) return
    let frame = 0
    let previous = performance.now()

    const tick = (now: number) => {
      const elapsed = Math.min(0.1, Math.max(0, (now - previous) / 1000))

      previous = now
      const rate = speed()

      batch(() => {
        params.forEach((param) => {
          const current = values[param.name] ?? param.value
          const next = advanceTime(current, elapsed, param.min, param.max, rate)

          setValues(param.name, next)
        })
      })
      frame = requestAnimationFrame(tick)
    }

    frame = requestAnimationFrame(tick)
    onCleanup(() => cancelAnimationFrame(frame))
  })

  const setParamValue = (name: string, value: number) => {
    // PMT ISSUE [261228]: manually dragging or typing a parameter takes over from its timeline.
    if (playing().has(name)) {
      const next = new Set(playing())

      next.delete(name)
      setPlaying(next)
    }

    if (values[name] === value) return
    setValues(name, value)
    // PMT ISSUE [261225]: persist slider overrides and hidden rows as they change so reopening restores both.
    persistValues()
  }

  // PMT ISSUE [261225]: setting range and step rewrites the parameter's own row with a trailing `[min,max,step]`;
  // the row is the single source of truth, so both engines pick the new bounds up without a second range store.
  const setParamRange = (name: string, range: Range) => {
    const param = parsed().parameters.find((entry) => entry.name === name)

    if (!param) return
    const current = items()
    const index = param.line - 1
    const item = current[index]

    if (!item) return
    const existing = extractRange(item.latex)
    const base = existing.kind === "range" ? existing.source : item.latex.trimEnd()
    const latex = `${base}[${range.min},${range.max},${range.step}]`

    if (latex === item.latex) return
    // PMT ISSUE [261225]: changing bounds keeps the current slider override, so the value the user set stays put.
    persist(current.map((entry, position) => (position === index ? { ...entry, latex } : entry)))
  }

  const toggleRange = (name: string) => setRangeName((open) => (open === name ? undefined : name))

  const startEdit = (item: PlotItem) => setEditing({ id: item.id, text: item.latex })

  const commitEdit = (item: PlotItem, text: string) => {
    const current = items()
    const index = current.findIndex((entry) => entry.id === item.id)

    if (index < 0) {
      setEditing(undefined)

      return
    }

    // PMT ISSUE [261225]: clear the editor before replacing the row; `For` remounts a row whose item object changed,
    // and with `editing` still set the remounted input starts with the old LaTeX and its unmount blur commits it back.
    setEditing(undefined)

    // PMT ISSUE [261225]: one row holds one statement, so semicolon-separated input splits into several rows and
    // statement line numbers keep matching item indexes.
    const pieces = splitStatements(text).map((entry) => entry.text)

    if (pieces.length === 0) {
      // PMT ISSUE [261225]: deleting a row discards overrides of parameters whose definition line vanished.
      persist(
        current.filter((_entry, position) => position !== index),
        true,
      )
    } else {
      const replacements = pieces.map((latex, offset) => ({
        id: offset === 0 ? item.id : nextId(),
        latex,
      }))

      // PMT ISSUE [261225]: editing a parameter's definition line drops its old override, so the new text wins.
      persist([...current.slice(0, index), ...replacements, ...current.slice(index + 1)], true)
    }
  }

  const cancelEdit = () => setEditing(undefined)

  const removeItem = (item: PlotItem) => {
    // PMT ISSUE [261225]: removing a row discards overrides of parameters whose definition line vanished.
    persist(
      items().filter((entry) => entry.id !== item.id),
      true,
    )

    if (editing()?.id === item.id) setEditing(undefined)
  }

  // PMT ISSUE [261225]: the toolbar plus button focuses the standing empty row instead of inserting a hidden row.
  const startNew = () => {
    if (editing()?.id === newRowId) return
    setEditing({ id: newRowId, text: "" })
  }

  const commitNew = (text: string) => {
    const pieces = splitStatements(text).map((entry) => entry.text)

    if (pieces.length > 0) {
      const current = items()
      // PMT ISSUE [261225]: a new row that redefines a parameter replaces its old override with the typed value.
      persist([...current, ...pieces.map((latex) => ({ id: nextId(), latex }))], true)
    }

    setEditing(undefined)
  }

  const reset = () => {
    setValues(reconcile({}))
    // PMT ISSUE [261228]: reset returns parameters to the source and stops any running timeline.
    setPlaying(new Set<string>())
    // PMT ISSUE [261225]: reset shows every row again as part of returning to the block source.
    setHiddenIds(new Set<string>())
    // PMT ISSUE [261225]: reset drops persisted overrides too, and settles hydration so a late draft cannot restore them.
    hydrated = true
    draft.set({ items: [], values: {}, hidden: [] })
    setEdited(undefined)
    setEditing(undefined)
  }

  // PMT ISSUE [261225]: dragging a constant coordinate writes the canonical LaTeX back into its own row while
  // keeping the original left-hand side (`p = ...`).
  const rewriteRow = (line: number, expr: Expr): boolean => {
    const index = line - 1
    const current = items()
    const item = current[index]

    if (!item) return false
    const rendered = serializeExpr(expr)
    const equals = item.latex.indexOf("=")
    const latex = equals === -1 ? rendered : `${item.latex.slice(0, equals).trim()} = ${rendered}`
    setEdited(current.map((entry, position) => (position === index ? { id: entry.id, latex } : entry)))

    return true
  }

  let copyTimer: ReturnType<typeof setTimeout> | undefined

  const copyLabel = () =>
    Match.value(copyStatus()).pipe(
      Match.when("copied", () => props.t("copied")),
      Match.when("failed", () => props.t("copyFailed")),
      Match.orElse(() => props.t("copy")),
    )

  // PMT ISSUE [261225]: navigator.clipboard is missing in non-secure contexts, so fall back to a temporary textarea.
  const copyWithSelection = (text: string): boolean => {
    const area = document.createElement("textarea")
    area.value = text
    area.setAttribute("readonly", "")
    area.style.position = "fixed"
    area.style.opacity = "0"
    document.body.appendChild(area)
    area.select()

    try {
      return document.execCommand("copy")
    } finally {
      area.remove()
    }
  }

  // PMT ISSUE [261225]: copying writes the reconstructed LaTeX document, not the untouched block source.
  const copySource = () => {
    const finish = (ok: boolean) => {
      setCopyStatus(ok ? "copied" : "failed")
      clearTimeout(copyTimer)
      copyTimer = setTimeout(() => setCopyStatus("idle"), 1600)
    }

    const fallback = () => finish(copyWithSelection(source()))
    const clipboard = navigator.clipboard

    if (!clipboard) {
      fallback()

      return
    }

    void clipboard.writeText(source()).then(
      () => finish(true),
      fallback,
    )
  }

  // PMT ISSUE [261225]: clear a pending copy-reset timer when the panel unmounts.
  onCleanup(() => clearTimeout(copyTimer))

  // PMT ISSUE [261225]: without the host element there is no resolved font to draw ticks with yet, so skip painting.
  const palette = (): PlotPalette | undefined => {
    if (cachedPalette) return cachedPalette

    const element = host

    if (!element) return undefined
    // PMT ISSUE [261225]: read the graph colours once and invalidate them when the colour scheme flips.
    cachedPalette = readPalette(element)

    return cachedPalette
  }

  // PMT ISSUE [261225]: the divider between the expression list and the graph drags left and right to resize the panel.
  const startResize = (event: PointerEvent) => {
    if (event.button !== 0) return
    const divider = event.currentTarget
    const root = host

    // PMT ISSUE [261225]: currentTarget arrives as an EventTarget; narrow it to the divider element before capturing.
    if (!(divider instanceof HTMLElement) || !root || !panel) return
    event.preventDefault()
    divider.setPointerCapture(event.pointerId)
    const startX = event.clientX
    const startWidth = panel.getBoundingClientRect().width
    const limit = Math.max(MIN_PANEL_WIDTH, root.getBoundingClientRect().width * MAX_PANEL_RATIO)

    const move = (next: PointerEvent) => {
      const raw = startWidth + next.clientX - startX

      // PMT ISSUE [261225]: snap to the 4px layout grid so the panel width stays on the design scale.
      setPanelWidth(Math.round(Math.max(MIN_PANEL_WIDTH, Math.min(raw, limit)) / 4) * 4)
    }

    const end = () => {
      divider.removeEventListener("pointermove", move)
      divider.removeEventListener("pointerup", end)
      divider.removeEventListener("pointercancel", end)
      divider.removeEventListener("lostpointercapture", end)
    }

    divider.addEventListener("pointermove", move)
    divider.addEventListener("pointerup", end)
    divider.addEventListener("pointercancel", end)
    divider.addEventListener("lostpointercapture", end)
  }

  // PMT ISSUE [261225]: the full screen button asks the browser for native full screen on the card, so Escape
  // leaves it without any overlay plumbing.
  const toggleFullscreen = () => {
    const element = host

    if (!element) return

    if (document.fullscreenElement === element) {
      void document.exitFullscreen()

      return
    }

    void element.requestFullscreen().catch(() => undefined)
  }

  onMount(() => {
    // PMT ISSUE [261225]: the palette and tick font come from CSS variables on the root, so a colour scheme or font
    // choice change rebuilds the graph.
    const themeObserver = new MutationObserver(() => {
      cachedPalette = undefined
      setTheme((value) => value + 1)
    })

    themeObserver.observe(document.documentElement, {
      attributes: true,
      // PMT ISSUE [261225]: `<Font>` writes --font-family-* as inline style on the root, so style changes must repaint.
      attributeFilter: ["data-color-scheme", "style"],
    })

    // PMT ISSUE [261225]: Escape is handled by the browser; only the signal and the panel width follow the change.
    const fullscreenChange = () => {
      const active = document.fullscreenElement === host

      if (active === fullscreen()) return
      // PMT ISSUE [261225]: each mode has its own default panel width; drop a dragged width on the transition.
      setPanelWidth(undefined)
      setFullscreen(active)
    }

    document.addEventListener("fullscreenchange", fullscreenChange)

    onCleanup(() => {
      themeObserver.disconnect()
      document.removeEventListener("fullscreenchange", fullscreenChange)
    })
  })

  const api: GraphApi<T, E> = {
    document: parsed,
    environment,
    resolved,
    overrides,
    hidden: hiddenLines,
    palette,
    theme,
    fullscreen,
    toggleFullscreen,
    valueOf: (name) => values[name],
    setValue: (name, value) => {
      if (values[name] !== value) setValues(name, value)
    },
    rewriteRow,
    persistDocument: () => persist(items()),
  }

  return (
    // PMT ISSUE [261225]: the root is the native full screen target; the graph column is measured for its height.
    <div
      ref={host}
      data-component="markdown-plot"
      // PMT ISSUE [261225]: a dragged panel width overrides the CSS default through the layout's width token.
      style={panelWidth() === undefined ? undefined : `--plot-panel-width: ${panelWidth()}px`}
    >
      <div ref={panel} data-slot="plot-panel">
        <div data-slot="plot-list">
          <For each={items()}>
            {(item, index) => (
              <ItemRow
                item={item}
                index={index()}
                row={props.describeRow(parsed(), index() + 1, environment(), resolved())}
                editing={editing()?.id === item.id ? { text: editing()?.text ?? "" } : undefined}
                hidden={hiddenIds().has(item.id)}
                rangeName={rangeName()}
                renderLatex={toDisplayLatex}
                t={props.t}
                // PMT ISSUE [261228]: each parameter row gets its own timeline state and toggle.
                isPlaying={(name) => playing().has(name)}
                onToggleTimeline={toggleTimeline}
                onStartEdit={() => startEdit(item)}
                onCommit={(text) => commitEdit(item, text)}
                onCancel={cancelEdit}
                onToggleHidden={() => toggleHidden(item)}
                onToggleRange={toggleRange}
                onRange={setParamRange}
                onRemove={() => removeItem(item)}
                // PMT ISSUE [261225]: slider changes both update the graph and persist the override in the draft.
                onInput={(name, value) => setParamValue(name, value)}
              />
            )}
          </For>
          {/* PMT ISSUE [261225]: like Desmos, the next expression always has an empty input row at the list's end. */}
          <div data-slot="plot-item" data-row="new">
            <span data-slot="plot-item-index" aria-hidden="true">
              {items().length + 1}
            </span>
            {/* PMT ISSUE [261225]: drop the swatch on the new row so its input spans the whole list width. */}
            <div data-slot="plot-item-body">
              <div data-slot="plot-item-row">
                <Show
                  when={editing()?.id === newRowId}
                  fallback={
                    <button
                      type="button"
                      data-slot="plot-item-new"
                      aria-label={props.t("add")}
                      title={props.t("add")}
                      onClick={startNew}
                    />
                  }
                >
                  <ParamEditor
                    value={editing()?.text ?? ""}
                    placeholder={props.t("placeholder")}
                    onCommit={commitNew}
                    onCancel={cancelEdit}
                  />
                </Show>
              </div>
            </div>
          </div>
        </div>
        <div data-slot="plot-toolbar">
          {/* PMT ISSUE [261228]: playback speed applies to every parameter timeline in the panel. */}
          <Show when={parsed().parameters.length > 0}>
            <button
              type="button"
              data-slot="plot-speed"
              aria-label={props.t("timelineSpeed")}
              title={props.t("timelineSpeed")}
              onClick={() => setSpeedIndex((index) => (index + 1) % TIMELINE_SPEEDS.length)}
            >
              {props.t("timelineRate", { speed: speed() })}
            </button>
          </Show>
          {/* PMT ISSUE [261225]: the standing empty row is the only add entry; the toolbar plus button was redundant. */}
          <IconButton
            type="button"
            size="small"
            variant="ghost"
            // PMT ISSUE [261225]: the copy button reports failures as well as success.
            aria-label={copyLabel()}
            title={copyLabel()}
            // PMT ISSUE [261225]: `checkmark` is not a catalog icon name, so Icon fell back to plus; use `check`.
            icon={<Icon name={copyStatus() === "copied" ? "check" : "outline-copy"} />}
            onClick={copySource}
          />
          <IconButton
            type="button"
            size="small"
            variant="ghost"
            aria-label={props.t("reset")}
            title={props.t("reset")}
            icon={<Icon name="outline-reset" />}
            onClick={reset}
          />
        </div>
      </div>
      {/* PMT ISSUE [261225]: a draggable divider lets the user widen the expression panel left or right. */}
      <div
        data-slot="plot-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label={props.t("resizePanel")}
        onPointerDown={startResize}
      />
      {props.graph(api)}
    </div>
  )
}

// PMT ISSUE [261225]: the graph's zoom, view reset and full screen buttons are identical for both plot modes; each
// block supplies the zoom and reset callbacks that drive its own renderer.
export function GraphControls(props: {
  readonly t: Translate
  readonly fullscreen: boolean
  readonly onToggleFullscreen: () => void
  readonly onZoomIn: () => void
  readonly onZoomOut: () => void
  readonly onResetView: () => void
}) {
  return (
    <div data-slot="plot-controls">
      <IconButton
        type="button"
        size="small"
        variant="ghost"
        aria-label={props.t("zoomIn")}
        title={props.t("zoomIn")}
        icon={<Icon name="outline-magnifier-plus" />}
        onClick={props.onZoomIn}
      />
      <IconButton
        type="button"
        size="small"
        variant="ghost"
        aria-label={props.t("zoomOut")}
        title={props.t("zoomOut")}
        icon={<Icon name="outline-magnifier-minus" />}
        onClick={props.onZoomOut}
      />
      <IconButton
        type="button"
        size="small"
        variant="ghost"
        aria-label={props.t("resetView")}
        title={props.t("resetView")}
        icon={<Icon name="outline-reset" />}
        onClick={props.onResetView}
      />
      {/* PMT ISSUE [261225]: one toggle button opens native full screen and turns into the exit mark inside it. */}
      <IconButton
        type="button"
        size="small"
        variant="ghost"
        aria-label={props.fullscreen ? props.t("exitFullscreen") : props.t("fullscreen")}
        title={props.fullscreen ? props.t("exitFullscreen") : props.t("fullscreen")}
        icon={<Icon name={props.fullscreen ? "outline-xmark" : "outline-expand"} />}
        onClick={props.onToggleFullscreen}
      />
    </div>
  )
}

function ItemRow(props: {
  readonly item: PlotItem
  readonly index: number
  readonly row: RowView
  readonly editing: { readonly text: string } | undefined
  readonly hidden: boolean
  readonly rangeName: string | undefined
  // PMT ISSUE [261228]: the row label renders through the workspace's display formatter so `sqrt(...)` shows as a root.
  readonly renderLatex: (latex: string) => string
  readonly t: Translate
  // PMT ISSUE [261228]: parameter rows read the shared playback set and toggle one parameter's timeline.
  readonly isPlaying: (name: string) => boolean
  readonly onToggleTimeline: (name: string) => void
  readonly onStartEdit: () => void
  readonly onCommit: (text: string) => void
  readonly onCancel: () => void
  readonly onToggleHidden: () => void
  readonly onToggleRange: (name: string) => void
  readonly onRange: (name: string, range: Range) => void
  readonly onRemove: () => void
  readonly onInput: (name: string, value: number) => void
}) {
  // PMT ISSUE [261228]: row views are re-created on every playback tick; keep the series attribute from being
  // rewritten while the colour slot is unchanged.
  const series = createMemo(() => {
    const swatch = props.row.swatch

    return swatch === undefined ? undefined : String(swatch.series % SERIES_COUNT)
  })

  return (
    <div
      data-slot="plot-item"
      data-series={series()}
      data-editing={props.editing ? "" : undefined}
      // PMT ISSUE [261225]: a hidden row dims its formula and slider controls in the stylesheet.
      data-hidden={props.hidden ? "" : undefined}
    >
      {/* PMT ISSUE [261225]: Desmos numbers each row so a new expression lands at the next line number. */}
      <span data-slot="plot-item-index" aria-hidden="true">
        {props.index + 1}
      </span>
      <span data-slot="plot-item-swatch" data-kind={props.row.swatch?.kind} aria-hidden="true" />
      <div data-slot="plot-item-body">
        <div data-slot="plot-item-row">
          {/* PMT ISSUE [261225]: the user moved the eye to the front of the formula block, ahead of the formula and
              its edit target, so it stays a flex sibling and cannot overlap long formulas. */}
          <Show when={!props.editing}>
            <button
              type="button"
              data-slot="plot-item-eye"
              data-hidden={props.hidden ? "" : undefined}
              aria-label={props.t(props.hidden ? "show" : "hide")}
              title={props.t(props.hidden ? "show" : "hide")}
              onClick={props.onToggleHidden}
            >
              <Icon name={props.hidden ? "outline-eye-slash" : "outline-eye"} size="small" />
            </button>
          </Show>
          <Show
            when={props.editing}
            fallback={
              <button
                type="button"
                data-slot="plot-item-label"
                title={props.t("edit")}
                aria-label={props.t("edit")}
                onClick={props.onStartEdit}
                innerHTML={katex.renderToString(props.renderLatex(props.item.latex), { throwOnError: false, strict: "ignore" })}
              />
            }
          >
            <ParamEditor
              value={props.editing?.text ?? ""}
              placeholder={props.t("placeholder")}
              onCommit={props.onCommit}
              onCancel={props.onCancel}
            />
          </Show>
          <Show when={!props.editing}>
            <button
              type="button"
              data-slot="plot-item-remove"
              aria-label={props.t("remove")}
              title={props.t("remove")}
              onClick={props.onRemove}
            >
              <Icon name="outline-xmark" size="small" />
            </button>
          </Show>
        </div>
        {/* PMT ISSUE [261225]: index by position so dragging a range input never replaces the element mid-gesture. */}
        <Index each={props.row.sliders}>
          {(param) => (
            <ParameterSlider
              param={param()}
              value={param().value}
              open={props.rangeName === param().name}
              // PMT ISSUE [261228]: the play button sits beside its own parameter, so every slider is its own timeline.
              playing={props.isPlaying(param().name)}
              t={props.t}
              onToggleTimeline={() => props.onToggleTimeline(param().name)}
              onInput={(value) => props.onInput(param().name, value)}
              onToggleRange={() => props.onToggleRange(param().name)}
              onRange={(range) => props.onRange(param().name, range)}
            />
          )}
        </Index>
        <For each={props.row.readouts}>{(readout) => <span data-slot="plot-readout">{readout}</span>}</For>
        <Show when={props.row.errors.length > 0}>
          <div data-slot="plot-errors">
            <For each={props.row.errors}>{(error) => <span>{errorMessage(props.t, error)}</span>}</For>
          </div>
        </Show>
      </div>
    </div>
  )
}

function ParamEditor(props: {
  readonly value: string
  readonly placeholder: string
  readonly onCommit: (text: string) => void
  readonly onCancel: () => void
}) {
  let input: HTMLInputElement | undefined
  let closed = false

  // PMT ISSUE [261225]: Enter and blur commit, Escape cancels; the flag stops the unmount blur from committing twice.
  const commit = () => {
    if (closed) return
    closed = true
    props.onCommit(input?.value ?? "")
  }

  const cancel = () => {
    if (closed) return
    closed = true
    props.onCancel()
  }

  // PMT ISSUE [261225]: an editor torn down by a row change must not treat the removal blur as a commit.
  onCleanup(() => {
    closed = true
  })

  onMount(() => {
    input?.focus()
    input?.select()
  })

  return (
    <input
      ref={input}
      data-slot="plot-item-input"
      value={props.value}
      placeholder={props.placeholder}
      spellcheck={false}
      autocomplete="off"
      aria-label={props.placeholder}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault()
          commit()

          return
        }

        if (event.key === "Escape") {
          event.preventDefault()
          event.stopPropagation()
          cancel()
        }
      }}
      onBlur={commit}
    />
  )
}

function ParameterSlider(props: {
  readonly param: RowSlider
  readonly value: number
  readonly open: boolean
  // PMT ISSUE [261228]: the parameter's own timeline playback state and toggle.
  readonly playing: boolean
  readonly t: Translate
  readonly onToggleTimeline: () => void
  readonly onInput: (value: number) => void
  readonly onToggleRange: () => void
  readonly onRange: (range: Range) => void
}) {
  // PMT ISSUE [261228]: playback rewrites slider values every frame and buildRowView hands out fresh parameter
  // objects; memo the static fields so the KaTeX label and input attributes stop recomputing on every tick.
  const name = createMemo(() => props.param.name)
  const min = createMemo(() => props.param.min)
  const max = createMemo(() => props.param.max)
  const step = createMemo(() => props.param.step)
  const nameHtml = createMemo(() => katex.renderToString(latexName(name()), { throwOnError: false, strict: "ignore" }))
  const playLabel = createMemo(() => props.t(props.playing ? "timelinePause" : "timelinePlay", { name: name() }))

  // PMT ISSUE [261225]: bounds and step commit per field; an invalid or unchanged entry snaps back to the parsed
  // value so a typo never rewrites the row into a range error.
  const commitBound = (field: "min" | "max" | "step", input: HTMLInputElement) => {
    const next = {
      min: props.param.min,
      max: props.param.max,
      step: props.param.step,
      [field]: input.valueAsNumber,
    }

    if (
      !Number.isFinite(next.min) ||
      !Number.isFinite(next.max) ||
      !Number.isFinite(next.step) ||
      next.min >= next.max ||
      next.step <= 0
    ) {
      input.value = String(props.param[field])

      return
    }

    if (next.min === props.param.min && next.max === props.param.max && next.step === props.param.step) {
      input.value = String(next[field])

      return
    }

    props.onRange({ min: next.min, max: next.max, step: next.step })
  }

  return (
    <div data-slot="plot-param">
      {/* PMT ISSUE [261228]: every parameter gets its own looping timeline button beside it. */}
      <button
        type="button"
        data-slot="plot-param-play"
        data-playing={props.playing ? "" : undefined}
        aria-pressed={props.playing}
        aria-label={playLabel()}
        title={playLabel()}
        onClick={props.onToggleTimeline}
      >
        <span data-slot="plot-param-play-glyph" data-kind={props.playing ? "pause" : "play"} />
      </button>
      {/* PMT ISSUE [261225]: clicking the parameter name toggles its range and step editor instead of focusing the
          slider, so the bounds are reachable without editing the formula text. */}
      <button
        type="button"
        data-slot="plot-param-name"
        aria-label={props.t("parameterRange", { name: name() })}
        aria-expanded={props.open}
        title={props.t("parameterRange", { name: name() })}
        onClick={props.onToggleRange}
        innerHTML={nameHtml()}
      />
      <input
        data-slot="plot-param-range"
        type="range"
        min={min()}
        max={max()}
        step={step()}
        value={props.value}
        aria-label={props.t("parameter", { name: name() })}
        onInput={(event) => props.onInput(event.currentTarget.valueAsNumber)}
      />
      <input
        data-slot="plot-param-value"
        type="number"
        min={min()}
        max={max()}
        step={step()}
        value={props.value}
        aria-label={props.t("parameterValue", { name: name() })}
        onChange={(event) => {
          const next = event.currentTarget.valueAsNumber

          // Accept any finite number, even past the slider's range: the slider then pins at its end while the
          // expression still uses the typed value.
          if (Number.isFinite(next)) props.onInput(next)
          event.currentTarget.value = String(Number.isFinite(next) ? next : props.value)
        }}
      />
      <Show when={props.open}>
        {/* PMT ISSUE [261225]: Desmos-style bounds line: `[min] ≤ a ≤ [max] 步长 [step]`. */}
        <div data-slot="plot-param-range-editor">
          <input
            data-slot="plot-param-bound"
            type="number"
            step="any"
            value={min()}
            aria-label={props.t("rangeMin", { name: name() })}
            onChange={(event) => commitBound("min", event.currentTarget)}
          />
          <span data-slot="plot-param-inequality" aria-hidden="true">
            <span>≤</span>
            <span innerHTML={nameHtml()} />
            <span>≤</span>
          </span>
          <input
            data-slot="plot-param-bound"
            type="number"
            step="any"
            value={max()}
            aria-label={props.t("rangeMax", { name: name() })}
            onChange={(event) => commitBound("max", event.currentTarget)}
          />
          <span data-slot="plot-param-step-label">{props.t("step")}:</span>
          <input
            data-slot="plot-param-bound"
            type="number"
            step="any"
            value={step()}
            aria-label={props.t("rangeStep", { name: name() })}
            onChange={(event) => commitBound("step", event.currentTarget)}
          />
        </div>
      </Show>
    </div>
  )
}

export function errorMessage(t: Translate, error: PanelError): string {
  switch (error.kind) {
    case "syntax":
      return t("error.syntax", { line: error.line, column: error.column })
    case "function":
      return t("error.function", { line: error.line, name: error.name })
    case "arity":
      return t("error.arity", { line: error.line, name: error.name })
    case "assignment":
      return t("error.assignment", { line: error.line })
    case "reserved":
      return t("error.reserved", { line: error.line, name: error.name })
    case "range":
      return t("error.range", { line: error.line })
    case "cycle":
      return t("error.cycle", { line: error.line, name: error.name })
    case "value":
      return t("error.value", { line: error.line })
    case "point":
      return t("error.point", { line: error.line })
    case "restriction":
      return t("error.restriction", { line: error.line })
  }
}
