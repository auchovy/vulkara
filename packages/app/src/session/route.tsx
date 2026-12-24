import {
  ErrorBoundary,
  createEffect,
  createMemo,
  Match,
  on,
  onCleanup,
  Show,
  Switch,
  untrack,
  useContext,
  type ParentProps,
} from "solid-js"
import { Title } from "@solidjs/meta"
import { RouterContext, useParams } from "@solidjs/router"
import { createStore } from "solid-js/store"
import { makeEventListener } from "@solid-primitives/event-listener"
import { createMediaQuery } from "@solid-primitives/media"
import { DataProvider } from "@vulkara/session-ui/context"
import { SessionUserMessage } from "@vulkara/session-ui/message"
import { TextShimmer } from "@vulkara/ui/text-shimmer"
import { base64Encode } from "@vulkara/util/encode"
import { isFallbackTitle } from "@vulkara/util/session-title-fallback"
import { CommentsProvider } from "@/composer/comments"
import { readPromptPresentation } from "@/composer/comment-note"
import { FileProvider } from "@/workspaces/files/model"
import { LocationProvider } from "@/workspaces/location"
import { ModelsProvider } from "@/providers/models/models"
import { useProviders } from "@/providers/catalog/providers"
import { useLanguage } from "@/runtime/i18n/language"
import { useNotification } from "@/shell/notifications/notification"
import { ComposerPersistenceProvider } from "@/composer/persistence"
import { ServerProvider, useData, useServer } from "@/runtime/server/current"
import { useGlobal } from "@/runtime/server/runtime"
import { ServerConnection } from "@/runtime/server/registry"
import { useSettingsCommand } from "@/settings/command"
import { useSettings } from "@/settings/model"
import { SessionUIProvider } from "@/shell/routes/session-ui-provider"
import { useTabs, type PendingSession } from "@/shell/tabs/tabs"
import { requireServerKey } from "@/shell/routes/session"
import { ErrorPage } from "@/shell/errors/error"
import { useSessionModel } from "./model"
import { SessionPendingSkeleton } from "./session-pending-skeleton"
import { SessionPanelFrame } from "./session-frame"
import { SessionPanelHead } from "./session-panel-head"
import { SessionIdentityHeader } from "./session-identity-header"
import { ServerSignedOutPanel, ServerUnavailablePanel } from "./server-unavailable-panel"
import { SessionErrorFallback, SessionNotFoundPanel } from "./route-error"
import { sessionRouteView } from "./resolution-machine"
import { createSessionResolution } from "./session-resolution"
import { useSessionKey } from "./session-layout"
import {
  SessionLayerContext,
  setSelectedSessionKey,
  useSelectedSessionKey,
  useSessionLayerActive,
} from "./selection"
import { SessionScreenView } from "./screen"
import { PreparingComposer } from "./preparing-composer"

export function TargetSessionRouteContent() {
  const params = useParams<{ serverKey: string; id: string }>()
  const data = useData()
  const server = useServer()
  const tabs = useTabs()
  const directory = createMemo(() => data.session.get(params.id)?.location.directory)

  return (
    <>
      <MarkSessionViewed sessionID={() => params.id} />
      <SessionDocumentTitle sessionID={() => params.id} />
      <ModelsProvider directory={directory()}>
        <TargetSessionSettingsCommand />
        <SessionRouteErrorBoundary sessionID={params.id} serverKey={requireServerKey(params.serverKey)}>
          <Show when={tabs.pendingSession(server.key, params.id)} fallback={<ResolvedTargetSessionRoute />}>
            {(pending) => <PreparingSession sessionID={params.id} pending={pending()} />}
          </Show>
        </SessionRouteErrorBoundary>
      </ModelsProvider>
    </>
  )
}

function PreparingSession(props: { sessionID: string; pending: PendingSession }) {
  const language = useLanguage()
  const providers = useProviders(() => props.pending.draft.directory)
  const settings = useSettings()

  return (
    <SessionStatePanel>
      <SessionStateHead sessionID={props.sessionID} directory={props.pending.draft.directory} />
      <DataProvider
        directory={props.pending.draft.directory}
        agents={settings.visibility.customAgents()}
        data={{
          session: [],
          session_status: {},
          session_diff: {},
          provider: { all: providers.all(), default: providers.default(), connected: [] },
        }}
      >
        <div data-component="session-preparing" data-scrollable class="min-h-0 flex-1 overflow-y-auto">
          <SessionIdentityHeader sessionID={props.sessionID} />
          <div class="mx-auto w-full min-w-0 px-4 pb-5 md:max-w-session md:px-6">
            <SessionUserMessage
              sessionID={props.sessionID}
              message={props.pending.message}
              comments={readPromptPresentation(props.pending.message.metadata)?.comments}
              historicalAgent={props.pending.selection.agent}
              historicalModel={{
                id: props.pending.selection.model.modelID,
                providerID: props.pending.selection.model.providerID,
                variant: props.pending.selection.variant,
              }}
            />
            <div
              role="status"
              class="mt-3 flex flex-col gap-1 text-[15px] font-medium leading-[var(--line-height-compact)] text-v2-text-text-muted"
            >
              <TextShimmer text={language.t(props.pending.view().status)} active />
              <span class="text-[13px] font-regular text-v2-text-text-faint">
                {language.t(
                  props.pending.view().preparingMcp
                    ? "session.new.preparing.mcp"
                    : "session.new.preparing.description",
                )}
              </span>
            </div>
          </div>
        </div>
        <PreparingComposer pending={props.pending} />
      </DataProvider>
    </SessionStatePanel>
  )
}

