import path from "node:path"
import { Effect, Option } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { resolveSdkRoot, scaffold } from "./scaffold"

function error(cause: unknown) {
  return cause instanceof Error ? cause : new Error(String(cause))
}

export default Runtime.handler(
  Commands.commands.vkx.commands.init,
  Effect.fn("cli.vkx.init")(function* (input) {
    const sdkRoot = yield* Effect.try({ try: () => resolveSdkRoot(), catch: error })
    const project = yield* Effect.tryPromise({
      try: () =>
        scaffold({
          directory: path.resolve(process.cwd(), input.directory),
          template: input.template,
          name: Option.getOrUndefined(input.name),
          sdkRoot,
        }),
      catch: error,
    })
    process.stdout.write(
      [
        `Created plugin ${project.id} in ${project.directory}`,
        `  cd ${project.directory}`,
        "  bun install",
        "  bun run build",
        "  bun run pack",
        "",
      ].join("\n"),
    )
  }),
)
