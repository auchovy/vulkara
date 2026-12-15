export * as WebFetchTool from "./webfetch.js"

import type { Context } from "@vulkara/vkx/effect/plugin"
import { ToolFailure } from "@vulkara/ai/effect"
import { Duration, Effect, Schema } from "effect"
import { FetchHttpClient, HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http"
import { Parser } from "htmlparser2"
import { Mime } from "../../mime.js"
import { Permission } from "../../permission.js"
import { convertHTMLToMarkdown, MAX_MARKDOWN_BYTES } from "../html-markdown.js"
import { collectBoundedResponseBody } from "../http-body.js"

export const name = "webfetch"
export const MAX_RESPONSE_BYTES = MAX_MARKDOWN_BYTES
export const DEFAULT_TIMEOUT_SECONDS = 30
export const MAX_TIMEOUT_SECONDS = 120

export const description = `从 HTTP 或 HTTPS URL 获取内容，并以 text、markdown 或 HTML 格式返回。默认使用 markdown。

有更合适的专用工具时请优先使用。此工具是只读的。较大的文本结果可能会被替换为预览，完整输出仍保留在托管存储中。`

const Timeout = Schema.Finite.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(MAX_TIMEOUT_SECONDS))

export const Input = Schema.Struct({
  url: Schema.String.annotate({ description: "要获取内容的 HTTP 或 HTTPS URL" }),
  format: Schema.Literals(["text", "markdown", "html"])
    .annotate({ description: "返回内容的格式。默认为 markdown。" })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed("markdown" as const))),
  timeout: Schema.optionalKey(Timeout).annotate({
    description: `可选的超时时间（秒，最大：${MAX_TIMEOUT_SECONDS}）`,
  }),
})

const Output = Schema.Struct({
  url: Schema.String,
  contentType: Schema.String,
  format: Input.fields.format,
  output: Schema.String,
})
type Format = (typeof Input.Type)["format"]

const acceptHeader = (format: Format) => {
  switch (format) {
    case "markdown":
      return "text/markdown;q=1.0, text/x-markdown;q=0.9, text/plain;q=0.8, text/html;q=0.7, */*;q=0.1"
    case "text":
      return "text/plain;q=1.0, text/markdown;q=0.9, text/html;q=0.8, */*;q=0.1"
    case "html":
      return "text/html;q=1.0, application/xhtml+xml;q=0.9, text/plain;q=0.8, text/markdown;q=0.7, */*;q=0.1"
  }
}

const headers = (format: Format, userAgent: string) => ({
  "User-Agent": userAgent,
  Accept: acceptHeader(format),
  "Accept-Language": "en-US,en;q=0.9",
})

const vulkaraUserAgent =
  "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; Vulkara-User/1.0; +https://vulk.auchovy.com"

const isCloudflareChallenge = (error: unknown) => {
  if (!HttpClientError.isHttpClientError(error) || error.reason._tag !== "StatusCodeError") return false
  const response = error.reason.response
  return response.status === 403 && response.headers["cf-mitigated"] === "challenge"
}

const request = (url: string, format: Format, userAgent = vulkaraUserAgent) =>
  HttpClientRequest.get(url).pipe(HttpClientRequest.setHeaders(headers(format, userAgent)))

const assertHttpUrl = (url: URL) => {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("URL 必须使用 http:// 或 https://")
  // Rules match the URL, so `https://user@evil.com` would slip past a rule for `https://evil.com/*`.
  if (url.username || url.password) throw new Error("URL 不能包含凭据")
}

export const MAX_REDIRECTS = 10
const redirectStatuses = new Set([301, 302, 303, 307, 308])

// Follows redirects here instead of in fetch so each new URL is checked against the permission rules first.
const execute = (
  http: HttpClient.HttpClient,
  check: (url: string) => Effect.Effect<void, Error>,
  url: string,
  format: Format,
  userAgent = vulkaraUserAgent,
  redirects = 0,
): Effect.Effect<HttpClientResponse.HttpClientResponse, Error> =>
  http.execute(request(url, format, userAgent)).pipe(
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    Effect.flatMap((response) => {
      const location = response.headers.location
      if (!redirectStatuses.has(response.status) || !location) return HttpClientResponse.filterStatusOk(response)
      if (redirects >= MAX_REDIRECTS) return Effect.fail(new Error(`重定向过多（超过 ${MAX_REDIRECTS} 次）`))
      return Effect.gen(function* () {
        const next = yield* Effect.try({
          try: () => {
            const target = new URL(location, url)
            assertHttpUrl(target)
            target.hash = ""
            return target.href
          },
          catch: (error) => (error instanceof Error ? error : new Error(String(error))),
        })
        yield* check(next)
        return yield* execute(http, check, next, format, userAgent, redirects + 1)
      })
    }),
  )