function TargetSessionSettingsCommand() {
  useSettingsCommand()

  return null
}

// Session resolution never throws; this only catches render crashes. Every session tab on a server
// shares the route, so a crash belongs to one target and clears when the tab changes.
function SessionRouteErrorBoundary(props: ParentProps<{ sessionID?: string; serverKey?: ServerConnection.Key }>) {
  return (
    <ErrorBoundary
      fallback={(error, reset) => {
        createEffect(on([() => props.serverKey, () => props.sessionID], reset, { defer: true }))

        return (
          <SessionStatePanel>
            <SessionErrorFallback error={error} sessionID={props.sessionID} serverKey={props.serverKey} />
          </SessionStatePanel>
        )
      }}
    >
      {props.children}
    </ErrorBoundary>
  )
}

function ResolvedTargetSessionRoute() {
  const params = useParams<{ id: string }>()
  const server = useServer()
  const tabs = useTabs()
  const data = useData()

  const resolution = createSessionResolution(
    () => params.id,
    () => data.session,
    { children: true, connected: () => server.ctx.sdk.connection.status() === "connected" },
  )

  const view = createMemo(() => sessionRouteView(resolution.state(), server.health))

  // Kept once the session leaves `ready`: the session providers can still read it while the route
  // swaps them out, where a narrowed <Match> value would throw a stale read.
  const directory = createMemo((previous: string) => {
    const current = view()

    return current.type === "ready" ? current.session.location.directory : previous
  }, "")

  const failure = createMemo(() => {
    const current = view()

    return current.type === "error" ? current : undefined
  })

  const closeTab = () => tabs.removeSessionTab({ server: server.key, sessionId: params.id })

  return (
    <Switch>
      <Match when={view().type === "incompatible"}>
        <SessionStatePanel>
          <ServerUnavailablePanel reason="incompatible" onClose={closeTab} />
        </SessionStatePanel>
      </Match>
      {/* Not keyed: the layer that holds this view stays mounted while another session is routed, so the screen
          and its providers are created once per opened session instead of once per visit. */}
      <Match when={view().type === "ready"}>
        <LocationProvider directory={directory()}>
          <ReadySessionRouteView directory={directory()} serverKey={server.key} />
        </LocationProvider>
      </Match>
      <Match when={view().type === "not-found"}>
        <SessionStatePanel>
          <SessionNotFoundPanel sessionID={params.id} serverKey={server.key} onRetry={resolution.retry} />
        </SessionStatePanel>
      </Match>
      <Match when={failure()} keyed>
        {(value) => (
          <SessionStatePanel>
            <ErrorPage error={value.error} />
          </SessionStatePanel>
        )}
      </Match>
      <Match when={view().type === "unreachable"}>
        <SessionStatePanel>
          <ServerUnavailablePanel reason="unreachable" onClose={closeTab} />
        </SessionStatePanel>
      </Match>
      <Match when={view().type === "resolving"}>
        <PendingSessionState sessionID={params.id} />
      </Match>
    </Switch>
  )
}

// The layer around this component is the one the shell's stage keeps mounted across switches. Becoming the routed
// session again is the equivalent of being mounted for the first time: the landing re-arms from this signal, and
// the hidden layer is already laid out at its own size, so the restore lands without the jump that followed a move.
function ReadySessionRouteView(props: { directory: string; serverKey: ServerConnection.Key }) {
  const { sessionKey } = useSessionKey()
  const active = useSessionLayerActive()
  const selected = useSelectedSessionKey()

  createEffect(() => {
    if (!active()) return

    const key = untrack(sessionKey)

    setSelectedSessionKey(key)
    // A later layer's activation may already have announced its own key; only clear the one this layer announced.
    onCleanup(() => {
      if (untrack(selected) === key) setSelectedSessionKey(undefined)
    })
  })

  return (
    <SessionUIProvider directory={props.directory} server={props.serverKey}>
      <TargetSessionPage />
    </SessionUIProvider>
  )
}

function PendingSessionState(props: { sessionID: string }) {
  return (
    <SessionStatePanel>
      <SessionStateHead sessionID={props.sessionID} />
      <div data-component="session-pending" data-scrollable class="min-h-0 flex-1 overflow-y-auto">
        <SessionIdentityHeader sessionID={props.sessionID} />
        <SessionPendingSkeleton />
      </div>
    </SessionStatePanel>
  )
}

