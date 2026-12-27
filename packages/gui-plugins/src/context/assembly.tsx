import { createMemo, createResource, createSignal, For, onMount, Show } from "solid-js"
import type { JSX } from "solid-js"
// PMT ISSUE [261226]: 面板直接使用协议生成的统一报告类型，删除本地重复的 Inspection 结构定义，并按仓库 lint 规则清理本文件格式。
import type { SessionMessageAssistantTool, SessionMessageInfo } from "@vulkara/client/promise"
import { usePlugin, type MountedSession } from "@vulkara/vkx/gui"
import { Icon } from "@vulkara/ui/icon"
import { SegmentedControl, SegmentedControlItem } from "@vulkara/ui/segmented-control"
import { createResizeObserver } from "@solid-primitives/resize-observer"
import { Treemap } from "./treemap.js"
import { SegmentSplit } from "./segment-split.js"
import { CopyButton } from "./copy-button"

/**
 * One row the panel lists inside a segment: what it is, where it came from, and the text it contributes.
 *
 * `name` is the message key for what this row is, and `type` is the machine identity behind it — an
 * instruction source key, a tool name, a part kind. Keeping them apart is what lets the panel read in
 * any locale without losing the identifier an operator needs to match a log or an error: a tool is
 * still `read`, a source is still `core/date`, and only the label changes.
 */
type Row = {
  /**
   * What the row is called. Either a message key resolved through `ctx.t`, or — for a row whose own
   * content is its best label, such as the prompt that opened a turn — the text itself, marked by
   * `label`. A key that resolves to itself reads as the key, so the two cases cannot share one field
   * without saying which is which.
   */
  readonly name: string
  readonly label?: "literal"
  /** Machine identity: the stable name a log, error or provider response would show. */
  readonly type: string
  /**
   * Which of this segment's lists the row came from. One segment can name the same source twice — a pending
   * notice and the request's own account of the same block — so identity is the source *and* the list,
   * never the source alone.
   */
  readonly origin?: "notice" | "sent" | "baseline" | "tools" | "part" | "turn"
  readonly bytes: number
  /**
   * The records this row's bytes are made of, such as the memories one retrieval picked. Each carries
   * its own id so a reader can name the exact row instead of only seeing that a block was injected.
   */
  readonly items?: ReadonlyArray<{ readonly name: string; readonly bytes: number }>
}

// PMT ISSUE [261226]: 双时钟删除后，冻结语义只描述为快照内固定或按请求变化。
/** How often a segment's bytes move: frozen in the snapshot, or per request. */
type Churn = "frozen" | "hot"

/** The model reads three things: a frozen system segment, sent history, and the message it reads now. */
const SECTIONS = ["system", "history", "message"] as const

const sectionLabel = "text-[12px] font-medium text-v2-text-text-muted"

const card = "rounded-[10px] border border-v2-border-border-muted bg-v2-background-bg-layer-01"

/**
 * One colour per segment, so colour carries the operational meaning rather than decorating: touching the
 * frozen system segment invalidates the provider cache, history is what the model has already read, and the
 * message segment is what the next request appends.
 */
// PMT ISSUE [261226]: 段落颜色改为穷举匹配，去掉开放字典类型并保持未知段落的灰色兜底。
const sectionColor = (section: string) => {
  switch (section) {
    case "system":
      return "var(--v2-blue-700)"

    case "history":
      return "var(--v2-cyan-700)"

    case "message":
      return "var(--v2-purple-500)"

    default:
      return "var(--v2-grey-500)"
  }
}

/** The treemap's height. Tall enough for the largest tile to hold a label, short enough to stay a glance. */
const MAP_HEIGHT = 132

/** The smallest block that can still show a two-character segment label and take a pointer. */
const MIN_TILE_AREA = 44 * 22

const encoder = new TextEncoder()

const size = (text: string) => encoder.encode(text).length

