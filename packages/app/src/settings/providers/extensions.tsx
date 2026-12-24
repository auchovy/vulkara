import { Predicate } from "effect"
import type { ConfigEntry } from "@vulkara/client/promise"
import { Component, For, Show, createEffect, createMemo, onCleanup, type JSX } from "solid-js"
import { createQuery } from "@tanstack/solid-query"
import { useDialog } from "@vulkara/ui/context/dialog"
import { Button } from "@vulkara/ui/button"
import { Icon } from "@vulkara/ui/icon"
import { IconButton } from "@vulkara/ui/icon-button"
import { Switch } from "@vulkara/ui/switch"
import { Tabs } from "@vulkara/ui/tabs"
import { Loader } from "@vulkara/ui/loader"
import { TruncatedText } from "@vulkara/ui/truncated-text"
import { useLanguage } from "@/runtime/i18n/language"
import { useData } from "@/runtime/server/current"
import { useServerSDK } from "@/runtime/server/client"
import { useMcpToggle } from "@/providers/connect/mcp"
import { DialogMcp } from "@/providers/connect/mcp-dialog"
import { DialogAddExtension } from "@/settings/extensions/dialog"
import { lspDraft, mcpDraft, type LspServerConfig, type McpServerConfig } from "@/settings/extensions/draft"
import { DialogMcpTools } from "@/settings/extensions/tools-dialog"
import { SettingsList } from "@/settings/list"
import { configuredLanguageServers } from "@/settings/workspaces/project-lsp"
import type { SettingsView } from "@/settings/surface"
import { SettingsPageHeader } from "@/settings/page-header"
import "@/settings/settings.css"
import "@/shell/search-list.css"

const statusLabels = {
  connected: "mcp.status.connected",
  failed: "mcp.status.failed",
  needs_auth: "mcp.status.needs_auth",
  disabled: "mcp.status.disabled",
} as const

