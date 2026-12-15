import { Effect, FileSystem, Path } from "effect"

// Each version, architecture and executable identity stages its own directory, and only the current one plus the
// running server's stage is kept. A stage that a detached server still runs from cannot be removed on Windows, so a
// failed removal is only a warning: the directory is unused, and the next launch tries again.
export const cleanStages = Effect.fn("DesktopCli.cleanStages")(function* (
  binary: string,
  options?: { readonly keep?: ReadonlyArray<string> },
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.dirname(path.dirname(binary))
  const current = path.basename(path.dirname(binary))

  const kept = (entry: string) =>
    entry === current || (options?.keep ?? []).some((prefix) => entry === prefix || entry.startsWith(`${prefix}-`))

  const entries = yield* fs.readDirectory(root)
  yield* Effect.forEach(
    entries.filter((entry) => !kept(entry)),
    Effect.fnUntraced(function* (entry) {
      const target = path.join(root, entry)
      const stat = yield* fs.stat(target).pipe(Effect.orElseSucceed(() => undefined))

      if (stat?.type !== "Directory") return
      yield* fs
        .remove(target, { recursive: true, force: true })
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("staged CLI still in use, left for the next launch", { path: target, error }),
          ),
        )
    }),
    { concurrency: "unbounded" },
  )
})
