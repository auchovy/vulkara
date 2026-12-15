import { createMemo, ErrorBoundary, Show, type ParentProps } from "solid-js"
import { CommentsProvider } from "@/composer/comments"
import { FileProvider } from "@/workspaces/files/model"
import { useGlobal } from "@/runtime/server/runtime"
import { LocationProvider } from "@/workspaces/location"
import { ModelsProvider } from "@/providers/models/models"
import { ComposerPersistenceProvider } from "@/composer/persistence"
import { ServerProvider, useServer } from "@/runtime/server/current"
import { ServerConnection } from "@/runtime/server/registry"
import { isServerIncompatible } from "@/runtime/server/health-machine"
import { useTabs, type DraftTab } from "@/shell/tabs/tabs"
import { SessionUIProvider } from "@/shell/routes/session-ui-provider"
import NewSession from "@/new-session/screen"
import { ServerSignedOutPanel, ServerUnavailablePanel } from "@/session/server-unavailable-panel"
import { ErrorPage } from "@/shell/errors/error"
import { SessionPanelFrame, SessionRouteFrame } from "@/session/session-frame"

/** 带服务器和数据 provider 的草稿页；外壳的草稿阶段让它在首页与草稿路由之间保持同一个实例。 */
export function DraftPage(props: { draft: DraftTab }) {
  const global = useGlobal()
  const conn = createMemo(() => global.servers.list().find((item) => ServerConnection.key(item) === props.draft.server))

  return (
    <Show when={`${props.draft.server}\0${props.draft.directory}`} keyed>
      <Show when={conn()} keyed>
        {(conn) => (
          <ServerProvider
            conn={conn}
            signedOut={
              <SessionRouteFrame padded>
                <SessionPanelFrame raised>
                  <ServerSignedOutPanel conn={conn} />
                </SessionPanelFrame>
              </SessionRouteFrame>
            }
          >
            <ResolvedDraftContent draft={props.draft} />
          </ServerProvider>
        )}
      </Show>
    </Show>
  )
}

function ResolvedDraftContent(props: { draft: DraftTab }) {
  const server = useServer()
  const tabs = useTabs()

  return (
    <Show
      when={!isServerIncompatible(server.health)}
      fallback={
        <SessionRouteFrame padded>
          <SessionPanelFrame raised>
            <ServerUnavailablePanel
              reason="incompatible"
              onClose={() => {
                const index = tabs.store.findIndex((tab) => tab.type === "draft" && tab.draftID === props.draft.draftID)

                if (index !== -1) tabs.closeTab(index)
              }}
            />
          </SessionPanelFrame>
        </SessionRouteFrame>
      }
    >
      <ErrorBoundary
        fallback={(error) => (
          <SessionRouteFrame padded>
            <SessionPanelFrame raised>
              <ErrorPage error={error} />
            </SessionPanelFrame>
          </SessionRouteFrame>
        )}
      >
        <ModelsProvider directory={props.draft.directory}>
          <LocationProvider directory={props.draft.directory}>
            <SessionUIProvider directory={props.draft.directory} server={props.draft.server}>
              <DraftProviders draftID={props.draft.draftID}>
                <NewSession draftId={props.draft.draftID} />
              </DraftProviders>
            </SessionUIProvider>
          </LocationProvider>
        </ModelsProvider>
      </ErrorBoundary>
    </Show>
  )
}

// The draft page only renders the prompt composer.
// FileProvider and CommentsProvider stay because Composer uses file search and comment context.
function DraftProviders(props: ParentProps<{ draftID: string }>) {
  return (
    <FileProvider>
      <ComposerPersistenceProvider draftID={props.draftID}>
        <CommentsProvider>{props.children}</CommentsProvider>
      </ComposerPersistenceProvider>
    </FileProvider>
  )
}
