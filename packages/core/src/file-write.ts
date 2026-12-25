export * as FileWrite from "./file-write.js"

import { makeLocationNode } from "@vulkara/util/effect/app-node"
import type { FileDiff } from "@vulkara/schema/file-diff"
import { Bom } from "@vulkara/util/bom"
import { Context, Effect, Layer } from "effect"
import { Environment } from "./environment/index.js"
import { FileAccess } from "./file-access.js"
import { FileMutation } from "./file-mutation.js"
import { Formatter } from "./formatter.js"
import { Permission } from "./permission.js"
import type { SessionErrors } from "./session/error.js"
import { fileDiff } from "./tool/plugin/file-diff.js"

export interface WriteInput {
  readonly path: string
  readonly content: string
}

export interface Written extends FileMutation.TextWriteResult {
  /** The file text after a formatter ran on it. */
  readonly formatted?: string
}

// PMT ISSUE [261225]: the write tool needs the whole-file diff under the answer's output list, without a post-write read.
export interface WrittenFile extends Written {
  readonly files: readonly FileDiff.Info[]
}

export interface Interface {
  /** Resolve a file to write and obtain external-directory approval. */
  readonly target: (
    file: string,
    context: FileAccess.Invocation,
  ) => Effect.Effect<FileAccess.Target, Environment.Failed | Permission.Error | SessionErrors.NotFoundError>
  /** Request edit approval for a resolved target, showing the change when it is known. */
  readonly authorize: (
    target: FileAccess.Target,
    context: FileAccess.Invocation,
    preview?: FileDiff.Info,
  ) => Effect.Effect<void, Permission.Error | SessionErrors.NotFoundError>
  /** Write approved text, keeping an existing UTF-8 BOM, then format the file. */
  readonly commit: (
    target: FileAccess.Target,
    content: string,
  ) => Effect.Effect<Written, Environment.NotFound | Environment.WrongKind | Environment.Failed>
  /** Resolve, approve, write and format a whole file. */
  // PMT ISSUE [261225]: report the files a write changed so the answer can list its outputs like edit does.
  readonly write: (
    input: WriteInput,
    context: FileAccess.Invocation,
  ) => Effect.Effect<
    WrittenFile,
    Environment.NotFound | Environment.WrongKind | Environment.Failed | Permission.Error | SessionErrors.NotFoundError
  >
}

export class Service extends Context.Service<Service, Interface>()("@vulkara/FileWrite") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const access = yield* FileAccess.Service
    const environment = yield* Environment.Service
    const fileMutation = yield* FileMutation.Service
    const formatter = yield* Formatter.Service
    const permission = yield* Permission.Service

    const target = Effect.fn("FileWrite.target")(function* (file: string, context: FileAccess.Invocation) {
      const target = yield* access.resolve({ path: file, kind: "file" })
      yield* access.authorizeExternal([target], context)
      return target
    })

    const authorize = Effect.fn("FileWrite.authorize")(function* (
      target: FileAccess.Target,
      context: FileAccess.Invocation,
      preview?: FileDiff.Info,
    ) {
      yield* permission.assert({
        action: "edit",
        resources: [target.resource],
        save: ["*"],
        metadata: preview ? { files: [preview] } : undefined,
        ...Permission.invocation(context),
      })
    })

    const commit = Effect.fn("FileWrite.commit")(function* (target: FileAccess.Target, content: string) {
      const written = yield* fileMutation.writeTextPreservingBom({ target, content })
      if (!(yield* formatter.file(target.absolute))) return written
      return {
        ...written,
        formatted: yield* FileMutation.syncTextBom(environment.files, target.absolute, written.bom),
      } satisfies Written
    })

    const write = Effect.fn("FileWrite.write")(function* (input: WriteInput, context: FileAccess.Invocation) {
      const resolved = yield* target(input.path, context)
      const current = yield* FileMutation.readOptionalText(environment.files, resolved.absolute)
      // PMT ISSUE [261225]: keep the approval preview to reuse as the final diff when no formatter changes the file.
      const preview = fileDiff(
        resolved.resource,
        current?.text ?? "",
        Bom.split(input.content).text,
        current ? "modified" : "added",
      )
      yield* authorize(resolved, context, preview)
      // PMT ISSUE [261225]: type the commit result as Written so optional formatter output is readable here.
      const result: Written = yield* commit(resolved, input.content)
      // PMT ISSUE [261225]: the formatted text replaces the preview diff; no extra read is needed for an unformatted write.
      const files =
        result.formatted === undefined
          ? [preview]
          : [fileDiff(resolved.resource, current?.text ?? "", result.formatted, preview.status)]
      return { ...result, files } satisfies WrittenFile
    })

    return Service.of({ target, authorize, commit, write })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Environment.node, FileAccess.node, FileMutation.node, Formatter.node, Permission.node],
})