export const SettingsExtensions: Component<{
  directory?: string
  subtab?: SettingsView["subtab"]
  onSubtab: (value: SettingsView["subtab"]) => void
  headerAction?: JSX.Element
}> = (props) => {
  const language = useLanguage()
  const serverSdk = useServerSDK()
  const data = useData()
  const dialog = useDialog()
  // MCP connections are per Location, so read and toggle them where the active session runs, as the CLI does. The
  // names come from the default Location so this page lists only the servers available to all projects.
  const location = () => (props.directory ? { directory: props.directory } : data.location.default())
  const toggleMcp = useMcpToggle(() => props.directory)

  // The synced lists follow mcp.status.changed, so a finished sign-in shows up without a refetch.
  createEffect(() => {
    if (serverSdk.connection.status() !== "connected") return
    void data.location.mcp.server.sync(data.location.default()).catch(() => undefined)

    if (props.directory) void data.location.mcp.server.sync(location()).catch(() => undefined)
  })

  const mcps = createMemo(() => {
    const active = data.location.mcp.server.list(location())

    return (data.location.mcp.server.list(data.location.default()) ?? [])
      .map((server) => active?.find((item) => item.name === server.name) ?? server)
      .toSorted((a, b) => a.name.localeCompare(b.name))
  })

  const toggle = (name: string) => {
    if (toggleMcp.isPending) return
    toggleMcp.mutate(name)
  }

  const configEntries = createQuery(() => ({
    queryKey: [serverSdk.scope, "settings-extensions-language-servers"],
    enabled: serverSdk.connection.status() === "connected",
    queryFn: () => serverSdk.api.config.get({ location: undefined }),
  }))

  const entries = createMemo<readonly ConfigEntry[]>(() =>
    configEntries.isPending || configEntries.isError ? [] : (configEntries.data ?? []),
  )

  const configuredLanguageServersState = createMemo(() => configuredLanguageServers(entries()))

  // Raw server definitions back the edit form; the list itself only carries status and display fields.
  const mcpConfigs = createMemo(() => {
    const servers: Record<string, McpServerConfig> = {}

    entries().forEach((entry) => {
      if (entry.type !== "document" || !entry.writable) return
      Object.entries(entry.info.mcp?.servers ?? {}).forEach(([name, config]) => {
        if (config) servers[name] = config
      })
    })

    return servers
  })

  const lspConfigs = createMemo(() => {
    const servers: Record<string, LspServerConfig | undefined> = {}

    entries().forEach((entry) => {
      if (entry.type !== "document" || !entry.writable || !entry.info.lsp || typeof entry.info.lsp === "boolean") return
      Object.entries(entry.info.lsp).forEach(([name, config]) => {
        servers[name] = config && "command" in config ? config : undefined
      })
    })

    return servers
  })

  onCleanup(serverSdk.event.on("config.updated", () => void configEntries.refetch()))

  function SectionHeading(props: { description: string; action: JSX.Element }) {
    return (
      <div class="flex items-center justify-between">
        <span class="settings-extension-heading">{props.description}</span>
        {props.action}
      </div>
    )
  }

  return (
    <>
      <SettingsPageHeader
        title={language.t("settings.tab.extensions")}
        description={language.t("settings.extensions.description")}
        actions={props.headerAction}
      />

      <div class="settings-tab-body">
        <Tabs
          variant="pill"
          // A stored `plugins` or `skills` subtab predates these two tabs; the MCP tab is the honest fallback.
          value={props.subtab === "lsps" ? "lsps" : "mcps"}
          onChange={(value) => {
            if (value === "mcps" || value === "lsps") props.onSubtab(value)
          }}
          class="settings-extensions-tabs settings-subtabs"
        >
          <Tabs.List>
            <Tabs.Trigger value="mcps">{language.t("settings.extensions.tab.mcps")}</Tabs.Trigger>
            <Tabs.Trigger value="lsps">{language.t("project.settings.extensions.tab.lsps")}</Tabs.Trigger>
          </Tabs.List>

          <Tabs.Content value="mcps">
            <div class="settings-section">
              <SectionHeading
                description={language.t("settings.extensions.availableAll")}
                action={
                  <div class="flex items-center gap-1">
                    <Show when={mcps().length > 0}>
                      <Button
                        size="small"
                        variant="ghost"
                        icon="answer-tool"
                        onClick={() =>
                          dialog.show(() => <DialogMcpTools directory={location().directory} />)
                        }
                      >
                        {language.t("settings.extensions.mcp.tools.view")}
                      </Button>
                    </Show>
                    <Button
                      size="small"
                      variant="ghost"
                      icon="plus"
                      onClick={() =>
                        dialog.show(() => (
                          <DialogAddExtension kind="mcp" taken={mcps().map((item) => item.name)} />
                        ))
                      }
                    >
                      {language.t("settings.extensions.add")}
                    </Button>
                  </div>
                }
              />
              <SettingsList variant="catalog">
                <Show
                  when={mcps().length > 0}
                  fallback={
                    <p class="settings-extension-state">{language.t("settings.extensions.mcp.empty.title")}</p>
                  }
                >
                  <For each={mcps()}>
                  {(item) => {
                    const busy = () => {
                      const target = toggleMcp.isPending ? toggleMcp.variables : undefined

                      return (Predicate.isString(target) ? target : target?.name) === item.name
                    }

                    // The dot shows the status, as in the MCPs dialog; the words stay for assistive technology.
                    const label = () =>
                      item.status.status === "pending" ? undefined : language.t(statusLabels[item.status.status])

                    return (
                      <div class="settings-extension-row settings-mcp-row" data-status={item.status.status}>
                        <div class="settings-extension-lead">
                          <span class="settings-mcp-status">
                            <span class="mcp-status-dot" data-status={item.status.status} aria-hidden="true" />
                          </span>
                          <TruncatedText text={item.name} class="settings-extension-name" />
                        </div>
                        <div class="settings-extension-trailing">
                          <Show when={item.status.status === "failed"}>
                            <Button
                              size="small"
                              variant="ghost-muted"
                              class="mcp-status-action"
                              aria-label={language.t("dialog.mcp.error.viewLabel", { name: item.name })}
                              onClick={() =>
                                dialog.show(() => <DialogMcp directory={location().directory} server={item.name} />)
                              }
                            >
                              {language.t("dialog.mcp.error.view")}
                            </Button>
                          </Show>
                          <IconButton
                            variant="ghost-muted"
                            size="small"
                            icon={<Icon name="answer-tool" />}
                            aria-label={language.t("settings.extensions.mcp.tools.viewServer", { name: item.name })}
                            onClick={() =>
                              dialog.show(() => <DialogMcpTools directory={location().directory} server={item.name} />)
                            }
                          />
                          <Show when={mcpConfigs()[item.name]}>
                            {(config) => (
                              <IconButton
                                variant="ghost-muted"
                                size="small"
                                icon={<Icon name="edit" />}
                                aria-label={language.t("settings.extensions.editLabel", { name: item.name })}
                                onClick={() =>
                                  dialog.show(() => (
                                    <DialogAddExtension
                                      kind="mcp"
                                      taken={mcps().map((server) => server.name)}
                                      editing={{
                                        name: item.name,
                                        draft: mcpDraft(item.name, config()),
                                        config: config(),
                                      }}
                                    />
                                  ))
                                }
                              />
                            )}
                          </Show>
                          <Show
                            when={item.status.status === "needs_auth" && item.integrationID}
                            fallback={
                              <Switch
                                checked={
                                  item.status.status === "connected" || item.status.status === "pending"
                                }
                                disabled={item.status.status === "pending" || busy()}
                                description={label()}
                                class="[&_[data-slot=switch-description]]:sr-only"
                                onChange={(enabled) => {
                                  if (toggleMcp.isPending) return
                                  toggleMcp.mutate({ name: item.name, enabled })
                                }}
                              >
                                <span class="sr-only">{item.name}</span>
                              </Switch>
                            }
                          >
                            <Button
                              size="small"
                              variant="ghost-muted"
                              class="mcp-status-action"
                              disabled={busy()}
                              aria-busy={busy()}
                              aria-label={language.t("dialog.mcp.signIn.open", { name: item.name })}
                              onClick={() => toggle(item.name)}
                            >
                              {language.t(busy() ? "dialog.mcp.signingIn" : "dialog.mcp.signIn")}
                            </Button>
                          </Show>
                        </div>
                      </div>
                    )
                  }}
                  </For>
                </Show>
              </SettingsList>
            </div>
          </Tabs.Content>

          <Tabs.Content value="lsps">
            <div class="settings-section">
              <SectionHeading
                description={language.t("project.settings.extensions.lsp.description")}
                action={
                  <Button
                    size="small"
                    variant="ghost"
                    icon="plus"
                    onClick={() =>
                      dialog.show(() => (
                        <DialogAddExtension
                          kind="lsp"
                          taken={configuredLanguageServersState().servers.map((server) => server.name)}
                        />
                      ))
                    }
                  >
                    {language.t("settings.extensions.add")}
                  </Button>
                }
              />
              <Show
                when={!configEntries.isPending && !configEntries.isError}
                fallback={
                  <Show
                    when={configEntries.isError}
                    fallback={
                      <div class="settings-extension-state">
                        <Loader />
                        <span>{language.t("common.loading")}</span>
                      </div>
                    }
                  >
                    <div class="settings-extension-state">
                      <span>{language.t("settings.providers.config.failed")}</span>
                      <Button size="small" variant="ghost" onClick={() => void configEntries.refetch()}>
                        {language.t("common.retry")}
                      </Button>
                    </div>
                  </Show>
                }
              >
                <SettingsList variant="catalog">
                  <Show
                    when={configuredLanguageServersState().servers.length > 0}
                    fallback={
                      <p class="settings-extension-state">
                        {language.t(
                          configuredLanguageServersState().disabled
                            ? "project.settings.extensions.lsp.disabled.title"
                            : "project.settings.extensions.lsp.empty.title",
                        )}
                      </p>
                    }
                  >
                    <For each={configuredLanguageServersState().servers}>
                      {(server) => (
                        <div class="settings-extension-row" data-status={server.disabled ? "disabled" : "connected"}>
                          <div class="settings-extension-lead">
                            <span class="settings-mcp-status">
                              <span
                                class="mcp-status-dot"
                                data-status={server.disabled ? "disabled" : "connected"}
                                aria-hidden="true"
                              />
                            </span>
                            <TruncatedText text={server.name} class="settings-extension-name" />
                          </div>
                          <div class="settings-extension-trailing gap-2">
                            <span class="settings-extension-note">
                              {server.disabled
                                ? language.t("project.settings.extensions.lsp.status.disabled")
                                : server.extensions.length > 0
                                  ? server.extensions.join(", ")
                                  : language.t("project.settings.extensions.lsp.status.enabled")}
                            </span>
                            <IconButton
                              variant="ghost-muted"
                              size="small"
                              icon={<Icon name="edit" />}
                              aria-label={language.t("settings.extensions.editLabel", { name: server.name })}
                              onClick={() => {
                                const config = lspConfigs()[server.name]

                                dialog.show(() => (
                                  <DialogAddExtension
                                    kind="lsp"
                                    taken={configuredLanguageServersState().servers.map((item) => item.name)}
                                    editing={{ name: server.name, draft: lspDraft(server.name, config), config }}
                                  />
                                ))
                              }}
                            />
                          </div>
                        </div>
                      )}
                    </For>
                  </Show>
                </SettingsList>
              </Show>
            </div>
          </Tabs.Content>
        </Tabs>
      </div>
    </>
  )
}