/**
 * A row's visible label. `name` is a message key, so an untranslated source resolves to the key
 * itself — which read as `assembly.source.memory` and told the reader nothing. Fall back to the
 * machine identity instead: `memory` is at least the identifier the request audit reports, and it
 * sits beside the source column the operator is matching against.
 */
const label = (row: Row, t: (key: string) => string) => {
  if (row.label === "literal") return row.name
  const translated = t(row.name)

  return translated === row.name ? row.type : translated
}

/** Bytes as a short size, since every row here is prompt text. */
function bytes(value: number): string {
  if (value < 1024) return `${value} B`

  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`

  return `${(value / 1024 / 1024).toFixed(2)} MB`
}

/** Mirrors the server's readable text for one durable message: the bytes the model reads. */
// PMT ISSUE [261226]: 用消息联合类型收窄替代强制转换，保持各消息类型渲染文本不变。
function liveText(message: SessionMessageInfo): string {
  if (message.type === "user" || message.type === "synthetic" || message.type === "skill" || message.type === "system")
    return message.text

  if (message.type === "shell")
    return `The user ran the following shell command:\n\nCommand:\n${message.command}\n\nOutput:\n${message.output?.output ?? ""}`

  if (message.type === "compaction") return message.status === "completed" ? message.summary : ""

  if (message.type === "assistant")
    return message.content
      .map((part) => {
        if (part.type === "tool") return toolText(part)

        if (part.type === "reasoning") return ""

        return part.text
      })
      .filter((text) => text !== "")
      .join("\n\n")

  return ""
}

/** One tool part as the model sees it: the call with its input, then the real result or error. */
function toolText(part: SessionMessageAssistantTool): string {
  const call = `Tool call: ${part.name}\n${JSON.stringify(part.state.input ?? {}, null, 2)}`

  if (part.executed !== true) return call

  if (part.state.status === "completed") {
    const content = part.state.content.map((item) => (item.type === "text" ? item.text : `[${item.type}]`)).join("\n")

    return `${call}\n\nTool result:\n${content}`
  }

  if (part.state.status === "error") return `${call}\n\nTool error:\n${part.state.error.message}`

  return call
}

export default function ContextAssembly(props: { session: MountedSession }) {
  const ctx = usePlugin()
  // PMT ISSUE [261226]: 谱系归档列表删除后不再需要 i18n locale。
  // Every segment starts collapsed: the system segment alone is dozens of rows and tens of KB of text,
  // which pushed the segments below it out of view before a reader had decided what to look at.
  const [expandedSections, setExpandedSections] = createSignal(new Set<string>())
  // History can hold hundreds of turns; each segment shows a page at a time.
  const PAGE = 10
  const [pageSizes, setPageSizes] = createSignal(new Map<string, number>())

  // PMT ISSUE [261226]: 删除谱系表述，只说明压缩重建会切系统段。
  // A completed compaction rebakes the baseline and the system segment changes wholesale. Keying
  // the read on that row makes the panel follow it instead of showing the pre-compaction snapshot until
  // the reader presses refresh. A manual advance also rebakes, but it writes no
  // message, so there is nothing here to key on; that case still needs the refresh button.
  const rebaked = createMemo(() => {
    const id = props.session.id

    if (!id) return undefined

    const last = props.session.server.data.session.message.list(id).findLast((message) => message.type === "compaction")

    // The status is part of the marker, not just the id: a compaction keeps its row from queued to
    // completed, so the id alone would not fire when the baseline is actually rebaked.
    return last === undefined ? undefined : `${last.id}:${last.status}`
  })

  // The panel is read-only, so a failed or missing read leaves the section empty instead of failing the tab.
  const [inspection, { refetch }] = createResource(
    () => [props.session.id, rebaked()] as const,
    async ([sessionID]) => {
      if (!sessionID) return undefined

      try {
        // PMT ISSUE [261226]: 接口已返回统一报告类型，移除多余的断言以通过类型安全规则。
        return await props.session.server.client.experimental.session.assembly({ sessionID })
      } catch {
        return undefined
      }
    },
  )

  const toggleSection = (section: string) =>
    setExpandedSections((current) => {
      const next = new Set(current)

      if (next.has(section)) next.delete(section)
      else next.add(section)

      return next
    })

  // Turns come from the message store rather than the one-shot endpoint, so history entries appear as
  // messages arrive. Rows that produce no request content (idle, agent-switched, a background shell's
  // duplicate) are left out: the panel lists what the model reads.
  //
  // The store only holds the newest page (20 rows, or 40 under a wider preset), while a replay window
  // after a compaction is routinely larger. Reading the window from the endpoint's `history` keeps a
  // long session's history complete; the store is only a live tail layered on top of it.
  const liveTurns = createMemo(() => {
    const id = props.session.id

    if (!id) return []
    const all = props.session.server.data.session.message.list(id)
    // History is the replay window, not the archive: the next request starts at the newest compaction, so
    // everything before it is exactly the history that compaction replaced. Keeping it here made a
    // compaction look like it freed nothing.
    const start = all.findLastIndex((message) => message.type === "compaction" && message.status === "completed")
    const store = start === -1 ? all : all.slice(start + 1)
    // The endpoint groups the whole window server-side and reports the text the model reads; take it
    // when it reaches further back than the page the store loaded, and let store rows that arrived
    // after that read carry the live tail.
    const history = inspection()?.history ?? []

    const fromHistory = history.flatMap((turn) =>
      turn.messages.map((message) => ({ id: message.id, type: message.type, text: message.text })),
    )

    const known = new Set(fromHistory.map((message) => message.id))

    const messages =
      fromHistory.length > 0 && fromHistory.length > store.length
        ? [
            ...fromHistory,
            ...store
              .filter((message) => !known.has(message.id))
              .map((message) => ({ id: message.id, type: message.type, text: liveText(message) })),
          ]
        : store.map((message) => ({ id: message.id, type: message.type, text: liveText(message) }))

    return messages
  })

  /**
   * History is the cached prefix; the newest message is what the next request reads for the first time.
   * The split is per
   * message: a turn's earlier steps were each sent once, and that is exactly what makes them cached.
   */
  const settledTurns = createMemo(() => SegmentSplit.group(SegmentSplit.split(liveTurns()).settled))
  const currentTurn = createMemo(() => SegmentSplit.group(SegmentSplit.split(liveTurns()).latest)[0])

  /** A turn as one row. Named by the prompt that opened it: ten rows all reading "Turn" says nothing. */
  const turnRow = (group: { id: string; label: string; messages: Array<{ type: string; text: string }> }): Row => ({
    name: group.label.slice(0, 80) || ctx.t("assembly.turn"),
    label: "literal",
    type: group.id,
    bytes: group.messages.reduce((sum, message) => sum + size(message.text), 0),
  })

  // The request as three segments. Each lists the rows that actually contribute to it, in assembly
  // order: the frozen system segment, the history the model has already read, and the message the next
  // request appends — the newest message plus the notices riding its tail.
  const sections = createMemo((): Array<{ section: string; churn: Churn; rows: Row[] }> => {
    const data = inspection()
    const snapshot = data?.snapshot
    const sent = data?.dynamic ?? []
    const sentKeys = new Set(sent.map((entry) => entry.source))
    const latest = currentTurn()

    return [
      {
        section: "system" as const,
        churn: "frozen" as const,
        rows: [
          // The four volatile segments captured with the prefix. `parts` only holds the sections with
          // no other frozen home (agent, identity, project, session).
          ...(snapshot?.layers ?? []).map((part) => ({
            name: `assembly.kind.${part.kind}`,
            type: part.source,
            origin: "part" as const,
            bytes: part.bytes,
          })),
          // Every instruction source frozen into the baseline. A compaction rebakes them, and that is
          // the only time these bytes change.
          ...(snapshot?.baseline ?? []).map((entry) => ({
            name: `assembly.source.${entry.source}`,
            type: entry.source,
            origin: "baseline" as const,
            bytes: entry.bytes,
          })),
          // Tool declarations live in the request, not in a system part, so the panel shows the
          // advertised name and its schema size instead of text it cannot show verbatim.
          ...(snapshot?.tools ?? []).map((tool) => ({
            name: `assembly.tool.${tool.name}`,
            type: tool.name,
            origin: "tools" as const,
            bytes: tool.bytes,
          })),
        ],
      },
      {
        // Every message here has already been sent, so it is cached prefix. Newest first, and rows that
        // produce no request content are left out: this is the transcript as the model reads it.
        section: "history" as const,
        churn: "frozen" as const,
        rows: [...settledTurns()].reverse().map((group) => turnRow(group)),
      },
      {
        // The newest message, which the next request reads for the first time, plus the notices the
        // request appended after the system segment. `sent` is what the last request carried; a pending
        // notice only adds a source that request had not carried yet, so none lists twice.
        section: "message" as const,
        churn: "hot" as const,
        rows: [
          ...(latest ? [turnRow(latest)] : []),
          ...sent.map((entry) => ({
            name: `assembly.source.${entry.source}`,
            type: entry.source,
            origin: "sent" as const,
            bytes: entry.bytes,
            items: entry.items,
          })),
          ...(data?.notice ?? [])
            .filter((notice) => !sentKeys.has(notice.key))
            .map((notice) => ({
              name: `assembly.source.${notice.key}`,
              type: notice.key,
              origin: "notice" as const,
              bytes: notice.bytes,
            })),
        ],
      },
    ]
  })

  const totals = createMemo(() => {
    const all = sections().flatMap((entry) => entry.rows)

    return {
      frozen: sections()
        .filter((entry) => entry.churn === "frozen")
        .flatMap((entry) => entry.rows)
        .reduce((sum, row) => sum + row.bytes, 0),
      total: all.reduce((sum, row) => sum + row.bytes, 0),
    }
  })

  /**
   * Which face the layer block shows. `map` answers "what is eating the window" at a glance, which is
   * the question the panel exists for; `detail` is the row-by-row tree a reader drills into. The map is
   * the default so the answer comes before the tooling.
   */
  const [view, setView] = createSignal<"map" | "detail">("map")

  // The side panel is resizable, so the treemap follows its real width instead of an assumed one: the
  // tiles are laid out in pixels, and a stale width would leave gaps or overflow.
  let map: HTMLDivElement | undefined
  const [mapWidth, setMapWidth] = createSignal(0)
  onMount(() => {
    if (map) setMapWidth(map.clientWidth)
  })
  createResizeObserver(
    () => map,
    ({ width }) => setMapWidth(width),
  )

  /**
   * The treemap's tiles, laid out in the panel's current width. A layer with no bytes gets no tile: it
   * would be a zero-area rectangle, which is either invisible or a lie, so those layers are listed below
   * the map instead.
   */
  const tiles = createMemo(() => {
    const width = mapWidth()

    if (width <= 0) return []

    return Treemap.layout(
      bands().map((band) => ({ key: band.section, value: band.bytes })),
      width,
      MAP_HEIGHT,
      // An 11px-tall tile is not readable and not a target. 44×22 is the smallest block that fits the
      // two-letter layer label, so that is the floor.
      MIN_TILE_AREA,
    ).map((tile) => ({
      section: tile.key,
      x: tile.x,
      y: tile.y,
      width: tile.width,
      height: tile.height,
      bytes: tile.value,
    }))
  })

  /** One band per layer, proportioned by the bytes it contributes to this request. */
  const bands = createMemo(() => {
    const all = sections()
    const total = all.reduce((sum, entry) => sum + entry.rows.reduce((inner, row) => inner + row.bytes, 0), 0)

    return all.map((entry) => {
      const bytes = entry.rows.reduce((sum, row) => sum + row.bytes, 0)

      return {
        section: entry.section,
        bytes,
        churn: entry.churn,
        share: total === 0 ? 0 : (bytes / total) * 100,
        rows: entry.rows.length,
      }
    })
  })

  const pageSize = (section: string) => pageSizes().get(section) ?? PAGE
  const visibleRows = (section: string, rows: readonly Row[]) => rows.slice(0, pageSize(section))

  const growPage = (section: string) =>
    setPageSizes((current) => new Map(current).set(section, pageSize(section) + PAGE))

  /** One row: its name, kind and size. The panel shows identities and sizes; bodies are not rendered. */
  const RowView = (rowProps: { section: string; row: Row; index: number }): JSX.Element => {
    return (
      <div class="flex flex-col" classList={{ "border-t border-v2-border-border-muted": rowProps.index > 0 }}>
        <div class="flex items-center gap-2 px-3 py-1.5">
          <span class="min-w-0 truncate text-[11px] text-v2-text-text-base">{label(rowProps.row, ctx.t)}</span>
          <span class="shrink-0 text-[11px] text-v2-text-text-faint">{rowProps.row.type}</span>
          <span class="ms-auto shrink-0 text-[11px] tabular-nums text-v2-text-text-faint">
            {bytes(rowProps.row.bytes)}
          </span>
        </div>
      </div>
    )
  }

  return (
    <section class="flex flex-col gap-2.5">
      <div class="flex items-center gap-2">
        <div class={sectionLabel}>{ctx.t("assembly.title")}</div>
        <SegmentedControl
          value={view()}
          // SAFETY: the control's value space is exactly the two items it renders below.
          onChange={(value) => value && setView(value as "map" | "detail")}
          class="ms-auto"
        >
          <SegmentedControlItem value="map">{ctx.t("assembly.viewMap")}</SegmentedControlItem>
          <SegmentedControlItem value="detail">{ctx.t("assembly.viewDetail")}</SegmentedControlItem>
        </SegmentedControl>
        <button
          type="button"
          class="text-[11px] text-v2-text-text-accent hover:underline disabled:opacity-50"
          onClick={() => void refetch()}
          disabled={inspection.loading}
        >
          {inspection.loading ? ctx.t("assembly.loading") : ctx.t("assembly.refresh")}
        </button>
        <CopyButton text={() => (inspection() ? JSON.stringify(inspection(), null, 2) : undefined)} />
      </div>

      <Show
        when={inspection()?.snapshot}
        fallback={
          <div class={`${card} px-3 py-2.5 text-[12px] text-v2-text-text-faint`}>{ctx.t("assembly.noSnapshot")}</div>
        }
      >
        {(snapshot) => (
          <div class={`${card} flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2.5 text-[12px]`}>
            {/* PMT ISSUE [261226]: 面板只展示单一版本号与重建原因，不再显示 epoch 与父版本。 */}
            <span class="text-v2-text-text-base">
              {ctx.t("assembly.version")} <span class="tabular-nums">v{snapshot().version}</span>
            </span>
            <span class="rounded-[5px] bg-v2-background-bg-layer-02 px-1.5 text-[11px] text-v2-text-text-muted">
              {ctx.t(`assembly.reason.${snapshot().reason}`)}
            </span>
            <Show when={snapshot().pendingAdvance}>
              <span class="rounded-[5px] bg-v2-state-bg-warning px-1.5 text-[11px] text-v2-state-fg-warning">
                {ctx.t("assembly.pendingAdvance")}
              </span>
            </Show>
            <span class="ms-auto text-v2-text-text-faint">
              {ctx.t("assembly.agentModel", { agent: snapshot().agentID, model: snapshot().modelID })}
            </span>
          </div>
        )}
      </Show>

      {/* The map: the request as one rectangle, cut into tiles whose areas are the bytes each layer
          holds. A reader sees which layer owns the window without reading a single number; the tiles that
          matter are large, and a layer holding nothing gets no tile at all — it is listed below the map
          instead, because a zero-area block would either be invisible or lie about its share. */}
      <Show when={view() === "map"}>
        <div class={`${card} flex flex-col gap-2.5 p-3`}>
          <div class="flex items-baseline gap-2">
            <span class="text-[11px] tabular-nums text-v2-text-text-muted">
              {ctx.t("assembly.mapTotal", { size: bytes(totals().total) })}
            </span>
            <span class="ms-auto flex items-center gap-3 text-[11px] text-v2-text-text-faint">
              <For each={SECTIONS}>
                {(section) => (
                  <span class="inline-flex items-center gap-1">
                    <i class="size-[6px] rounded-[1px]" style={{ background: sectionColor(section) }} />
                    {ctx.t(`assembly.section.${section}`)}
                  </span>
                )}
              </For>
            </span>
          </div>

          <div ref={map} class="relative w-full overflow-hidden rounded-[6px] bg-v2-background-bg-layer-02" style={{ height: `${MAP_HEIGHT}px` }}>
            <For each={tiles()}>
              {(tile) => (
                // The gap is an inset on the paint, not a subtraction from the geometry: shrinking the
                // box while keeping its origin made sub-pixel tiles push the last column past the edge,
                // which `overflow-hidden` then cut off.
                <div
                  class="absolute"
                  style={{
                    left: `${tile.x}px`,
                    top: `${tile.y}px`,
                    width: `${tile.width}px`,
                    height: `${tile.height}px`,
                  }}
                >
                <div
                  class="flex h-full w-full flex-col justify-end overflow-hidden p-1.5"
                  style={{
                    background: sectionColor(tile.section),
                    "border-radius": "3px",
                    // Inset by half a pixel on each side so neighbouring tiles read as separate blocks.
                    "box-shadow": "inset 0 0 0 0.5px var(--v2-background-bg-layer-02)",
                  }}
                  title={`${ctx.t(`assembly.section.${tile.section}`)} · ${bytes(tile.bytes)}`}
                >
                  {/* A label only where it fits. Text on a 6px tile would be clipped mid-glyph, so it is
                      dropped instead of truncated — the legend and the rows below carry the identity. */}
                  <Show when={tile.width > 34 && tile.height > 22}>
                    <span class="text-[11px] font-bold leading-none text-white/90">
                      {ctx.t(`assembly.sectionShort.${tile.section}`)}
                    </span>
                  </Show>
                </div>
                </div>
              )}
            </For>
          </div>

          {/* Everything the map cannot draw: layers with no bytes, and the count beside each tile. */}
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-v2-text-text-faint">
            <For each={bands().filter((band) => band.bytes === 0)}>
              {(band) => (
                <span class="inline-flex items-center gap-1 tabular-nums">
                  <i class="size-[6px] rounded-[1px] opacity-30" style={{ background: sectionColor(band.section) }} />
                  {ctx.t(`assembly.sectionShort.${band.section}`)} {ctx.t(`assembly.section.${band.section}`)} · 0 B
                </span>
              )}
            </For>
            <span class="ms-auto tabular-nums">
              {ctx.t("assembly.mapBreakdown", {
                sections: String(bands().filter((band) => band.bytes > 0).length),
                rows: String(bands().reduce((sum, band) => sum + band.rows, 0)),
              })}
            </span>
          </div>
        </div>
      </Show>

      {/* Layers in assembly order. Each expands to the rows it contributes, and a row expands to its text. */}
      <Show when={view() === "detail"}>
      <div class={`${card} flex flex-col overflow-hidden`}>
        {/* PMT ISSUE [261226]: 详情根行只显示快照版本与原因。 */}
        <Show when={inspection()?.snapshot}>
          {(snapshot) => (
            <div class="flex items-center gap-2 px-3 py-2">
              <span class="w-3 shrink-0" />
              <span class="min-w-0 truncate text-[11px] font-bold text-v2-text-text-base">
                {ctx.t("assembly.origin", { version: snapshot().version })}
              </span>
              <span class="ms-auto shrink-0 text-[11px] text-v2-text-text-faint">
                {ctx.t(`assembly.reason.${snapshot().reason}`)}
              </span>
            </div>
          )}
        </Show>
        <For each={sections()}>
          {(entry, index) => {
            const open = () => expandedSections().has(entry.section)
            const layerBytes = () => entry.rows.reduce((sum, row) => sum + row.bytes, 0)

            return (
              <div class="flex flex-col" classList={{ "border-t border-v2-border-border-muted": index() > 0 }}>
                <button
                  type="button"
                  class="flex items-center gap-2 px-3 py-2 text-start hover:bg-v2-overlay-simple-overlay-hover"
                  onClick={() => toggleSection(entry.section)}
                  aria-expanded={open()}
                >
                  <Icon
                    name="chevron-right"
                    size="small"
                    class="shrink-0 text-v2-text-text-faint"
                    style={{ transform: open() ? "rotate(90deg)" : undefined }}
                  />
                  <span class="w-9 shrink-0 text-[11px] font-bold text-v2-text-text-base">
                    {ctx.t(`assembly.sectionShort.${entry.section}`)}
                  </span>
                  <span class="min-w-0 truncate text-[11px] text-v2-text-text-muted">
                    {ctx.t(`assembly.section.${entry.section}`)}
                  </span>
                  <span
                    class="shrink-0 rounded-[4px] px-1 text-[11px]"
                    classList={{
                      "bg-v2-background-bg-layer-02 text-v2-text-text-muted": entry.churn === "frozen",
                      "bg-v2-state-bg-success text-v2-state-fg-success": entry.churn === "hot",
                    }}
                  >
                    {ctx.t(entry.churn === "frozen" ? "assembly.frozen" : "assembly.hot")}
                  </span>
                  <Show when={entry.rows.length > 0}>
                    <span class="shrink-0 text-[11px] tabular-nums text-v2-text-text-faint">
                      {ctx.t("assembly.rowCount", { count: entry.rows.length })}
                    </span>
                  </Show>
                  <span class="ms-auto shrink-0 text-[11px] tabular-nums text-v2-text-text-faint">
                    {bytes(layerBytes())}
                  </span>
                </button>
                <Show when={open()}>
                  <Show
                    when={entry.rows.length > 0}
                    fallback={
                      <div class="border-t border-v2-border-border-muted bg-v2-background-bg-base px-3 py-2 text-[11px] text-v2-text-text-faint">
                        {ctx.t("assembly.emptyLayer")}
                      </div>
                    }
                  >
                    <div class="bg-v2-background-bg-base">
                      <For each={visibleRows(entry.section, entry.rows)}>
                        {(row, rowIndex) => <RowView section={entry.section} row={row} index={rowIndex()} />}
                      </For>
                      <Show when={entry.rows.length > pageSize(entry.section)}>
                        <button
                          type="button"
                          class="flex w-full items-center justify-center gap-1.5 border-t border-v2-border-border-muted px-3 py-2 text-[11px] text-v2-text-text-accent hover:bg-v2-overlay-simple-overlay-hover"
                          onClick={() => growPage(entry.section)}
                        >
                          {ctx.t("assembly.loadMore")}
                          <span class="text-v2-text-text-faint">
                            {entry.rows.length - pageSize(entry.section)}
                          </span>
                        </button>
                      </Show>
                    </div>
                  </Show>
                </Show>
              </div>
            )
          }}
        </For>
      </div>
      </Show>

      {/* PMT ISSUE [261226]: 谱系归档删除后不再渲染版本历史列表。 */}

      <div class="flex items-center gap-3 text-[11px] text-v2-text-text-faint">
        <span>{ctx.t("assembly.frozenTotal", { size: bytes(totals().frozen) })}</span>
        <span class="ms-auto">{ctx.t("assembly.total", { size: bytes(totals().total) })}</span>
      </div>
    </section>
  )
}
