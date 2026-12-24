import { Button } from "@vulkara/ui/button"
import { Dialog, DialogBody, DialogHeader, DialogTitleGroup } from "@vulkara/ui/dialog"
import { Loader } from "@vulkara/ui/loader"
import { SearchList } from "@vulkara/ui/search-list"
import { TruncatedText } from "@vulkara/ui/truncated-text"
import { useQuery } from "@tanstack/solid-query"
import { Show, createMemo, createSignal, type Component } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { formatServerError } from "@/runtime/server/errors"
import "@/shell/search-list.css"
import "@/settings/settings.css"

/** Lists the tools exposed by connected MCP servers, narrowed to one server when `server` is given. */
export const DialogMcpTools: Component<{ directory: string; server?: string }> = (props) => {
  const language = useLanguage()
  const serverSdk = useServerSDK()
  const [query, setQuery] = createSignal("")

  const tools = useQuery(() => ({
    queryKey: [serverSdk.scope, "settings-mcp-tools", props.directory, props.server ?? ""],
    enabled: serverSdk.connection.status() === "connected",
    queryFn: () => serverSdk.api.mcp.tools({ location: { directory: props.directory } }),
  }))

  const items = createMemo(() =>
    (tools.data?.data ?? [])
      .filter((tool) => !props.server || tool.server === props.server)
      .toSorted((a, b) => a.server.localeCompare(b.server) || a.name.localeCompare(b.name)),
  )

  const results = createMemo(() => {
    const value = query().trim().toLowerCase()

    if (!value) return items()

    return items().filter((tool) =>
      [tool.name, tool.title, tool.description].some((field) => field?.toLowerCase().includes(value)),
    )
  })

  const title = () =>
    language.t(
      props.server ? "settings.extensions.mcp.tools.serverTitle" : "settings.extensions.mcp.tools.title",
      props.server ? { name: props.server } : undefined,
    )

  const failure = () =>
    tools.isError
      ? formatServerError(tools.error, language.t) || language.t("settings.extensions.mcp.tools.failed")
      : undefined

  return (
    <Dialog
      class="command-palette command-palette-compact search-list-dialog mcp-dialog"
      containerClass="command-palette-container"
      size="large"
      fit
    >
      <DialogHeader closeLabel={language.t("common.close")}>
        <DialogTitleGroup title={title()} description={language.t("settings.extensions.mcp.tools.description")} />
      </DialogHeader>
      <Show
        when={!tools.isPending && !tools.isError}
        fallback={
          <DialogBody class="search-list-body">
            <Show
              when={tools.isError}
              fallback={
                <div class="settings-extension-state">
                  <Loader />
                  <span>{language.t("common.loading")}</span>
                </div>
              }
            >
              <div class="settings-extension-state">
                <span>{failure()}</span>
                <Button size="small" variant="ghost" onClick={() => void tools.refetch()}>
                  {language.t("common.retry")}
                </Button>
              </div>
            </Show>
          </DialogBody>
        }
      >
        <DialogBody class="search-list-body">
          <SearchList
            query={query()}
            onQuery={setQuery}
            placeholder={language.t("settings.extensions.mcp.tools.search")}
            items={results()}
            key={(tool) => `${tool.server}:${tool.name}`}
            section={(tool) => tool.server}
            header={(tool) => <span>{tool.server}</span>}
            empty={language.t(
              items().length > 0
                ? "settings.extensions.mcp.tools.search.empty"
                : "settings.extensions.mcp.tools.empty",
            )}
            onSelect={() => undefined}
          >
            {(item, row) => (
              <div {...row} data-option-key={`${item().server}:${item().name}`} data-size="compact">
                <TruncatedText text={item().name} class="mcp-dialog-name" />
                <Show when={item().description}>
                  {(description) => <span class="search-list-detail">{description()}</span>}
                </Show>
              </div>
            )}
          </SearchList>
        </DialogBody>
      </Show>
    </Dialog>
  )
}
