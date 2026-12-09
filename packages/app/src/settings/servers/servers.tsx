import { Button } from "@vulkara/ui/button"
import { useDialog } from "@vulkara/ui/context/dialog"
import { createMemo, For, Show, type Component } from "solid-js"
import { ServerRowMenu } from "@/servers/registry/row-menu"
import { ServerHealthIndicator } from "@/servers/registry/row"
import { PluginServerRow } from "@/servers/registry/plugin-row"
import { AddServerMenu } from "@/servers/registry/add-menu"
import { useLanguage } from "@/runtime/i18n/language"
import { ServerConnection } from "@/runtime/server/registry"
import { isServerFailed, isServerUnauthorized } from "@/runtime/server/health-machine"
import { useServerCollectionController } from "@/servers/registry/controller"
import { DialogServer } from "@/servers/connect/dialog"
import { SettingsList } from "@/settings/list"
import { ShellSetting } from "@/settings/general/general"
import { createServerShellController } from "@/settings/general/controllers"
import type { SettingsServer } from "./inventory"
import { SettingsPageHeader } from "@/settings/page-header"
import "@/settings/settings.css"

/** The only server's connection and preferences. */
export const SettingsServerGeneral: Component<{ entry: SettingsServer; onAddServer: () => void }> = (props) => {
  const language = useLanguage()
  const controller = useServerCollectionController()
  const health = createMemo(() => controller.collection.health()[props.entry.key])

  return (
    <>
      <SettingsServersHeader title={language.t("settings.section.server")} onAddServer={props.onAddServer} />

      <div class="settings-tab-body settings-tab-body--sectioned">
        <section
          class="settings-section settings-server-connection"
          data-component="settings-server-connection"
          aria-labelledby="settings-server-connection-title"
        >
          <h3 id="settings-server-connection-title" class="settings-section-title">
            {language.t("settings.server.section.connection")}
          </h3>
          <SettingsList>
            <ServerConnectionRow entry={props.entry} />
          </SettingsList>
        </section>

        <Show when={props.entry.connection && !isServerFailed(health()) ? props.entry.connection : undefined} keyed>
          {(server) => (
            <section class="settings-section" aria-labelledby="settings-server-preferences-title">
              <h3 id="settings-server-preferences-title" class="settings-section-title">
                {language.t("settings.tab.preferences")}
              </h3>
              <SettingsList>
                <ServerShell server={server} />
              </SettingsList>
            </section>
          )}
        </Show>
      </div>
    </>
  )
}

/** Every server, each with its connection and terminal shell. */
export const SettingsServerList: Component<{
  servers: readonly SettingsServer[]
  /** The server whose shell row search results reveal. */
  selected?: string
  onAddServer: () => void
  onServerChange: (server: ServerConnection.Any) => void
}> = (props) => {
  const language = useLanguage()
  const controller = useServerCollectionController()

  return (
    <>
      <SettingsServersHeader title={language.t("settings.tab.servers")} onAddServer={props.onAddServer} />

      <div class="settings-tab-body settings-tab-body--sectioned">
        <For each={props.servers}>
          {(entry) => (
            <section
              class="settings-section settings-server-connection"
              data-component="settings-server-connection"
              data-current={entry.key === props.selected ? "" : undefined}
              aria-labelledby={`settings-server-${entry.key}`}
            >
              <h3
                id={`settings-server-${entry.key}`}
                class="settings-section-title"
                dir="auto"
                title={entry.name}
              >
                {entry.name}
              </h3>
              <SettingsList>
                <ServerConnectionRow
                  entry={entry}
                  current={entry.key === props.selected}
                  showName={false}
                  onServerChange={props.onServerChange}
                />
                <Show
                  when={
                    entry.connection && !isServerFailed(controller.collection.health()[entry.key])
                      ? entry.connection
                      : undefined
                  }
                  keyed
                >
                  {(server) => (
                    <ServerShell
                      server={server}
                      action={entry.key === props.selected ? undefined : `settings-shell:${entry.key}`}
                    />
                  )}
                </Show>
              </SettingsList>
            </section>
          )}
        </For>
      </div>
    </>
  )
}

function SettingsServersHeader(props: { title: string; onAddServer: () => void }) {
  const language = useLanguage()

  return (
    <SettingsPageHeader
      title={props.title}
      description={language.t("settings.servers.description")}
      actions={<AddServerMenu onAddServer={props.onAddServer} />}
    />
  )
}

function ServerConnectionRow(props: {
  entry: SettingsServer
  current?: boolean
  /** The list card names the server in its own heading, so the row only repeats it for a single server. */
  showName?: boolean
  onServerChange?: (server: ServerConnection.Any) => void
}) {
  const dialog = useDialog()
  const language = useLanguage()
  const controller = useServerCollectionController()
  const health = createMemo(() => controller.collection.health()[props.entry.key])

  const edit = (server: ServerConnection.Http) =>
    void dialog.push(() => <DialogServer mode="edit" server={server} onSave={props.onServerChange} />)

  // An HTTP server that rejects its saved credentials signs in again through the edit dialog.
  const signedOut = (server: ServerConnection.Any) =>
    server.type === "http" && isServerUnauthorized(health()) ? server : undefined

  return (
    <Show
      when={props.entry.source?.entry.row ? props.entry.key : undefined}
      keyed
      fallback={
        <Show when={props.entry.connection}>
          {(server) => (
            <div class="settings-servers-row">
              <div class="settings-servers-lead">
                <ServerHealthIndicator health={health()} />
                <div class="settings-servers-copy">
                  <Show when={props.showName !== false || props.current}>
                    <div class="settings-servers-name-line">
                      <Show when={props.showName !== false}>
                        <bdi class="settings-servers-name" dir="auto" title={props.entry.name}>
                          {props.entry.name}
                        </bdi>
                      </Show>
                      <Show when={props.current}>
                        <span class="settings-servers-current">{language.t("settings.servers.current")}</span>
                      </Show>
                    </div>
                  </Show>
                  <Show when={ServerConnection.http(server())?.url}>
                    {(url) => (
                      <bdi class="settings-servers-meta" dir="ltr" title={url()}>
                        {url()}
                      </bdi>
                    )}
                  </Show>
                </div>
              </div>
              <div class="settings-servers-actions">
                <Show when={signedOut(server())}>
                  {(http) => (
                    <Button size="small" variant="neutral" onClick={() => edit(http())}>
                      {language.t("server.action.authenticate")}
                    </Button>
                  )}
                </Show>
                <ServerRowMenu server={server()} domain={controller} onEdit={edit} />
              </div>
            </div>
          )}
        </Show>
      }
    >
      {(key) => <PluginServerRow server={key} controller={controller} />}
    </Show>
  )
}

function ServerShell(props: { server: ServerConnection.Any; action?: string }) {
  const controller = createServerShellController(() => props.server)

  return <ShellSetting controller={controller} action={props.action} />
}
