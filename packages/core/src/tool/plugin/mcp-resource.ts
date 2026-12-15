export * as McpResourceTools from "./mcp-resource.js"

import { ToolFailure } from "@vulkara/ai/effect"
import type { Context } from "@vulkara/vkx/effect/plugin"
import { Effect, Schema } from "effect"
import { Mcp } from "../../mcp/index.js"
import { Permission } from "../../permission.js"
import { ReadToolFileSystem } from "../read-filesystem.js"

export const Plugin = {
  id: "vulkara.tools.mcp-resources",
  effect: Effect.fn("McpResourceTools.Plugin")(function* (ctx: Context) {
    const mcp = yield* Mcp.Service
    const permission = yield* Permission.Service

    yield* ctx.tool
      .transform((editor) => {
        editor.add({
          name: "list_mcp_resources",
          icon: "tool-list_mcp_resources",
          options: { namespace: "vulkara", codemode: true },
          description:
            "列出 MCP 服务器暴露的文档、记录和其他数据。当用户提到不是本地文件的内容（例如自定义 scheme 的 URI）时使用，然后用 read_mcp_resource 加载匹配项。每个条目都标明应从哪个服务器读取。模板是通过参数（例如记录 ID）寻址的资源；读取前先填充 uriTemplate 占位符。",
          input: Schema.Struct({
            server: Schema.optionalKey(
              Schema.String.annotate({ description: "配置中的 MCP 服务器名称。省略则列出所有服务器。" }),
            ),
          }),
          output: Schema.Struct({
            resources: Schema.Array(Mcp.Resource),
            templates: Schema.Array(Mcp.ResourceTemplate),
          }),
          execute: (input, context) =>
            Effect.gen(function* () {
              // Listing every server checks each server name so per-server rules still apply.
              const servers =
                input.server === undefined ? (yield* mcp.servers()).map((server) => server.name) : [input.server]
              yield* permission.assert({
                action: "vulkara_list_mcp_resources",
                resources: servers,
                save: servers,
                metadata: {},
                ...Permission.invocation(context),
              })
              const catalog =
                input.server === undefined
                  ? yield* mcp.resourceCatalog()
                  : yield* mcp.resources({ server: input.server })
              // MCP App views (`ui://`) are UI for the client to render, not content for the model.
              return {
                output: {
                  resources: catalog.resources.filter((resource) => !resource.uri.startsWith("ui://")),
                  templates: catalog.templates.filter((template) => !template.uriTemplate.startsWith("ui://")),
                },
              }
            }).pipe(Effect.mapError((error) => new ToolFailure({ message: error.message, error }))),
        })
        editor.add({
          name: "read_mcp_resource",
          icon: "tool-read_mcp_resource",
          options: { namespace: "vulkara", codemode: true },
          description:
            "按服务器和 URI 读取一个 MCP 资源。不能用于本地文件。始终返回完整内容，不要切片或过滤；过大的输出会自动截断，完整内容会保存到你能够读取的文件中。图片和 PDF 会直接展示给你。",
          input: Schema.Struct({
            server: Schema.String.annotate({
              description: "发现资源中的 server 字段。",
            }),
            uri: Schema.String.annotate({
              description: "来自发现的准确资源 URI、展开后的 uriTemplate，或用户提供的 URI。",
            }),
          }),
          output: Mcp.ResourceContent,
          execute: (input, context) =>
            Effect.gen(function* () {
              yield* permission.assert({
                action: "vulkara_read_mcp_resource",
                resources: [`${input.server}:${input.uri}`],
                save: [`${input.server}:*`],
                metadata: { server: input.server, uri: input.uri },
                ...Permission.invocation(context),
              })
              const resource = yield* mcp.readResource(input)
              if (!resource)
                return yield* new ToolFailure({
                  message: `MCP 服务器 "${input.server}" 未连接或不提供资源`,
                })
              return {
                output: resource,
                content: resource.contents.flatMap((part) =>
                  part.type === "blob" &&
                  part.mimeType !== undefined &&
                  ReadToolFileSystem.MEDIA_MIMES.has(part.mimeType)
                    ? [{ type: "file" as const, uri: `data:${part.mimeType};base64,${part.blob}`, mime: part.mimeType }]
                    : [],
                ),
              }
            }).pipe(
              Effect.mapError((error) =>
                error instanceof ToolFailure
                  ? error
                  : new ToolFailure({
                      message: `无法读取 MCP 资源 ${input.server}:${input.uri}：${error.message}`,
                      error,
                    }),
              ),
            ),
        })
      })
      .pipe(Effect.orDie)
  }),
}
