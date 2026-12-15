import { existsSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { EOL, tmpdir } from "node:os"
import path from "node:path"
import { Effect, Option } from "effect"
import { PluginBundle } from "@vulkara/vkx/bundle"
import { installRoot } from "@vulkara/vkx/local"
import { Global } from "@vulkara/util/global"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { VULKARA_VERSION } from "../../../version"
import { packProject, readProjectManifest, resolveProject } from "./project"

function error(cause: unknown) {
  return cause instanceof Error ? cause : new Error(String(cause))
}

export default Runtime.handler(
  Commands.commands.vkx.commands.install,
  Effect.fn("cli.vkx.install")(function* (input) {
    const root = resolveProject(Option.getOrUndefined(input.directory))
    const global = yield* Global.Service
    const manifest = yield* Effect.tryPromise({ try: () => readProjectManifest(root), catch: error })
    const updated = existsSync(path.join(installRoot(global.home), manifest.id))
    // 归档只做校验和安装的过渡产物，落在临时目录，不污染本地发现目录。
    const staging = yield* Effect.tryPromise({
      try: () => mkdtemp(path.join(tmpdir(), "vulkara-vkx-install-")),
      catch: error,
    })
    const installed = yield* Effect.gen(function* () {
      const packed = yield* Effect.tryPromise({ try: () => packProject(root, staging), catch: error })
      return yield* Effect.tryPromise({
        try: () =>
          PluginBundle.install({
            id: manifest.id,
            version: manifest.version,
            config: global.config,
            cwd: process.cwd(),
            home: global.home,
            vulkaraVersion: VULKARA_VERSION,
            file: packed.archive,
            replace: true,
          }),
        catch: error,
      })
    }).pipe(
      Effect.ensuring(Effect.promise(() => rm(staging, { recursive: true, force: true })).pipe(Effect.ignore)),
    )
    process.stdout.write(
      `${updated ? "Updated" : "Installed"} ${installed.id} ${installed.version} -> ${installed.path}${EOL}`,
    )
  }),
)
