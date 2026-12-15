export * as ImageGenerateTool from "./image-generate.js"

import path from "path"
import { ToolFailure } from "@vulkara/ai/effect"
import type { Context } from "@vulkara/vkx/effect/plugin"
import type { Document, Entry } from "@vulkara/schema/config"
import { Identifier } from "@vulkara/schema/identifier"
import { Global } from "@vulkara/util/global"
import { Duration, Effect, Schema, Scope, Stream } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { toolFailure } from "../runtime.js"
import { Config } from "../../config.js"
import { ConfigEntryObserver } from "../../config/plugin/entry-observer.js"
import { Environment } from "../../environment/index.js"
import { FileAccess } from "../../file-access.js"
import { Generate } from "../../generate.js"
import { ImageNotice } from "../../image/notice.js"
import { Job } from "../../job.js"
import { Mime } from "../../mime.js"
import { Model } from "../../model.js"
import { Permission } from "../../permission.js"
import { Session } from "../../session.js"
import { SessionMessage } from "../../session/message.js"
import { SessionSchema } from "../../session/schema.js"
import { collectBoundedResponseBody } from "../http-body.js"

export const name = "experimental_image_generate"
export const MAX_INPUT_BYTES = 20 * 1024 * 1024
const DOWNLOAD_TIMEOUT = Duration.seconds(30)
const GENERATE_TIMEOUT = Duration.minutes(30)
const INPUT_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"]
const EXTENSIONS: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
}

export const description = [
  "生成新图片或编辑现有图片。",
  "只在用户要求你创建或编辑图片时调用。如果你认为图片会有帮助但用户没有要求，请先询问用户，而不是直接生成。",
  "传入的图片会作为编辑的源图，或作为风格和主体的参考。",
  "每次调用生成一张图片。需要多张图片时，每张调用一次。",
  "它在后台运行：调用会启动一个任务并立即返回，图片保存后你会自动收到通知，其中包含路径。等待时绝不要轮询、休眠或检查文件。",
  "除非用户要求，否则不要重复请求。",
].join("\n")

export const Input = Schema.Struct({
  prompt: Schema.String.check(Schema.isMinLength(1)).annotate({
    description:
      "要创建什么，或对于编辑，要修改什么。请具体说明主体、风格、构图以及图片中应出现的任何文字。",
  }),
  images: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isMinLength(1))).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
  ).annotate({
    description:
      "要编辑的图片，或创建新图片时用作风格和主体参考的图片，按顺序排列。可为本地文件路径（相对于会话目录或绝对路径）或 http(s) URL。",
  }),
  model: Schema.optionalKey(Schema.String).annotate({
    description:
      '除非用户明确要求某个图片模型或 variant，否则绝不要设置此项。值的格式为 "providerID/modelID"，或 "providerID/modelID#variant" 以包含 variant。不要猜测 ID：用 models 工具并设 type: "image" 查找，先过滤到你自己的 provider。',
  }),
  path: Schema.optionalKey(Schema.String).annotate({
    description:
      "图片保存位置，相对于会话目录或绝对路径。扩展名会被替换为图片的真实格式，已存在的文件会被覆盖。默认保存为会话临时文件夹中的新文件。",
  }),
})

export const Output = Schema.Struct({
  id: Schema.String.annotate({ description: "图片任务的 ID，会在完成通知中重复出现" }),
  path: Schema.String.annotate({ description: "图片保存位置，不含扩展名" }),
  model: Schema.String.annotate({ description: "providerID/modelID" }),
})

