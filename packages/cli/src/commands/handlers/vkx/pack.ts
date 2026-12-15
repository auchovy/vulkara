import { EOL } from "node:os"
import { Effect, Option } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { packProject, resolveProject } from "./project"

function error(cause: unknown) {
  return cause instanceof Error ? cause : new Error(String(cause))
}

export default Runtime.handler(
  Commands.commands.vkx.commands.pack,
  Effect.fn("cli.vkx.pack")(function* (input) {
    const root = resolveProject(Option.getOrUndefined(input.directory))
    const result = yield* Effect.tryPromise({
      try: () => packProject(root),
      catch: error,
    })
    process.stdout.write(
      `Packed ${result.archive} (${result.entries} entries, ${(result.tarBytes / 1024 / 1024).toFixed(1)} MiB of tar)${EOL}`,
    )
  }),
)
