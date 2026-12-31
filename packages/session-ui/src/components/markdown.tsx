import { useI18n } from "@vulkara/ui/context/i18n"
import { abort } from "@vulkara/util/abort"
import { checksum } from "@vulkara/util/encode"
import { getFilename, parsePathLineSuffix } from "@vulkara/util/path"
import {
  type ComponentProps,
  createEffect,
  createResource,
  createSignal,
  createUniqueId,
  For,
  onCleanup,
  type Setter,
  Show,
  splitProps,
} from "solid-js"
import { isServer, render } from "solid-js/web"
import { Icon } from "@vulkara/ui/icon"
import { IconButton } from "@vulkara/ui/icon-button"
// PMT ISSUE [261230]: right-click menu on markdown path links copies the full path.
import { Menu } from "@vulkara/ui/menu"
import { Tooltip } from "@vulkara/ui/tooltip"
import { parseSmallMarkdown } from "@vulkara/ui/context/marked-base"
import { canReusePendingBlock, completedProjection, pendingProjection } from "./markdown-projection"
import type { Block, Projection } from "./markdown-stream"
import {
  disposeMarkdownProjection,
  disposeStreamingCode,
  highlightStreamingCode,
  MarkdownWorkerDisposedError,
  MarkdownWorkerSupersededError,
  MarkdownWorkerUnavailableError,
  projectMarkdown,
} from "./markdown-worker"
import { markdownBlockId, markdownBlockKey, type MarkdownToken } from "./markdown-worker-protocol"
import {
  getCachedMarkdown,
  getReadyMarkdown,
  renderCachedMarkdown,
  sanitizeMarkdown,
  touchCachedMarkdown,
  type MarkdownCacheEntry,
} from "./markdown-cache"
import { inlineCodeKind } from "./markdown-inline-code-kind"
import {
  INITIAL_CODE_DECORATION_STATE,
  transitionCodeDecoration,
  viewCodeDecoration,
  type CodeDecorationEffect,
  type CodeDecorationEvent,
} from "./markdown-code-machine"
import { renderMermaidSvg } from "./markdown-mermaid"
import { disposeDiagram, setDiagramSvg, syncDiagramLabels } from "./markdown-diagram"
import { createMarkdownRenderer } from "./markdown-solid"
import {
  useMarkdown,
  type MarkdownCodeBlock,
  type MarkdownCodeBlockMatch,
  type MarkdownCodeBlocks,
  type OpenMarkdownLocalFile,
  type ReadMarkdownImage,
  type MarkdownLocalFileExists,
} from "../context/markdown"
import { createMarkdownImages } from "./markdown-image"
import { createImagePreview } from "./image-preview"
import { setupFragmentLinks } from "./markdown-fragment-links"
import { markSessionLinks, setupSessionLinks } from "./markdown-session-links"
import { markProjectLinks, setupProjectLinks } from "./markdown-project-links"
import { markdownClipboardHtml, writeClipboard } from "./markdown-clipboard"
// PMT ISSUE [261230]: shared path-link target resolution and the right-click copy menu setup.
import {
  openPathContextMenu,
  localLinkTarget,
  setupPathContextMenu,
  type PathContextMenu,
  type PathMenuItem,
} from "./markdown-path-links"

type RenderedBlock =
  | (MarkdownCacheEntry & { key: string; mode: Exclude<Block["mode"], "code"> })
  | {
      key: string
      // PMT ISSUE [261225]: stable block identity passed to plugin code block content and actions.
      id: string
      mode: "code"
      raw: string
      hash: string
      language: string
      complete: boolean
      generation: number
      stable: MarkdownToken[]
      unstable: MarkdownToken[]
    }

type RenderResult = {
  text: string
  blocks: RenderedBlock[]
  ready: boolean
}

const renderedCodeTokens = new WeakMap<HTMLDivElement, string>()

const renderedMarkdown = new WeakMap<
  HTMLDivElement,
  { renderer: ReturnType<typeof createMarkdownRenderer>; raw: string }
>()

type InlineCodeCheck = { pending?: Promise<void> }

const inlineCodeChecks = new WeakMap<HTMLDivElement, InlineCodeCheck>()

function escape(text: string) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function fallback(markdown: string) {
  return escape(markdown).replace(/\r\n?/g, "\n").replace(/\n/g, "<br>")
}

async function code(text: string, language: string | undefined, key: string, complete = false) {
  try {
    const result = await highlightStreamingCode(key, text, language ?? "text", complete)

    return {
      language: result.language,
      generation: result.generation,
      stable: result.stable,
      unstable: result.unstable,
    }
  } catch (error) {
    if (
      !(error instanceof MarkdownWorkerDisposedError) &&
      !(error instanceof MarkdownWorkerSupersededError) &&
      !(error instanceof MarkdownWorkerUnavailableError)
    )
      console.error("Markdown highlighting worker failed", error)

    const fallbackToken: MarkdownToken = [text, ""]

    return { language: language ?? "text", generation: 0, stable: [], unstable: [fallbackToken] }
  }
}

type CopyLabels = {
  copy: string
  copied: string
}

type CopyButtonState = {
  setLabels: Setter<CopyLabels>
  setCopied: Setter<boolean>
  dispose: () => void
}

const copyButtonState = new WeakMap<HTMLElement, CopyButtonState>()

