import type { HomeScrollController } from "../scroll"
import type { HomeSessionSearchController } from "./search"
import type { HomeSessionsController } from "./controller"
import { HomeSessionsView } from "./view"
import { Show } from "solid-js"

export function HomeSessions(props: {
  sessions: HomeSessionsController
  search: HomeSessionSearchController
  scroll: HomeScrollController
  projectCount: number
  onAddProject: () => void
}) {
  return (
    <Show when={props.sessions.session.server()}>
      {(server) => (
        <HomeSessionsView
          language={props.sessions.copy.language}
          groups={props.sessions.data.groups()}
          projectCount={props.projectCount}
          state={props.sessions.data.state()}
          onRetry={props.sessions.data.retry}
          onAddProject={props.onAddProject}
          desktop={props.sessions.platform.desktop}
          location={props.sessions.location.value}
          onRevealLocations={props.sessions.location.sync}
          showProjectName={props.sessions.session.showProjectName()}
          server={server()}
          canCreateSession={props.sessions.session.canCreate()}
          searchValue={props.search.query.value()}
          searchPlaceholder={props.search.query.placeholder()}
          searchOpen={props.search.query.open()}
          searchLoading={props.search.result.loading()}
          searchResults={props.search.result.list()}
          searchActive={props.search.result.active()}
          searchNoResultsLabel={props.search.result.noResultsLabel()}
          titleOpacity={props.scroll.header.titleOpacity}
          isOpenTab={props.sessions.tab.isOpen}
          onCreateSession={props.sessions.session.create}
          onOpenSession={props.sessions.session.open}
          onArchiveSession={props.sessions.session.archive}
          onUnarchiveSession={props.sessions.session.unarchive}
          onRenameSession={props.sessions.session.rename}
          onSessionSettings={props.sessions.session.settings}
          onExportSession={props.sessions.session.export}
          onFleetStatus={props.sessions.session.share.status}
          onShareSession={props.sessions.session.share.session}
          isPinned={props.sessions.session.pin.isPinned}
          onTogglePin={props.sessions.session.pin.toggle}
          onDeleteSession={props.sessions.session.showDelete}
          onSetHoverTarget={props.scroll.viewport.setHoverTarget}
          onSetThumbTrack={props.scroll.viewport.setThumbTrack}
          onSetContent={props.scroll.header.setContent}
          onSetHeader={props.scroll.header.setHeader}
          onWheel={props.scroll.viewport.containWheel}
          onSetSearchRoot={props.search.element.setRoot}
          onSetSearchInput={props.search.element.setInput}
          onSetSearchList={props.search.element.setList}
          onSearchFocus={props.search.query.focus}
          onSearchInput={props.search.query.input}
          onSearchClose={props.search.query.close}
          onSearchMove={props.search.result.move}
          onSearchSelectActive={props.search.result.selectActive}
          onSearchHighlight={props.search.result.highlight}
          onSearchSelect={props.search.result.select}
        />
      )}
    </Show>
  )
}