function SessionStatePanel(props: ParentProps) {
  return (
    <div class="flex min-h-0 flex-1 ps-0 pe-[var(--shell-inline-inset,8px)] pb-[var(--shell-bottom-inset,8px)] pt-[var(--shell-top-inset,8px)]">
      <SessionPanelFrame raised>{props.children}</SessionPanelFrame>
    </div>
  )
}

// The Windows panel head sits above the scrolling state panel, so the content never starts at the window's
// top edge and then drops below the head when the session resolves.
function SessionStateHead(props: { sessionID: string; directory?: string }) {
  const data = useData()
  const server = useServer()
  const isDesktop = createMediaQuery("(min-width: 768px)")
  const info = createMemo(() => data.session.get(props.sessionID))
  const directory = () => info()?.location.directory ?? props.directory

  const project = createMemo(() => {
    const session = info()

    if (session) return server.ctx.projects.forSession(session)
    const current = directory()

    return current ? server.ctx.projects.forDirectory(current) : undefined
  })

  return (
    <Show when={isDesktop()}>
      <SessionPanelHead title={info()?.title} directory={directory()} project={project()} />
    </Show>
  )
}

function TargetSessionPage() {
  return (
    // These providers select their scoped state reactively and retain bounded caches,
    // so keep their owners alive while navigating between workspaces on this server.
    <FileProvider>
      <ComposerPersistenceProvider>
        <CommentsProvider>
          <SessionPage />
        </CommentsProvider>
      </ComposerPersistenceProvider>
    </FileProvider>
  )
}

function SessionPage() {
  const session = useSessionModel()

  return <SessionScreenView session={session} />
}

function MarkSessionViewed(props: { sessionID: () => string | undefined }) {
  const notification = useNotification()
  const active = useSessionLayerActive()
  const [focus, setFocus] = createStore({ window: document.hasFocus() })
  const update = () => setFocus("window", document.hasFocus())
  makeEventListener(window, "focus", update)
  makeEventListener(window, "blur", update)
  makeEventListener(document, "visibilitychange", update)

  // Viewed state is shared by every client, so only a focused window reports what its user has seen. A parked
  // layer outlives its route, so a reply finishing in the background must not mark its session read.
  // markViewed reads the session's idle watermark, so a turn finishing while it stays open re-runs this.
  createEffect(() => {
    const sessionID = props.sessionID()

    if (!sessionID || !active() || !focus.window) return
    notification.session.markViewed(sessionID)
  })

  return null
}

// Browser tabs and desktop windows are otherwise indistinguishable, so name them after the open session.
function SessionDocumentTitle(props: { sessionID: () => string }) {
  const data = useData()

  const title = createMemo(() => {
    const value = data.session.get(props.sessionID())?.title

    return isFallbackTitle(value) ? undefined : value
  })

  // Keyed: <Title> reads its text inside a meta effect, which would hit a stale Show accessor once the session is deleted.
  return (
    <Show when={title()} keyed>
      {(value) => <Title>{`${value} · Vulkara`}</Title>}
    </Show>
  )
}

/**
 * One session screen, as the shell's stage mounts it.
 *
 * The layer outlives the route, so `useParams()` cannot read the router's one live params object: a parked layer
 * would answer with whichever session is routed now, and its request effects would fire for that session. Pin them
 * to the session this layer renders. The location stays live on purpose — the timeline reads `location.state` to
 * reveal a message, and that belongs to the navigation, not to the layer.
 */
export function SessionLayer(props: { server: ServerConnection.Key; sessionID: string; active: boolean }) {
  const router = useContext(RouterContext)

  if (!router) return null

  return (
    <RouterContext.Provider
      value={{ ...router, params: { serverKey: base64Encode(props.server), id: props.sessionID } }}
    >
      <SessionLayerContext.Provider value={() => props.active}>
        <TargetServerRoute server={props.server}>
          <TargetSessionRouteContent />
        </TargetServerRoute>
      </SessionLayerContext.Provider>
    </RouterContext.Provider>
  )
}

function TargetServerRoute(props: ParentProps<{ server: ServerConnection.Key }>) {
  const global = useGlobal()

  // The registry merges stored and provided connections into fresh objects whenever any of its inputs are written,
  // including writes that leave this server's connection unchanged (a session switch touches the store). The keyed
  // Show below remounts the whole subtree on an identity change, so the memo only moves on a content change.
  const connection = createMemo(
    () => global.servers.list().find((item) => ServerConnection.key(item) === props.server),
    undefined,
    {
      equals: (previous, next) =>
        previous === next ||
        (!!previous &&
          !!next &&
          ServerConnection.key(previous) === ServerConnection.key(next) &&
          JSON.stringify(previous) === JSON.stringify(next)),
    },
  )

  return (
    <Show when={connection()} keyed>
      {(connection) => (
        <ServerProvider
          conn={connection}
          signedOut={
            <SessionStatePanel>
              <ServerSignedOutPanel conn={connection} />
            </SessionStatePanel>
          }
        >
          {props.children}
        </ServerProvider>
      )}
    </Show>
  )
}
