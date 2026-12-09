import { useI18n } from "@vulkara/ui/context/i18n"
import { FileIcon } from "@vulkara/ui/file-icon"
import { Icon } from "@vulkara/ui/icon"
import type { IconName } from "@vulkara/ui/icons/catalog"
import { type JSX, createMemo, For, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { SiteIcon } from "../sources/site-icon"
import { referenceKey, type Reference } from "./references"
import "../sources/sources.css"
import "./references.css"

/** The References panel's title in its side-panel tab. */
export function ReferencesTitle() {
  const i18n = useI18n()

  return (
    <div class="flex min-w-0 items-center gap-1.5">
      <Icon name="library" class="shrink-0" />
      <span class="truncate">{i18n.t("ui.references.title")}</span>
    </div>
  )
}

/** A turn's references, grouped by where they came from. `onOpen` follows a file or web source. */
export function ReferencesPanel(props: {
  references: readonly Reference[]
  onOpenFile: (path: string) => void
  onOpenWeb: (url: string) => void
}) {
  const i18n = useI18n()
  const [open, setOpen] = createStore<Record<string, boolean | undefined>>({})

  const groups = createMemo(() =>
    (["memory", "knowledge", "document", "web"] as const).flatMap((kind) => {
      const entries = props.references.filter((reference) => reference.kind === kind)

      return entries.length > 0 ? [{ kind, entries }] : []
    }),
  )

  const toggle = (reference: Reference) => setOpen(referenceKey(reference), !open[referenceKey(reference)])

  return (
    <div data-component="references-panel">
      <Show
        when={groups().length > 0}
        fallback={<p data-slot="references-empty">{i18n.t("ui.references.empty")}</p>}
      >
        <For each={groups()}>
          {(group) => (
            <section data-slot="references-group">
              <h2 data-slot="references-group-title">
                <Icon name={groupIcon(group.kind)} size="small" />
                <span>{groupLabel(i18n.t, group.kind)}</span>
              </h2>
              <For each={group.entries}>
                {(reference) => (
                  <ReferenceRow
                    reference={reference}
                    open={open[referenceKey(reference)] ?? false}
                    toggle={() => toggle(reference)}
                    onOpenFile={props.onOpenFile}
                    onOpenWeb={props.onOpenWeb}
                  />
                )}
              </For>
            </section>
          )}
        </For>
      </Show>
    </div>
  )
}

function ReferenceRow(props: {
  reference: Reference
  open: boolean
  toggle: () => void
  onOpenFile: (path: string) => void
  onOpenWeb: (url: string) => void
}) {
  const i18n = useI18n()

  switch (props.reference.kind) {
    case "memory":
      return (
        <DisclosureRow
          icon={<Icon name="answer-memory" size="small" />}
          tint="memory"
          title={firstLine(props.reference.text)}
          detail={memoryDetail(i18n.t, props.reference)}
          text={props.reference.text}
          open={props.open}
          toggle={props.toggle}
        />
      )
    case "knowledge":
      return (
        <DisclosureRow
          icon={<Icon name="tool-knowledge_search" size="small" />}
          tint="knowledge"
          title={basename(props.reference.path)}
          detail={`${props.reference.library} · ${i18n.t("ui.references.part", { part: props.reference.part })}`}
          text={props.reference.text}
          open={props.open}
          toggle={props.toggle}
        />
      )
    case "document": {
      const path = props.reference.path

      return (
        <LinkRow
          icon={<FileIcon node={{ path, type: "file" }} />}
          title={basename(path)}
          detail={path}
          open={() => props.onOpenFile(path)}
        />
      )
    }

    case "web": {
      const url = props.reference.url
      const site = props.reference.site

      return (
        <LinkRow
          icon={<SiteIcon site={site} host={site} mode="letters" />}
          title={props.reference.title ?? url}
          detail={site}
          open={() => props.onOpenWeb(url)}
        />
      )
    }
  }
}

function DisclosureRow(props: {
  icon: JSX.Element
  tint?: "memory" | "knowledge"
  title: string
  detail?: string
  text: string
  open: boolean
  toggle: () => void
}) {
  return (
    <div data-slot="references-entry" data-open={props.open ? "" : undefined}>
      <button type="button" data-slot="references-row" aria-expanded={props.open} onClick={props.toggle}>
        <span data-slot="references-icon" data-tint={props.tint}>
          {props.icon}
        </span>
        <span data-slot="references-text">
          <span data-slot="references-title">{props.title}</span>
          <Show when={props.detail}>{(detail) => <span data-slot="references-detail">{detail()}</span>}</Show>
        </span>
      </button>
      <Show when={props.open}>
        <p data-slot="references-body">{props.text}</p>
      </Show>
    </div>
  )
}

function LinkRow(props: { icon: JSX.Element; title: string; detail: string; open: () => void }) {
  return (
    <button type="button" data-slot="references-row" onClick={props.open}>
      <span data-slot="references-icon">{props.icon}</span>
      <span data-slot="references-text">
        <span data-slot="references-title">{props.title}</span>
        <span data-slot="references-detail">{props.detail}</span>
      </span>
    </button>
  )
}

function groupIcon(kind: Reference["kind"]): IconName {
  switch (kind) {
    case "memory":
      return "answer-memory"
    case "knowledge":
      return "tool-knowledge_search"
    case "document":
      return "file-document"
    case "web":
      return "globe"
  }
}

function groupLabel(t: ReturnType<typeof useI18n>["t"], kind: Reference["kind"]) {
  switch (kind) {
    case "memory":
      return t("ui.references.memory")
    case "knowledge":
      return t("ui.references.knowledge")
    case "document":
      return t("ui.references.documents")
    case "web":
      return t("ui.references.web")
  }
}

function memoryDetail(t: ReturnType<typeof useI18n>["t"], reference: Extract<Reference, { kind: "memory" }>) {
  return [scopeLabel(t, reference.scope), ...reference.tags].filter((value) => value).join(" · ")
}

function scopeLabel(t: ReturnType<typeof useI18n>["t"], scope: string | undefined) {
  switch (scope) {
    case "project":
      return t("ui.references.scope.project")
    case "global":
      return t("ui.references.scope.global")
    default:
      return scope
  }
}

function basename(path: string) {
  return path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1) || path
}

function firstLine(text: string) {
  return text.split("\n").find((line) => line.trim())?.trim() ?? text
}