export const Plugin = {
  id: "vulkara.tool.image-generate",
  effect: Effect.fn("ImageGenerateTool.Plugin")(function* (ctx: Context) {
    const access = yield* FileAccess.Service
    const environment = yield* Environment.Service
    const generate = yield* Generate.Service
    const global = yield* Global.Service
    const http = yield* HttpClient.HttpClient
    const config = yield* Config.Service
    const jobs = yield* Job.Service
    const scope = yield* Scope.Scope
    const sessions = yield* Session.Service
    const models = yield* Model.Service
    const permission = yield* Permission.Service

    const resolveModel = Effect.fn("ImageGenerateTool.resolveModel")(function* (
      input: string | undefined,
      sessionID: SessionSchema.ID,
      images: boolean,
    ) {
      const available = yield* models.available(["image"])
      if (!input) {
        // A configured default is a preference: when it can't serve this call, pick automatically and say so.
        const configured = configuredModel(yield* config.entries())
        const preferred = configured
          ? available.find((model) => model.providerID === configured.providerID && model.id === configured.model)
          : undefined
        const variantMissing =
          configured?.variant !== undefined &&
          preferred !== undefined &&
          !preferred.variants.some((variant) => variant.id === configured.variant)
        if (preferred && !variantMissing && (!images || acceptsImages(preferred)))
          return { model: preferred, variant: configured?.variant }
        const providerID = (yield* ctx.session.get({ sessionID })).model?.providerID
        const model = defaultModel(available, { providerID, images })
        if (!model)
          return yield* new ToolFailure({
            message: images
              ? "可用的图片模型都不接受输入图片。"
              : "没有可用的图片模型。",
          })
        if (!configured) return { model }
        const ref = `${configured.providerID}/${configured.model}${configured.variant ? `#${configured.variant}` : ""}`
        const reason = !preferred
          ? "不可用"
          : variantMissing
            ? `没有 variant "${configured.variant}"`
            : "不接受输入图片"
        return { model, note: ` ${ref} ${reason}；已使用 ${model.providerID}/${model.id}。` }
      }
      const ref = yield* Effect.try({
        try: () => Model.Ref.parse(input),
        catch: () =>
          new ToolFailure({
            message: `无效的模型 "${input}"。请使用 "providerID/modelID" 或 "providerID/modelID#variant"。`,
          }),
      })
      const model = available.find((model) => model.providerID === ref.providerID && model.id === ref.id)
      if (model === undefined)
        return yield* new ToolFailure({
          message: `模型 "${ref.providerID}/${ref.id}" 不是可用的图片模型。请用 models 工具并设 type: "image" 查看可用模型。`,
        })
      if (ref.variant !== undefined && !model.variants.some((variant) => variant.id === ref.variant))
        return yield* new ToolFailure({
          message:
            model.variants.length === 0
              ? `模型 "${ref.providerID}/${ref.id}" 没有 variant。请省略 variant。`
              : `variant "${ref.variant}" 不适用于 "${ref.providerID}/${ref.id}"。可用：${model.variants.map((variant) => variant.id).join("、")}。`,
        })
      if (images && !acceptsImages(model)) {
        const capable = available.filter(acceptsImages).slice(0, 3)
        return yield* new ToolFailure({
          message:
            capable.length === 0
              ? `模型 "${ref.providerID}/${ref.id}" 不接受输入图片，且没有可用的图片模型接受。`
              : `模型 "${ref.providerID}/${ref.id}" 不接受输入图片。接受输入图片的模型：${capable.map((model) => `${model.providerID}/${model.id}`).join("、")}。`,
        })
      }
      return { model, variant: ref.variant }
    })

    const readImage = Effect.fn("ImageGenerateTool.readImage")(function* (
      source: string,
      context: FileAccess.Invocation,
    ) {
      const bytes = /^https?:\/\//i.test(source)
        ? yield* Effect.gen(function* () {
            // Downloads follow the same rule as the webfetch tool, so denying web access also covers image URLs.
            yield* permission.assert({
              action: "webfetch",
              resources: [source],
              save: ["*"],
              metadata: { url: source },
              ...Permission.invocation(context),
            })
            return yield* Effect.gen(function* () {
              const response = yield* http
                .execute(HttpClientRequest.get(source))
                .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk))
              return yield* collectBoundedResponseBody(
                response,
                MAX_INPUT_BYTES,
                () => new ToolFailure({ message: `${source} 超过 20 MiB。` }),
              )
            }).pipe(
              Effect.timeoutOrElse({
                duration: DOWNLOAD_TIMEOUT,
                orElse: () => Effect.fail(new ToolFailure({ message: `下载 ${source} 超时。` })),
              }),
              Effect.mapError(toolFailure(`无法下载 ${source}`)),
            )
          })
        : yield* Effect.gen(function* () {
            const target = yield* access.authorizeRead(source, context)
            const info = yield* environment.files
              .stat(target.absolute)
              .pipe(
                Effect.catchTag(
                  "Environment.NotFound",
                  () => new ToolFailure({ message: `文件未找到：${source}` }),
                ),
              )
            if (info.size > MAX_INPUT_BYTES)
              return yield* new ToolFailure({ message: `${source} 超过 20 MiB。` })
            return (yield* environment.files.read(target.absolute)).bytes
          })
      const mime = Mime.detect(bytes)
      if (!INPUT_TYPES.includes(mime))
        return yield* new ToolFailure({ message: `${source} 不是 PNG、JPEG、WebP 或 GIF 图片。` })
      return { data: Buffer.from(bytes).toString("base64"), mime, name: path.basename(source) }
    })

    const notifyWhenDone = Effect.fn("ImageGenerateTool.notifyWhenDone")(
      function* (input: { sessionID: SessionSchema.ID; id: string; notificationID: SessionMessage.ID; file: string }) {
        const info = (yield* jobs.wait({ id: input.id })).info
        if (!info || info.status === "running") return
        yield* sessions.synthetic({
          id: input.notificationID,
          sessionID: input.sessionID,
          description: "图片生成",
          text: ImageNotice.text({
            id: input.id,
            state: info.status,
            body:
              info.status === "completed"
                ? (info.output ?? "")
                : info.status === "error"
                  ? (info.error ?? `图片请求失败：${input.file}。`)
                  : `${input.file} 的图片请求已取消。`,
          }),
          metadata: { source: name, jobID: input.id, state: info.status, path: input.file },
        })
        yield* jobs.completeBackground(input.notificationID)
      },
      Effect.forkIn(scope, { startImmediately: true }),
    )

    // On by default. `experimental.image_generate: false` is still honored for configs from when the tool was opt-in;
    // permissions are the supported way to turn it off. Internal plugins are not re-run on config changes, so reload the
    // tool transform instead.
    const loaded = yield* ConfigEntryObserver.observe(config, ctx.event, ctx.tool.reload())

    // Registered only while an image model is available, re-evaluated whenever the catalog changes.
    // Subscribing before the first read keeps a change in between from being missed.
    const wanted = models.available(["image"]).pipe(Effect.map((available) => available.length > 0))
    let enabled = false
    const refresh = wanted.pipe(
      Effect.flatMap((next) => {
        if (next === enabled) return Effect.void
        enabled = next
        return ctx.tool.reload()
      }),
    )
    yield* ctx.event.subscribe({ types: ["model.updated"] }).pipe(
      Stream.runForEach(() => refresh),
      Effect.forkScoped({ startImmediately: true }),
    )
    enabled = yield* wanted

    yield* ctx.tool
      .transform((editor) => {
        if (!enabled || imageGenerate(loaded.entries) === false) return
        editor.add({
          name,
          icon: "tool-experimental_image_generate",
          options: { codemode: false },
          description,
          input: Input,
          output: Output,
          execute: (input, context) =>
            Effect.gen(function* () {
              const resolved = yield* resolveModel(input.model, context.sessionID, input.images !== undefined)
              const model = resolved.model
              const variant = resolved.variant
              const ref = `${model.providerID}/${model.id}${variant ? `#${variant}` : ""}`
              const target = input.path ? yield* access.resolve({ path: input.path, kind: "file" }) : undefined
              // The extension the image is saved with follows its real format, whatever the requested path ends in.
              const stem = target
                ? target.absolute.slice(0, target.absolute.length - path.extname(target.absolute).length)
                : path.join(global.tmp, "images", context.sessionID, `image_${Identifier.create(false)}`)

              yield* permission.assert({
                action: name,
                resources: [ref],
                save: ["*"],
                metadata: { ...input, model: ref },
                ...Permission.invocation(context),
              })
              if (target) {
                yield* access.authorizeExternal([target], context)
                yield* permission.assert({
                  action: "edit",
                  resources: [target.resource],
                  save: ["*"],
                  ...Permission.invocation(context),
                })
              }
              const images = input.images
                ? yield* Effect.forEach(input.images, (image) => readImage(image, context))
                : undefined

              // Everything that needs the user or can fail fast happened above; the paid call runs as a background job.
              const run = Effect.gen(function* () {
                const result = yield* generate
                  .image({
                    model: Model.Ref.make({
                      providerID: model.providerID,
                      id: model.id,
                      ...(variant ? { variant } : {}),
                    }),
                    prompt: input.prompt,
                    n: 1,
                    ...(images ? { images } : {}),
                  })
                  .pipe(
                    Effect.timeoutOrElse({
                      duration: GENERATE_TIMEOUT,
                      orElse: () => Effect.fail(new Error("图片生成在 30 分钟后超时。")),
                    }),
                  )
                const image = result.images[0]
                if (!image) return yield* Effect.fail(new Error(`${ref} 未返回图片。`))
                const bytes = Buffer.from(image.data, "base64")
                const file = stem + (EXTENSIONS[Mime.detect(bytes)] ?? ".png")
                // The edit prompt covered the requested path. Replacing a different existing file needs its own
                // approval; a new file only has to pass the deny rules.
                if (target && file !== target.absolute) {
                  const actual = yield* access.resolve({ path: file, kind: "file" })
                  const replaces = yield* environment.files.stat(file).pipe(
                    Effect.as(true),
                    Effect.catchTag("Environment.NotFound", () => Effect.succeed(false)),
                  )
                  const request = {
                    action: "edit",
                    resources: [actual.resource],
                    ...Permission.invocation(context),
                  }
                  yield* replaces ? permission.assert({ ...request, save: ["*"] }) : permission.assertNotDenied(request)
                }
                yield* environment.files.write(file, bytes)
                return `图片请求已完成。已保存图片：${file}（${ref}）。\n使用 read 工具读取此路径以查看图片。`
              }).pipe(
                // The job keeps this text, so a restart can still deliver the outcome.
                Effect.mapError((error) => new Error(`图片请求失败：${stem}：${error.message}`)),
              )
              const id = `image_${Identifier.create(false)}`
              const notificationID = SessionMessage.ID.create()
              yield* jobs.start({
                id,
                notificationID,
                type: name,
                title: input.prompt,
                metadata: { sessionID: context.sessionID, path: stem, model: ref },
                recovery: { kind: "image", sessionID: context.sessionID, path: stem, model: ref },
                run,
              })
              yield* jobs.background(id)
              yield* notifyWhenDone({ sessionID: context.sessionID, id, notificationID, file: stem })
              return {
                output: { id, path: stem, model: ref },
                content: [
                  `图片任务 ${id} 已使用 ${ref} 在后台启动。它将保存为 ${stem} 并带上真实格式的扩展名（.png、.jpg、.webp 或 .gif）；通知会给出准确路径。${resolved.note ?? ""}`,
                  "它完成或失败时你会自动收到通知。",
                  "不要休眠、轮询、检查文件是否存在，或在它运行期间再次请求同一图片。",
                  "处理其他任务，或者简短告知用户你启动了图片任务，然后结束回复。",
                ].join("\n"),
                metadata: { path: stem, model: ref, jobID: id },
              }
            }).pipe(
              Effect.mapError(toolFailure("无法生成图片")),
            ),
        })
      })
      .pipe(Effect.orDie)
  }),
}

/** The newest image model from the session's provider, otherwise the newest available one. */
export function defaultModel(
  available: readonly Model.Info[],
  input: { readonly providerID?: string; readonly images: boolean },
) {
  const candidates = input.images ? available.filter(acceptsImages) : available
  return candidates.find((model) => model.providerID === input.providerID) ?? candidates[0]
}

// Read per field so a later config that sets other experimental options doesn't hide this one.
function imageGenerate(entries: readonly Entry[]) {
  return entries.findLast(
    (entry): entry is Document => entry.type === "document" && entry.info.experimental?.image_generate !== undefined,
  )?.info.experimental?.image_generate
}

function configuredModel(entries: readonly Entry[]) {
  const value = imageGenerate(entries)
  return typeof value === "object" ? value.model : undefined
}

function acceptsImages(model: Model.Info) {
  return model.capabilities.input.some((item) => item.startsWith("image"))
}
