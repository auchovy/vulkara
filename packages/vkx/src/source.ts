import { readFileSync, readdirSync } from "node:fs"
import { fileURLToPath, pathToFileURL } from "node:url"
import path from "node:path"
import { Hash } from "@vulkara/util/hash"

// Keep source fingerprints and import attempts together. Filesystem events
// should reload changed local graphs, not repeat unchanged evaluations.
//
// The module registry keeps every evaluated file for the life of the process, so evaluating an unchanged plugin
// again for another Location would add a module graph nothing can release. Fingerprints and the loaded module are
// shared across Locations; each Location still watches its own files so an edit reloads it.
const shared = new Map<string, Source>()

export function createPluginSources(watch: (file: string) => Promise<void>) {
  const cleanups: Array<() => void> = []
  const watching = new Set<Promise<void>>()
  const watched = new Set<string>()
  let disposed = false
  const trackFile = (file: string) => {
    if (watched.has(file)) return
    watched.add(file)
    const pending = watch(file).finally(() => watching.delete(pending))
    watching.add(pending)
    // Watch setup can be interrupted while module evaluation is still pending.
    void pending.catch(() => {})
  }
  const load = (entrypoint: string, source: Source) => {
    const track = (file: string, directory = false) => {
      if (source.files.has(file)) return
      source.files.set(file, { digest: digest(file, directory), directory })
      trackFile(file)
    }
    track(fileURLToPath(entrypoint))
    void import("#plugin-source")
      .then(({ prepareSource }) => prepareSource(entrypoint, track))
      .then((prepared) => {
        const loaded = prepared.load().then((module) => ({ version: prepared.version, module }))
        source.loaded = loaded
        if (prepared.dispose) {
          if (disposed) void loaded.then(prepared.dispose, prepared.dispose)
          else cleanups.push(prepared.dispose)
        }
      })
      .catch((error: unknown) => {
        source.error = error
      })
      .finally(() => source.ready.resolve())
  }
  return {
    read: async (entrypoint: string) => {
      for (;;) {
        await Promise.all(watching)
        const current = shared.get(entrypoint)
        if (current) {
          await current.ready.promise
          if (shared.get(entrypoint) !== current) continue
          if ([...current.files].every(([file, item]) => item.digest === digest(file, item.directory))) {
            for (const file of current.files.keys()) trackFile(file)
            if (!current.loaded) throw current.error
            return current.loaded.finally(() => Promise.all(watching))
          }
        }
        const source: Source = {
          files: new Map(),
          ready: Promise.withResolvers<void>(),
          loaded: undefined,
          error: undefined,
        }
        shared.set(entrypoint, source)
        load(entrypoint, source)
        await source.ready.promise
        if (!source.loaded) throw source.error
        return source.loaded.finally(() => Promise.all(watching))
      }
    },
    dispose: () => {
      disposed = true
      for (const cleanup of cleanups.splice(0)) cleanup()
    },
  }
}

type Source = {
  readonly files: Map<string, { digest: string; directory: boolean }>
  readonly ready: ReturnType<typeof Promise.withResolvers<void>>
  loaded?: Promise<{ version: string; module: unknown }>
  error?: unknown
}

function digest(file: string, directory: boolean) {
  try {
    return Hash.sha256(directory ? JSON.stringify(readdirSync(file).sort()) : readFileSync(file))
  } catch {
    return "missing"
  }
}

export function localSource(spec: string, directory: string) {
  if (spec.startsWith("file://")) return new URL(spec)
  if (spec.startsWith("./") || spec.startsWith("../") || path.isAbsolute(spec))
    return pathToFileURL(path.resolve(directory, spec))
  return undefined
}