const collectBody = (response: HttpClientResponse.HttpClientResponse) =>
  collectBoundedResponseBody(
    response,
    MAX_RESPONSE_BYTES,
    () => new Error(`响应过大（超过 ${MAX_RESPONSE_BYTES} 字节上限）`),
  )

const mimeFrom = (contentType: string) => contentType.split(";", 1)[0]?.trim().toLowerCase() ?? ""
const isImageAttachment = (mime: string) =>
  mime.startsWith("image/") && mime !== "image/svg+xml" && mime !== "image/vnd.fastbidsheet"
const convert = (content: string, contentType: string, format: Format) => {
  if (!contentType.includes("text/html")) return content
  if (format === "markdown") return convertHTMLToMarkdown(content)
  if (format === "text") return extractTextFromHTML(content)
  return content
}

export const Plugin = {
  id: "vulkara.tool.webfetch",
  effect: Effect.fn("WebFetchTool.Plugin")(function* (ctx: Context) {
    const http = yield* HttpClient.HttpClient
    const permission = yield* Permission.Service

    yield* ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          icon: "tool-webfetch",
          options: { codemode: false },
          description,
          input: Input,
          output: Output,
          execute: (input, context) =>
            Effect.gen(function* () {
              // Rules are matched against the URL that is requested, so `HTTPS://EVIL.COM` meets a rule for
              // `https://evil.com/*`.
              const url = yield* Effect.try({
                try: () => {
                  const parsed = new URL(input.url)
                  assertHttpUrl(parsed)
                  // The fragment is never sent, and would keep a rule for the exact URL from matching.
                  parsed.hash = ""
                  return parsed.href
                },
                catch: (error) => error,
              })

              yield* permission.assert({
                action: name,
                resources: [url],
                save: ["*"],
                metadata: input,
                ...Permission.invocation(context),
              })

              const { body, contentType } = yield* Effect.gen(function* () {
                const check = (next: string) =>
                  permission.assertNotDenied({
                    action: name,
                    resources: [next],
                    metadata: { ...input, url: next },
                    ...Permission.invocation(context),
                  })
                const response = yield* execute(http, check, url, input.format).pipe(
                  Effect.catchIf(isCloudflareChallenge, () => execute(http, check, url, input.format, "opencode")),
                )
                const contentType = response.headers["content-type"] || ""
                const mime = mimeFrom(contentType)
                if (isImageAttachment(mime))
                  return yield* Effect.fail(new Error(`不支持的已获取图片内容类型：${mime}`))
                if (!Mime.isTextual(mime))
                  return yield* Effect.fail(new Error(`不支持的已获取文件内容类型：${mime}`))
                return { body: yield* collectBody(response), contentType }
              }).pipe(
                Effect.timeoutOrElse({
                  duration: Duration.seconds(input.timeout ?? DEFAULT_TIMEOUT_SECONDS),
                  orElse: () => Effect.fail(new Error("请求超时")),
                }),
              )
              const content = new TextDecoder().decode(body)
              const output = yield* Effect.try({
                try: () => convert(content, contentType, input.format),
                catch: (error) => error,
              })
              const result = {
                url: input.url,
                contentType,
                format: input.format,
                output,
              }
              return { output: result, content: result.output, metadata: { contentType: result.contentType } }
            }).pipe(Effect.mapError((error) => new ToolFailure({ message: `无法获取 ${input.url}`, error }))),
        }),
      )
      .pipe(Effect.orDie)
  }),
}

export function extractTextFromHTML(html: string) {
  let text = ""
  let skipDepth = 0
  const parser = new Parser({
    onopentag(name) {
      if (skipDepth > 0 || ["script", "style", "noscript", "iframe", "object", "embed"].includes(name)) skipDepth++
    },
    ontext(input) {
      if (skipDepth === 0) text += input
    },
    onclosetag() {
      if (skipDepth > 0) skipDepth--
    },
  })
  parser.write(html)
  parser.end()
  return text.trim()
}

export { convertHTMLToMarkdown }