const urlPattern = /^https?:\/\/[^\s<>()`"']+$/

function codeUrl(text: string) {
  const href = text.trim().replace(/[),.;!?]+$/, "")

  if (!urlPattern.test(href)) return

  try {
    const url = new URL(href)

    return url.toString()
  } catch {
    return
  }
}

function createCopyButton(labels: CopyLabels) {
  const host = document.createElement("div")
  host.setAttribute("data-slot", "markdown-copy-button")

  const state: Partial<CopyButtonState> = {}

  const dispose = render(() => {
    const [labelState, setLabels] = createSignal(labels, { equals: false })
    const [copied, setCopied] = createSignal(false)
    state.setLabels = setLabels
    state.setCopied = setCopied

    return <MarkdownCopyButton labels={labelState()} copied={copied()} />
  }, host)

  state.dispose = dispose
  // SAFETY: `render` runs its function synchronously, so both setters are assigned before this line.
  copyButtonState.set(host, state as CopyButtonState)

  return host
}

function MarkdownCopyButton(props: { labels: CopyLabels; copied: boolean }) {
  const label = () => (props.copied ? props.labels.copied : props.labels.copy)

  return (
    <Tooltip placement="top" value={label()}>
      <IconButton
        type="button"
        size="normal"
        variant="ghost-muted"
        aria-label={label()}
        icon={
          <>
            <Icon name="outline-copy" data-copy-icon />
            <Icon name="check" data-check-icon />
          </>
        }
      />
    </Tooltip>
  )
}

function setCopyState(host: HTMLElement, labels: CopyLabels, copied: boolean) {
  const state = copyButtonState.get(host)
  state?.setLabels(labels)
  state?.setCopied(copied)

  if (copied) {
    host.setAttribute("data-copied", "true")

    return
  }

  host.removeAttribute("data-copied")
}

const codeHostSelector = '[data-slot="markdown-copy-button"], [data-component="markdown-code"]'

function disposeCodeHosts(root: Element) {
  const hosts = [
    ...(root instanceof HTMLElement && root.matches(codeHostSelector) ? [root] : []),
    ...Array.from(root.querySelectorAll(codeHostSelector)).filter((el): el is HTMLElement => el instanceof HTMLElement),
  ]

  hosts.forEach((host) => {
    copyButtonState.get(host)?.dispose()
    copyButtonState.delete(host)
    codeDrivers.get(host)?.dispatch({ type: "disposed" })
    codeDrivers.delete(host)
  })
}

function disposeRenderedMarkdown(root: Element) {
  const blocks = [
    ...(root instanceof HTMLDivElement && root.hasAttribute("data-markdown-block") ? [root] : []),
    ...Array.from(root.querySelectorAll<HTMLDivElement>("[data-markdown-block]")),
  ]

  blocks.forEach((block) => {
    renderedMarkdown.get(block)?.renderer.dispose()
    renderedMarkdown.delete(block)
    inlineCodeChecks.delete(block)
    block.querySelectorAll('[data-component="markdown-mermaid"]').forEach(disposeDiagram)
  })
}

const shellLanguages = new Set(["bash", "sh", "shell", "zsh", "fish", "console", "terminal"])

function codeKind(language: string | undefined) {
  const value = language?.toLowerCase()

  if (!value) return

  if (shellLanguages.has(value)) return "shell"
}

function applyCodeMetadata(wrapper: HTMLElement, language: string | undefined, id: string) {
  // Change-only writes: streaming re-enters this per delta, and a redundant setAttribute is a
  // mutation record even when the value did not move.
  if (wrapper.dataset.language !== language) {
    if (language) wrapper.dataset.language = language
    else delete wrapper.dataset.language
  }

  const kind = codeKind(language)

  if (wrapper.dataset.codeKind !== kind) {
    if (kind) wrapper.dataset.codeKind = kind
    else delete wrapper.dataset.codeKind
  }

  // PMT ISSUE [261225]: carry the stable block identity on the wrapper so the code driver keys content by block.
  if (wrapper.dataset.markdownBlockId !== id) wrapper.dataset.markdownBlockId = id
}

type CodePlugins = { blocks: MarkdownCodeBlocks; match: MarkdownCodeBlockMatch }

// The plugins are the driver's input for mounting; the block's phase lives only in the machine's state.
type CodeDriver = { plugins: CodePlugins | undefined; dispatch: (event: CodeDecorationEvent) => void }

const codeDrivers = new WeakMap<HTMLElement, CodeDriver>()

// Plugin content mounted into a block; `dispose` arrives once the plugin's render returns.
type CodeContent = { host: HTMLElement; dispose?: () => void }

// Content for a block's language replaces its code only once the closing fence arrived, so it never receives half a
// block; until then, and when the content declines or fails, the block shows its code (or the built-in diagram).
// Blocks of other languages take the plain path and never get a driver.
function decorateCode(wrapper: HTMLElement, code: HTMLElement, complete: boolean, plugins: CodePlugins | undefined) {
  const language = codeLanguage(wrapper.dataset.language)
  const existing = codeDrivers.get(wrapper)

  if (!existing && !plugins && language !== "mermaid") return
  const driver = existing ?? createCodeDriver(wrapper)

  if (!existing) codeDrivers.set(wrapper, driver)
  driver.plugins = plugins
  driver.dispatch({
    type: "sync",
    // PMT ISSUE [261225]: pass the block identity through the sync event to the code decoration machine.
    id: wrapper.dataset.markdownBlockId ?? "",
    language,
    source: code.textContent ?? "",
    complete,
    match: plugins?.match,
  })
}

// Matches the language the worker's parser puts in a block's class, so streamed and completed blocks agree.
function codeLanguage(language: string | undefined) {
  return (language ?? "").toLowerCase().replace(/[^\w#+.-]/g, "")
}

function createCodeDriver(wrapper: HTMLElement): CodeDriver {
  let state = INITIAL_CODE_DECORATION_STATE
  let actions: { host: HTMLElement; dispose: () => void } | undefined
  let content: CodeContent | undefined

  const dispatch = (event: CodeDecorationEvent) => {
    const previous = state
    const next = transitionCodeDecoration(state, event)

    if (next.state === previous) return
    state = next.state
    showCodeDecoration(wrapper, viewCodeDecoration(previous), viewCodeDecoration(state))
    next.effects.forEach(run)
  }

  const run = (effect: CodeDecorationEffect) => {
    if (effect.type === "clear-actions") {
      actions?.dispose()
      actions?.host.remove()
      actions = undefined

      return
    }

    if (effect.type === "clear-plugin") {
      content?.dispose?.()
      content?.host.remove()
      content = undefined

      return
    }

    if (effect.type === "render-mermaid") {
      void renderMermaidSvg(effect.input).then(
        (svg) => dispatch({ type: "mermaid.resolved", attempt: effect.attempt, svg }),
        () => dispatch({ type: "mermaid.failed", attempt: effect.attempt }),
      )

      return
    }

    const blocks = driver.plugins?.blocks

    if (effect.type === "mount-actions") {
      if (!blocks) return
      actions = createCodeActions(blocks, effect.block)
      wrapper.insertBefore(actions.host, wrapper.querySelector(':scope > [data-slot="markdown-copy-button"]'))

      return
    }

    const host = document.createElement("div")
    host.dataset.slot = "markdown-code-content"
    wrapper.appendChild(host)
    const mounted: CodeContent = { host }
    content = mounted
    const fallback = () => dispatch({ type: "plugin.failed", attempt: effect.attempt })
    const dispose = blocks?.render(host, effect.block, fallback)

    // The content already failed while it rendered.
    if (content !== mounted) return dispose?.()

    if (!dispose) return fallback()
    mounted.dispose = dispose
  }

  const driver: CodeDriver = { plugins: undefined, dispatch }

  return driver
}

function showCodeDecoration(
  wrapper: HTMLElement,
  previous: ReturnType<typeof viewCodeDecoration>,
  view: ReturnType<typeof viewCodeDecoration>,
) {
  if (view.pending) wrapper.dataset.mermaidPending = "true"
  else delete wrapper.dataset.mermaidPending

  if (view.svg !== undefined) wrapper.dataset.mermaidReady = "true"
  else delete wrapper.dataset.mermaidReady
  wrapper.toggleAttribute("data-code-content", view.content)
  const existing = wrapper.querySelector<HTMLElement>(':scope > [data-component="markdown-mermaid"]')

  if (!view.diagram) {
    if (existing) disposeDiagram(existing)

    return existing?.remove()
  }

  const diagram = existing ?? document.createElement("div")

  if (!existing) {
    diagram.setAttribute("data-component", "markdown-mermaid")
    wrapper.appendChild(diagram)
  }

  if (!existing || view.svg !== previous.svg) setDiagramSvg(diagram, view.svg ?? "")
}

function createCodeActions(blocks: MarkdownCodeBlocks, block: MarkdownCodeBlock) {
  const host = document.createElement("div")
  host.setAttribute("data-slot", "markdown-code-actions")

  const dispose = render(
    () => (
      <For each={blocks.actions(block.language)}>
        {(action) => (
          <Tooltip placement="top" value={action.title}>
            <IconButton
              type="button"
              size="normal"
              variant="ghost-muted"
              aria-label={action.title}
              icon={<Icon name={action.icon} />}
              onClick={() => action.run(block)}
            />
          </Tooltip>
        )}
      </For>
    ),
    host,
  )

  return { host, dispose }
}

function markCodeLinks(root: HTMLDivElement) {
  const codeNodes = Array.from(root.querySelectorAll(":not(pre) > code"))

  for (const code of codeNodes) {
    const href = codeUrl(code.textContent ?? "")

    const parentLink =
      code.parentElement instanceof HTMLAnchorElement &&
      code.parentElement.classList.contains("external-link") &&
      !code.parentElement.hasAttribute("data-local-link")
        ? code.parentElement
        : null

    if (!href) {
      if (parentLink) parentLink.replaceWith(code)
      continue
    }

    if (parentLink) {
      parentLink.href = href
      continue
    }

    const link = document.createElement("a")
    link.href = href
    link.className = "external-link"
    link.target = "_blank"
    link.rel = "noopener noreferrer"
    code.parentNode?.replaceChild(link, code)
    link.appendChild(code)
  }
}

// Tables scroll inside their own frame, the way GitHub renders them.
function wrapTables(root: HTMLDivElement) {
  root.querySelectorAll("table").forEach((table) => {
    const wrapper = document.createElement("div")
    wrapper.dataset.component = "markdown-table"
    table.replaceWith(wrapper)
    wrapper.appendChild(table)
  })
}

const publicFaviconHost = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

const privateFaviconSuffix = /\.(?:alt|example|internal|invalid|local|localhost|onion|test|ts\.net)$/

function markExternalLinkFavicons(root: HTMLDivElement) {
  root.querySelectorAll<HTMLAnchorElement>("a.external-link[href]").forEach((link) => {
    if (!link.textContent?.trim() || link.querySelector(".markdown-link-favicon")) return

    if (!URL.canParse(link.href)) return
    const url = new URL(link.href)

    if (url.protocol !== "http:" && url.protocol !== "https:") return

    const host = url.hostname.toLowerCase()

    // Artwork is local SVG only: a third-party favicon request fails on offline and filtered networks,
    // and a noisy console is worse than a generic globe.
    if (host !== "github.com") {
      if (
        !publicFaviconHost.test(host) ||
        privateFaviconSuffix.test(host) ||
        host === "home.arpa" ||
        host.endsWith(".home.arpa")
      )
        return
    }

    const favicon = document.createElement("span")
    favicon.className = "markdown-link-favicon"
    favicon.setAttribute("aria-hidden", "true")

    if (host === "github.com") favicon.dataset.github = ""

    link.insertBefore(favicon, link.firstChild)
  })
}

// A path becomes a link once `localFileExists` says the file exists. A streaming block skips the check: its last code
// span may still be half written, and the block renders again once it completes.
function markInlineCode(
  source: HTMLDivElement,
  target: HTMLDivElement,
  live: boolean,
  signal: AbortSignal,
  localFileExists?: MarkdownLocalFileExists,
) {
  const check: InlineCodeCheck = {}
  inlineCodeChecks.set(target, check)
  const checked = new Map<string, boolean | Promise<boolean>>()
  const pending: Promise<void>[] = []

  for (const code of source.querySelectorAll<HTMLElement>(":not(pre) > code")) {
    // Already shortened by an earlier pass; the full path lives in `data-local-path`.
    if (code.dataset.localPath) continue
    delete code.dataset.inlineCodeKind
    const text = (code.textContent ?? "").trim()
    const kind = inlineCodeKind(text)

    if (kind === "url") code.dataset.inlineCodeKind = kind

    // Code inside a link already goes where the link does.
    if (kind !== "path" || live || !localFileExists || code.closest("a")) continue

    const previous = checked.get(text)

    if (previous !== undefined) {
      if (previous === true) decoratePathCode(code, text)

      continue
    }

    const exists = localFileExists(text)
    checked.set(text, exists)

    // Decorate the source before it is inserted or copied into a live Markdown renderer.
    if (exists === true || exists === false) {
      if (exists) decoratePathCode(code, text)

      continue
    }

    pending.push(
      exists
        .then((exists) => {
          if (!exists || signal.aborted || inlineCodeChecks.get(target) !== check) return
          target.querySelectorAll<HTMLElement>(":not(pre) > code").forEach((node) => {
            if (!node.closest("a") && (node.textContent ?? "").trim() === text) decoratePathCode(node, text)
          })
        })
        .catch(() => undefined),
    )
  }

  if (pending.length === 0) return

  check.pending = Promise.all(pending).then(() => {
    if (inlineCodeChecks.get(target) === check) inlineCodeChecks.delete(target)
  })

  return check.pending
}

// A confirmed path shows only its file name so a long repository path does not dominate the sentence. The full path
// stays in `data-local-path`, which is what the click target opens and what the right-click menu copies.
function decoratePathCode(code: HTMLElement, text: string) {
  const { path } = parsePathLineSuffix(text)

  code.dataset.inlineCodeKind = "path"
  code.dataset.localPath = text
  // PMT ISSUE [261230]: dropped the native `title` tooltip — it vanished on mouse-out and the full path could not be
  // copied; right-clicking the path now offers a copy menu instead.
  code.textContent = getFilename(path) + text.slice(path.length)
}

function setupLocalLinks(root: HTMLDivElement, open: () => OpenMarkdownLocalFile | undefined) {
  const handleClick = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0) return
    const path = localLinkTarget(event.target)

    if (!path) return
    const handler = open()

    if (!handler) return
    event.preventDefault()
    handler(path, event.metaKey || event.ctrlKey)
  }

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.defaultPrevented) return

    if (!(event.target instanceof HTMLElement) || !event.target.matches("a[data-local-link]")) return
    const path = event.target.dataset.localLink
    const handler = open()

    if (!path || !handler) return
    event.preventDefault()
    handler(path)
  }

  root.addEventListener("click", handleClick)
  root.addEventListener("keydown", handleKeyDown)

  return () => {
    root.removeEventListener("click", handleClick)
    root.removeEventListener("keydown", handleKeyDown)
  }
}

function setupCodeCopy(root: HTMLDivElement, getLabels: () => CopyLabels) {
  const timeouts = new Map<HTMLElement, ReturnType<typeof setTimeout>>()

  const updateLabel = (button: HTMLElement) => {
    const labels = getLabels()
    const copied = button.getAttribute("data-copied") === "true"
    setCopyState(button, labels, copied)
  }

  const handleClick = async (event: MouseEvent) => {
    const target = event.target

    if (!(target instanceof Element)) return

    const button = target.closest('[data-slot="markdown-copy-button"]')

    if (!(button instanceof HTMLElement)) return
    const code = button.closest('[data-component="markdown-code"]')?.querySelector("code")
    const content = code?.textContent ?? ""

    if (!content) return
    const clipboard = navigator?.clipboard

    if (!clipboard) return
    await clipboard.writeText(content)
    const labels = getLabels()
    setCopyState(button, labels, true)
    const existing = timeouts.get(button)

    if (existing) clearTimeout(existing)
    const timeout = setTimeout(() => setCopyState(button, labels, false), 2000)
    timeouts.set(button, timeout)
  }

  const buttons = Array.from(root.querySelectorAll('[data-slot="markdown-copy-button"]'))

  for (const button of buttons) {
    if (button instanceof HTMLElement) updateLabel(button)
  }

  root.addEventListener("click", handleClick)

  return () => {
    root.removeEventListener("click", handleClick)

    for (const timeout of timeouts.values()) {
      clearTimeout(timeout)
    }

    disposeCodeHosts(root)
  }
}

// Selections that leave this message keep the browser's copy, since surrounding UI may hold hidden content.
function copySelection(event: ClipboardEvent & { currentTarget: HTMLDivElement }) {
  const selection = window.getSelection()

  if (event.defaultPrevented || !event.clipboardData || !selection || selection.isCollapsed) return
  const ranges = Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index))

  if (!ranges.every((range) => event.currentTarget.contains(range.commonAncestorContainer))) return
  event.preventDefault()
  event.clipboardData.setData("text/plain", selection.toString())
  event.clipboardData.setData(
    "text/html",
    `<meta charset="utf-8">${ranges.map((range) => markdownClipboardHtml(event.currentTarget, range)).join("")}`,
  )
}

function initialResult(
  text: string,
  key: string | undefined,
  projection: Projection,
  owner: string,
): RenderResult {
  if (!text) return { text, blocks: [], ready: true }
  const base = key ?? checksum(text)

  if (base) {
    const blocks = projection.blocks.flatMap((block, index) => {
      if (block.mode === "code") return []
      const cacheKey = `${base}:${index}:${block.mode}`
      const cached = block.mode === "full" ? getReadyMarkdown(block, cacheKey) : getCachedMarkdown(cacheKey)

      if (cached?.raw !== block.raw) return []

      if (block.mode !== "full") touchCachedMarkdown(cacheKey, cached)

      return [{ key: markdownBlockKey(owner, key, index), mode: block.mode, ...cached }]
    })

    if (blocks.length === projection.blocks.length) return { text, blocks, ready: true }
  }

  const parsed = isServer ? undefined : parseSmallMarkdown(text)

  // Nothing has been rendered yet and the block is too large for the synchronous parser. Stay empty until the worker
  // answers instead of painting the raw Markdown and replacing it a frame later.
  if (parsed === undefined && !isServer) return { text, ready: false, blocks: [] }

  return {
    text,
    ready: false,
    blocks: [
      {
        key: markdownBlockKey(owner, key, 0),
        mode: "full",
        raw: text,
        // Distinct from the parsed block's checksum so the first real render never gets skipped as unchanged.
        hash: `fallback:${text.length}`,
        html: parsed ? sanitizeMarkdown(parsed) : fallback(text),
      },
    ],
  }
}

export { hasMarkdownSyntax } from "./markdown-syntax"

export function Markdown(
  props: ComponentProps<"div"> & {
    text: string
    cacheKey?: string
    streaming?: boolean
    class?: string
    classList?: Record<string, boolean>
  },
) {
  const [local, others] = splitProps(props, ["text", "cacheKey", "streaming", "class", "classList"])
  const i18n = useI18n()
  const markdown = useMarkdown()
  const previewImages = createImagePreview()
  const [root, setRoot] = createSignal<HTMLDivElement>()
  const owner = createUniqueId()
  const lifetime = new AbortController()
  const activeCodeKeys = new Set<string>()
  const completedCode = new Map<string, Extract<RenderedBlock, { mode: "code" }>>()
  const settledMarkdown = new Map<string, Exclude<RenderedBlock, { mode: "code" }>>()
  let renderedBlocks: RenderedBlock[] = []
  let lastRender: { base: string | undefined; blocks: Block[]; rendered: RenderedBlock[] } | undefined
  let appliedLabels: CopyLabels | undefined
  // The code block languages the blocks were decorated for; false before the first run.
  let decoratedMatch: MarkdownCodeBlockMatch | undefined | false = false
  let streamed = false

  // The inputs the last run applied. A streamed delta wakes this effect on every Markdown block in the timeline,
  // so a run that changes nothing must return before it touches the DOM.
  let applied:
    | {
        text: string
        resultText: string | undefined
        ready: boolean
        streaming: boolean
        codeBlocks: MarkdownCodeBlocks | undefined
        match: MarkdownCodeBlockMatch | undefined
        sessionLinks: ((sessionID: string) => string | undefined) | undefined
        projectExists: ((directory: string) => boolean) | undefined
        localFileExists: MarkdownLocalFileExists | undefined
        readImage: ReadMarkdownImage | undefined
        openLocalFile: OpenMarkdownLocalFile | undefined
        labels: { copy: string; copied: string }
      }
    | undefined

  const [projection] = createResource(
    () => {
      if (isServer) return
      const live = local.streaming ?? false

      if (live) streamed = true

      if (!live && !streamed) return

      return { key: owner, text: local.text, live }
    },
    (src) => projectMarkdown(src.key, src.text, src.live),
    { initialValue: pendingProjection("") },
  )

  const currentProjection = () => {
    if (!(local.streaming ?? false) && !streamed) return completedProjection(local.text)

    const value = projection.state === "errored" ? undefined : projection.latest

    if (value?.text === local.text) return value

    return pendingProjection(local.text, value)
  }

  const initial = initialResult(
    local.text,
    local.cacheKey,
    local.streaming ? pendingProjection(local.text) : completedProjection(local.text),
    owner,
  )

  const [html] = createResource(
    () => {
      if (isServer)
        return {
          text: local.text,
          key: local.cacheKey,
          projection: pendingProjection(local.text),
        }

      if (!(local.streaming ?? false) && !streamed)
        return {
          text: local.text,
          key: local.cacheKey,
          projection: completedProjection(local.text),
        }

      // The worker is gone: parse the whole message once so its render fails over to the escaped Markdown instead of
      // leaving a long block empty.
      if (projection.state === "errored")
        return {
          text: local.text,
          key: local.cacheKey,
          projection: completedProjection(local.text),
        }

      const value = projection.latest

      if (!value) return

      // Render what the worker has projected even while a fast stream is ahead of it. Waiting for the projection to
      // match `local.text` left the whole row on synchronous parsing and raw fallbacks whenever the worker trailed.
      return {
        text: value.text,
        key: local.cacheKey,
        projection: value,
      }
    },
    (src): RenderResult | Promise<RenderResult> => {
      if (isServer)
        return {
          text: src.text,
          ready: true,
          blocks: [
            {
              key: "server",
              mode: "full" as const,
              raw: src.text,
              hash: checksum(src.text) ?? "",
              html: fallback(src.text),
            },
          ],
        } satisfies RenderResult

      if (!src.text) return { text: src.text, blocks: [], ready: true } satisfies RenderResult

      if (!streamed && initial.ready && initial.text === src.text) return initial

      const base = src.key ?? (!streamed ? checksum(src.text) : undefined)

      const render = async (block: Block, index: number): Promise<RenderedBlock> => {
        const key = base ? `${base}:${index}:${block.mode}` : undefined
        const blockKey = markdownBlockKey(owner, src.key, index)

        if (block.mode === "code") {
          const cached = completedCode.get(blockKey)

          if (block.complete && cached?.raw === block.raw) return cached

          const result = await code(block.src, block.language, blockKey, block.complete)

          // PMT ISSUE [261225]: count code blocks in document order so the id matches static full renders.
          const codeIndex = src.projection.blocks
            .slice(0, index)
            .filter((entry) => entry.mode === "code").length

          const rendered = {
            key: blockKey,
            id: markdownBlockId(owner, src.key, codeIndex),
            mode: block.mode,
            raw: block.raw,
            hash: String(block.raw.length),
            complete: !!block.complete,
            ...result,
          }

          if (block.complete) completedCode.set(blockKey, rendered)

          return rendered
        }

        if (block.mode === "full") {
          const settled = settledMarkdown.get(blockKey)

          if (settled && (settled.src ?? settled.raw) === block.src) {
            if (key) {
              const cached = getCachedMarkdown(key)

              if (cached) touchCachedMarkdown(key, cached)
            }

            return settled
          }
        }

        const ready = getReadyMarkdown(block, key)
        const entry = ready ?? (await renderCachedMarkdown(block, key, lifetime.signal, blockKey))

        if (block.mode === "full") {
          const settled = {
            key: blockKey,
            mode: block.mode,
            ...entry,
          }

          settledMarkdown.set(blockKey, settled)

          return settled
        }

        return {
          key: blockKey,
          mode: block.mode,
          ...entry,
        }
      }

      // The worker keeps an unchanged block as the same object, so the block the last render made from it is reused.
      // Rendering every block of the answer again on each delta cost a promise and two key strings per block.
      const previous = lastRender?.base === base ? lastRender : undefined

      const queued = src.projection.blocks.map((block, index) =>
        previous?.blocks[index] === block ? previous.rendered[index]! : render(block, index),
      )

      return Promise.all(
        queued.flatMap((item, index) =>
          item instanceof Promise ? [item.then((block) => [index, block] as const)] : [],
        ),
      )
        .then((done) => {
          const resolved = new Map(done)
          const blocks = queued.map((item, index) => (item instanceof Promise ? resolved.get(index)! : item))
          lastRender = { base, blocks: src.projection.blocks, rendered: blocks }

          return { text: src.text, blocks, ready: true } satisfies RenderResult
        })
        .catch(
          () =>
            (lifetime.signal.aborted
              ? { text: src.text, blocks: [], ready: false }
              : {
                  text: src.text,
                  ready: true,
                  blocks: [
                    {
                      key: markdownBlockKey(owner, src.key, 0),
                      mode: "full" as const,
                      raw: src.text,
                      hash: checksum(src.text) ?? "",
                      html: fallback(src.text),
                    },
                  ],
                }) satisfies RenderResult,
        )
    },
    { initialValue: initial },
  )

  let copyCleanup: (() => void) | undefined
  let linkCleanup: (() => void) | undefined
  let sessionLinkCleanup: (() => void) | undefined
  let projectLinkCleanup: (() => void) | undefined
  let fragmentLinkCleanup: (() => void) | undefined
  // PMT ISSUE [261230]: the right-click "copy full path" menu state; set on contextmenu, cleared on close.
  // PMT ISSUE [261231]: "copy full path" copies the host-resolved absolute path; markdown text may be relative.
  const [pathMenu, setPathMenu] = createSignal<PathContextMenu>()

  // PMT ISSUE [261231]: build every path menu row (copy plus host actions) against the absolute path, shared by the
  // native OS menu and the in-page fallback.
  const pathMenuItems = (path: string): PathMenuItem[] => {
    const resolved = markdown?.resolveLocalPath?.(path) ?? path

    return [
      {
        id: "copy-path",
        label: i18n.t("ui.markdown.copyPath"),
        icon: "outline-copy",
        nativeIcon: "copy",
        run: () => void writeClipboard(resolved),
      },
      ...(markdown?.pathActions ?? []).map((action) => ({
        id: action.id,
        label: action.label,
        icon: action.icon,
        nativeIcon: action.nativeIcon,
        run: () => action.run(resolved),
      })),
    ]
  }

  let pathMenuCleanup: (() => void) | undefined

  let readImage: ReadMarkdownImage | undefined
  let images: ReturnType<typeof createMarkdownImages> | undefined

  createEffect(() => {
    const container = root()
    const result = html.latest ?? html()
    const projected = currentProjection()

    const content = local.text
      ? pendingBlocks(
          result,
          projected,
          local.cacheKey,
          owner,
          renderedBlocks,
          streamed && projection.state !== "errored",
        )
      : []

    const codeBlocks = markdown?.codeBlocks
    const match = codeBlocks?.current()
    const sessionLinks = markdown?.sessionTitle
    const projectExists = markdown?.projectExists
    const localFileExists = markdown?.localFileExists
    const providerReadImage = markdown?.readImage
    const openLocalFile = markdown?.openLocalFile

    const labels = {
      copy: i18n.t("ui.message.copy"),
      copied: i18n.t("ui.message.copied"),
    }

    syncDiagramLabels({
      zoomIn: i18n.t("ui.message.diagram.zoomIn"),
      zoomOut: i18n.t("ui.message.diagram.zoomOut"),
      fit: i18n.t("ui.message.diagram.fit"),
      fullscreen: i18n.t("ui.message.diagram.fullscreen"),
      exitFullscreen: i18n.t("ui.message.diagram.exitFullscreen"),
      locate: i18n.t("ui.message.diagram.locate"),
      minimap: i18n.t("ui.message.diagram.minimap"),
    })
    const streaming = local.streaming ?? false
    const ready = !!(result?.ready && result.text === local.text)

    if (!container) return

    if (isServer) return

    // Nothing this run owns changed: keep the DOM as it is instead of deleting and restoring
    // `data-markdown-ready` and rescanning the whole container for every streamed delta.
    if (
      applied !== undefined &&
      applied.text === local.text &&
      applied.resultText === result?.text &&
      applied.ready === ready &&
      applied.streaming === streaming &&
      applied.codeBlocks === codeBlocks &&
      applied.match === match &&
      applied.sessionLinks === sessionLinks &&
      applied.projectExists === projectExists &&
      applied.localFileExists === localFileExists &&
      applied.readImage === providerReadImage &&
      applied.openLocalFile === openLocalFile &&
      applied.labels.copy === labels.copy &&
      applied.labels.copied === labels.copied &&
      content.length === renderedBlocks.length &&
      content.every((block, index) => renderedBlocks[index] === block) &&
      container.hasAttribute("data-markdown-ready") === ready
    )
      return

    applied = {
      text: local.text,
      resultText: result?.text,
      ready,
      streaming,
      codeBlocks,
      match,
      sessionLinks,
      projectExists,
      localFileExists,
      readImage: providerReadImage,
      openLocalFile,
      labels,
    }

    if (readImage !== providerReadImage) {
      images?.dispose()
      readImage = providerReadImage
      images = readImage ? createMarkdownImages(readImage) : undefined
    }

    delete container.dataset.markdownReady

    const plugins =
      codeBlocks && match && (match.render.size > 0 || match.actions.size > 0)
        ? { blocks: codeBlocks, match }
        : undefined

    const redecorate = decoratedMatch !== false && decoratedMatch !== match
    decoratedMatch = match

    if (content.length === 0) {
      renderedBlocks = []
      disposeCodeHosts(container)
      disposeRenderedMarkdown(container)
      container.innerHTML = ""
      images?.update(container)

      if (result?.ready && result.text === local.text) container.dataset.markdownReady = ""

      return
    }

    const nextCodeKeys = new Set(content.filter((block) => block.mode === "code").map((block) => block.key))
    activeCodeKeys.forEach((key) => {
      if (!nextCodeKeys.has(key)) disposeCode(key)
    })
    activeCodeKeys.clear()
    nextCodeKeys.forEach((key) => activeCodeKeys.add(key))

    const pending = content.flatMap((block, index) => {
      const current = container.children[index]

      const check =
        renderedBlocks[index] === block && current instanceof HTMLDivElement
          ? inlineCodeChecks.get(current)?.pending
          : updateBlock(
              container,
              index,
              block,
              labels,
              plugins,
              sessionLinks,
              lifetime.signal,
              localFileExists,
              projectExists,
              // PMT ISSUE [261225]: static code blocks use the same document-order id as streamed code blocks.
              (codeIndex) => markdownBlockId(owner, local.cacheKey, codeIndex),
            )

      return check ? [check] : []
    })

    renderedBlocks = content

    // Blocks kept from earlier runs follow a plugin that starts or stops handling their language.
    if (redecorate)
      container.querySelectorAll<HTMLElement>('[data-component="markdown-code"]').forEach((wrapper) => {
        const code = wrapper.querySelector<HTMLElement>(":scope > pre > code")

        if (code) decorateCode(wrapper, code, wrapper.parentElement?.dataset.markdownComplete !== "false", plugins)
      })

    if (sessionLinks) markSessionLinks(container, sessionLinks)
    markProjectLinks(container, projectExists)

    while (container.children.length > content.length) {
      const child = container.lastElementChild

      if (!child) break
      disposeCodeHosts(child)
      disposeRenderedMarkdown(child)
      child.remove()
    }

    images?.update(container)
    previewImages(container)

    // A button gets the labels of the run that creates it, so the others only need new ones when the language changes.
    // Relabelling every button on each streamed delta re-rendered each one's tooltip and icon button.
    if (appliedLabels?.copy !== labels.copy || appliedLabels?.copied !== labels.copied)
      container
        .querySelectorAll<HTMLElement>('[data-slot="markdown-copy-button"]')
        .forEach((button) => setCopyState(button, labels, button.dataset.copied === "true"))

    appliedLabels = labels

    if (!copyCleanup)
      copyCleanup = setupCodeCopy(container, () => ({
        copy: i18n.t("ui.message.copy"),
        copied: i18n.t("ui.message.copied"),
      }))

    if (!linkCleanup) linkCleanup = setupLocalLinks(container, () => markdown?.openLocalFile)

    if (!sessionLinkCleanup) sessionLinkCleanup = setupSessionLinks(container, () => markdown?.openSession)

    if (!projectLinkCleanup) projectLinkCleanup = setupProjectLinks(container, () => markdown?.openProject)

    if (!fragmentLinkCleanup) fragmentLinkCleanup = setupFragmentLinks(container)

    // PMT ISSUE [261230]: right-clicking a path link offers copying its full path.
    if (!pathMenuCleanup)
      pathMenuCleanup = setupPathContextMenu(container, (menu) => {
        // PMT ISSUE [261231]: the desktop host's native OS menu wins; the in-page menu stays the web fallback.
        void openPathContextMenu(menu, markdown?.showContextMenu, pathMenuItems(menu.path)).then((shown) => {
          if (!shown) setPathMenu(menu)
        })
      })

    container.toggleAttribute("data-local-links", !!openLocalFile)

    if (!result?.ready || result.text !== local.text) return

    if (local.streaming || pending.length === 0) {
      container.dataset.markdownReady = ""

      return
    }

    // Cold timelines already wait for Markdown readiness before measuring and revealing their content. Include
    // path classification so the first visible frame uses the final blue-link styling and padding.
    void Promise.all(pending).then(() => {
      if (lifetime.signal.aborted || renderedBlocks !== content || result.text !== local.text) return
      container.dataset.markdownReady = ""
    })
  })

  onCleanup(() => {
    abort(lifetime)
    images?.dispose()

    if (copyCleanup) copyCleanup()

    if (linkCleanup) linkCleanup()

    if (sessionLinkCleanup) sessionLinkCleanup()

    if (projectLinkCleanup) projectLinkCleanup()

    if (fragmentLinkCleanup) fragmentLinkCleanup()

    if (pathMenuCleanup) pathMenuCleanup()

    const container = root()

    if (container) disposeRenderedMarkdown(container)

    if (streamed) disposeMarkdownProjection(owner)
    activeCodeKeys.forEach(disposeCode)
    completedCode.clear()
    settledMarkdown.clear()
    renderedBlocks = []
  })

  // PMT ISSUE [261230]: a point-anchored context menu beside the markdown root copies a path link's full path.
  return (
    <>
      <div
        data-component="markdown"
        data-streaming={local.streaming ? "" : undefined}
        dir="auto"
        classList={{
          ...local.classList,
          [local.class ?? ""]: !!local.class,
        }}
        ref={setRoot}
        onCopy={copySelection}
        {...others}
      />
      <Show when={pathMenu()}>
        {(menu) => (
          <Menu
            open
            modal={false}
            gutter={4}
            getAnchorRect={() => ({ x: menu().x, y: menu().y, width: 0, height: 0 })}
            onOpenChange={(open) => {
              if (!open) setPathMenu()
            }}
          >
            <Menu.Portal>
              <Menu.Content>
                <For each={pathMenuItems(menu().path)}>
                  {(item) => (
                    <Menu.Item onSelect={item.run}>
                      <Icon name={item.icon} class="text-v2-icon-icon-muted" />
                      {item.label}
                    </Menu.Item>
                  )}
                </For>
              </Menu.Content>
            </Menu.Portal>
          </Menu>
        )}
      </Show>
    </>
  )
}

function pendingBlocks(
  result: RenderResult | undefined,
  projection: Projection | undefined,
  cacheKey: string | undefined,
  owner: string,
  previous: RenderedBlock[],
  hold: boolean,
) {
  if (!result) return []

  if (!projection || result.text === projection.text) return result.blocks

  const initial = !result.ready && result.blocks.length === 1 && result.blocks[0]?.raw === result.text

  return projection.blocks.map((next, index) => {
    const key = markdownBlockKey(owner, cacheKey, index)
    const current = initial ? undefined : result.blocks[index]

    if (current && current.key === key && canReusePendingBlock(current, next)) return current

    const shown = previous[index]

    if (shown && shown.key === key && canReusePendingBlock(shown, next)) return shown

    if (next.mode === "code") {
      const fallbackToken: MarkdownToken = [next.src, ""]

      return {
        key,
        // PMT ISSUE [261225]: pending code blocks already carry their document-order identity.
        id: markdownBlockId(
          owner,
          cacheKey,
          projection.blocks.slice(0, index).filter((entry) => entry.mode === "code").length,
        ),
        mode: next.mode,
        raw: next.raw,
        hash: String(next.raw.length),
        language: next.language ?? "text",
        complete: !!next.complete,
        stable: [],
        generation: 0,
        unstable: [fallbackToken],
      }
    }

    // A plain-text stand-in has no paragraph or list structure, so its height differs from the parsed block and the
    // row changes height the moment the worker answers. Parse the block synchronously when it is small enough: the
    // row then mounts at its final height and the reader never sees it settle.
    const parsed = parseSmallMarkdown(next.src)

    if (parsed !== undefined)
      return {
        key,
        mode: next.mode,
        raw: next.raw,
        src: next.src,
        // Prefixed so a pending block never matches the parsed block's checksum and skips the real render.
        hash: `pending:${checksum(next.src) ?? next.raw.length}`,
        html: sanitizeMarkdown(parsed),
      }

    // Long blocks (or blocks with code, math or HTML) stay on the parser worker, so a delta cannot be parsed
    // synchronously. Keep the most recent rendered version of this block until the worker catches up instead of
    // rebinding it to the raw Markdown and back on every delta, which rebuilds its DOM and reads as the row flashing.
    if (hold) {
      const held = [shown, current]
        .filter(
          (rendered): rendered is Exclude<RenderedBlock, { mode: "code" }> =>
            rendered !== undefined &&
            rendered.key === key &&
            rendered.mode !== "code" &&
            rendered.html !== "" &&
            continuesPendingBlock(rendered, next),
        )
        .sort((a, b) => b.raw.length - a.raw.length)[0]

      if (held) return held
    }

    // Nothing rendered for this block yet: keep its key and slot empty until the worker answers. Showing raw Markdown
    // here is what made long thinking steps flash between source and markup.
    return {
      key,
      mode: next.mode,
      raw: next.raw,
      src: next.src,
      hash: "pending:empty",
      html: "",
    }
  })
}

/** Whether the rendered version is still a prefix of the next block, so holding it cannot show unrelated text. */
function continuesPendingBlock(rendered: Exclude<RenderedBlock, { mode: "code" }>, next: Block) {
  return next.src.startsWith(rendered.raw) || next.raw.startsWith(rendered.raw)
}

function disposeCode(key: string) {
  disposeStreamingCode(key)
}

function updateBlock(
  container: HTMLDivElement,
  index: number,
  block: RenderedBlock,
  labels: CopyLabels,
  plugins: CodePlugins | undefined,
  sessionLinks: ((id: string) => string | undefined) | undefined,
  signal: AbortSignal,
  localFileExists?: MarkdownLocalFileExists,
  projectExists?: (directory: string) => boolean,
  // PMT ISSUE [261225]: the static Markdown path numbers its code blocks with the same identity scheme.
  codeId: (index: number) => string = () => "",
) {
  const current = container.children[index]

  if (block.mode === "code") {
    updateCodeBlock(container, current, block, labels, plugins)

    return
  }

  const existing =
    current instanceof HTMLDivElement && current.dataset.markdownKey === block.key && !renderedCodeTokens.has(current)
      ? current
      : undefined

  if (existing?.dataset.markdownHash === block.hash) {
    // A block that finishes streaming keeps its DOM and the user's selection; only its file paths get checked now.
    if (existing.dataset.markdownMode === "live" && block.mode !== "live") {
      existing.dataset.markdownMode = block.mode

      return markInlineCode(existing, existing, false, signal, localFileExists)
    }

    return inlineCodeChecks.get(existing)?.pending
  }

  const next = existing ?? document.createElement("div")
  // Writing the dataset only on change keeps a streamed delta from logging four attribute mutations
  // for values that did not move.

  if (next.dataset.markdownBlock !== "") next.dataset.markdownBlock = ""

  if (next.dataset.markdownKey !== block.key) next.dataset.markdownKey = block.key

  if (next.dataset.markdownHash !== block.hash) next.dataset.markdownHash = block.hash

  if (next.dataset.markdownMode !== block.mode) next.dataset.markdownMode = block.mode
  next.style.display = "contents"
  const rendered = renderedMarkdown.get(next)
  // Keep live renderers in control of their DOM, including after completion.
  const source = rendered || block.mode === "live" ? document.createElement("div") : next

  if (source === next) disposeCodeHosts(next)
  source.innerHTML = block.html
  const pending = markInlineCode(source, next, block.mode === "live", signal, localFileExists)
  markCodeLinks(source)
  wrapTables(source)

  if (sessionLinks) markSessionLinks(source, sessionLinks)
  markProjectLinks(source, projectExists)
  markExternalLinkFavicons(source)

  if (rendered) {
    rendered.renderer.update(source, rendered.raw !== block.raw)
    rendered.raw = block.raw

    return pending
  }

  if (block.mode === "live") {
    // The node may still hold a static full render with code hosts; release them before replacing its children.
    if (!rendered) disposeCodeHosts(next)
    next.replaceChildren()
    renderedMarkdown.set(next, {
      renderer: createMarkdownRenderer(next, source),
      raw: block.raw,
    })
  }

  if (block.mode !== "live") {
    next.querySelectorAll<HTMLElement>("pre > code").forEach((code, codeIndex) => {
      const pre = code.parentElement!
      const wrapper = document.createElement("div")
      wrapper.dataset.component = "markdown-code"
      applyCodeMetadata(
        wrapper,
        Array.from(code.classList)
          .find((name) => name.startsWith("language-"))
          ?.slice(9),
        codeId(codeIndex),
      )
      pre.replaceWith(wrapper)
      wrapper.appendChild(pre)
      wrapper.appendChild(createCopyButton(labels))
      decorateCode(wrapper, code, true, plugins)
    })
  }

  if (existing) return pending

  if (!current) {
    container.appendChild(next)

    return pending
  }

  disposeCodeHosts(current)
  disposeRenderedMarkdown(current)
  current.replaceWith(next)

  return pending
}

function updateCodeBlock(
  container: HTMLDivElement,
  current: Element | undefined,
  block: Extract<RenderedBlock, { mode: "code" }>,
  labels: CopyLabels,
  plugins: CodePlugins | undefined,
) {
  const existing =
    current instanceof HTMLDivElement && current.dataset.markdownKey === block.key && renderedCodeTokens.has(current)
      ? current
      : undefined

  const next = existing ?? document.createElement("div")
  // Same change-only dataset writes as the generic block path: streaming re-enters here per delta.

  if (next.dataset.markdownBlock !== "") next.dataset.markdownBlock = ""

  if (next.dataset.markdownKey !== block.key) next.dataset.markdownKey = block.key

  if (next.dataset.markdownHash !== block.hash) next.dataset.markdownHash = block.hash
  const complete = block.complete ? "true" : "false"

  if (next.dataset.markdownComplete !== complete) next.dataset.markdownComplete = complete
  next.style.display = "contents"

  const code = existing?.querySelector("code")

  if (code instanceof HTMLElement) {
    const wrapper = code.closest('[data-component="markdown-code"]')

    if (wrapper instanceof HTMLElement) applyCodeMetadata(wrapper, block.language, block.id)

    if (code.className !== `language-${block.language}`) code.className = `language-${block.language}`
    const tokens = [...block.stable, ...block.unstable]

    // Update the spans the code element already holds instead of dropping the tail and rebuilding it:
    // a re-tokenization (a fence closing, a language settling) lands as attribute and character
    // mutations on kept spans, and only genuinely new tokens mount. This is the code counterpart of
    // the prose path's text-level updates.
    while (code.children.length > tokens.length) code.lastElementChild?.remove()
    tokens.forEach((token, index) => {
      // SAFETY: token spans are the only children left here, so an existing slot is one of them.
      const span = code.children[index] as HTMLElement | undefined

      if (!span) {
        code.appendChild(createTokenSpan(token))

        return
      }

      if (sameTokenSpan(span, token)) return

      if (span.getAttribute("style") !== token[1]) span.setAttribute("style", token[1])
      const label = span.firstChild

      if (label instanceof Text) {
        if (label.data !== token[0]) label.data = token[0]

        return
      }

      span.textContent = token[0]
    })
    renderedCodeTokens.set(next, block.language)

    if (wrapper instanceof HTMLElement) decorateCode(wrapper, code, block.complete, plugins)

    return
  }

  const wrapper = document.createElement("div")
  wrapper.setAttribute("data-component", "markdown-code")
  applyCodeMetadata(wrapper, block.language, block.id)
  const pre = document.createElement("pre")
  pre.className = "highlights"
  const codeElement = document.createElement("code")
  codeElement.className = `language-${block.language}`
  ;[...block.stable, ...block.unstable].map(createTokenSpan).forEach((span) => codeElement.appendChild(span))
  pre.appendChild(codeElement)
  wrapper.appendChild(pre)
  wrapper.appendChild(createCopyButton(labels))
  decorateCode(wrapper, codeElement, block.complete, plugins)
  next.appendChild(wrapper)
  renderedCodeTokens.set(next, block.language)

  if (current) {
    disposeCodeHosts(current)
    disposeRenderedMarkdown(current)
    current.replaceWith(next)

    return
  }

  container.appendChild(next)
}

/** Whether an existing token span already renders this token, so its DOM stays untouched. */
function sameTokenSpan(span: HTMLElement, token: MarkdownToken) {
  return span.textContent === token[0] && span.getAttribute("style") === token[1]
}

function createTokenSpan(token: MarkdownToken) {
  const span = document.createElement("span")
  span.setAttribute("style", token[1])
  span.textContent = token[0]

  return span
}
