import path from "path"
import fs from "fs"
import os from "os"
import { Context, Effect, Layer } from "effect"
// XDG on runtimes with a home directory; one tmp-rooted directory on workerd.
// The variants resolve through the `workerd` bundle condition, like the
// native-module stubs, so no runtime sniffing happens here.
import { roots } from "#global-roots"
import { Flock } from "./flock.js"
import { makeGlobalNode } from "./effect/app-node.js"

const app = "vulkara"
const { data, cache, config, state, tmp } = roots(app)

const paths = {
  get home() {
    return process.env.VULKARA_TEST_HOME ?? os.homedir()
  },
  data,
  bin: path.join(cache, "bin"),
  log: path.join(data, "log"),
  repos: path.join(data, "repos"),
  cache,
  config,
  state,
  tmp,
}

export const Path = paths

Flock.setGlobal({ state })

export class Service extends Context.Service<Service, Interface>()("@vulkara/Global") {}

export interface Interface {
  readonly home: string
  readonly data: string
  readonly cache: string
  readonly config: string
  readonly state: string
  readonly tmp: string
  readonly bin: string
  readonly log: string
  readonly repos: string
}

export function make(input: Partial<Interface> = {}): Interface {
  // The acquired service canonicalizes default tmp; use it instead of Path.tmp for path comparisons.
  return {
    home: Path.home,
    data: Path.data,
    cache: Path.cache,
    config: Path.config,
    state: Path.state,
    tmp: input.tmp ?? Path.tmp,
    bin: Path.bin,
    log: Path.log,
    repos: Path.repos,
    ...input,
  }
}

/**
 * Adopts the `aicraft` tree once, before the first Vulkara directory exists. The legacy app name is spelled out here
 * on purpose: this is the only place that still knows it, and the copy is skipped as soon as a target is present.
 */
async function adoptLegacy(service: Interface) {
  const legacyApp = "aicraft"
  const legacy = roots(legacyApp)
  const pairs: Array<[string, string]> = [
    [legacy.data, service.data],
    [legacy.config, service.config],
    [legacy.state, service.state],
    [path.join(service.home, `.${legacyApp}`), path.join(service.home, ".vulkara")],
  ]
  await Promise.all(pairs.map(([from, to]) => moveIfMissing(from, to)))
}

async function moveIfMissing(from: string, to: string) {
  if (from === to) return
  const present = (directory: string) =>
    fs.promises.access(directory).then(
      () => true,
      () => false,
    )
  if ((await present(to)) || !(await present(from))) return
  await fs.promises.mkdir(path.dirname(to), { recursive: true })
  // A rename is atomic on the same volume; a cross-volume copy leaves the legacy tree in place on failure, so the
  // next launch simply retries instead of starting with half a data directory.
  await fs.promises.rename(from, to).catch(() => fs.promises.cp(from, to, { recursive: true }))
}

const acquire = (input: Partial<Interface>) =>
  Effect.gen(function* () {
    const service = Service.of(make(input))
    yield* Effect.promise(() => adoptLegacy(service).catch(() => undefined))
    yield* Effect.promise(() =>
      Promise.all(
        [service.data, service.config, service.state, service.log, service.bin, service.repos, service.tmp].map(
          (directory) => fs.promises.mkdir(directory, { recursive: true }),
        ),
      ),
    )
    const canonicalTmp = yield* Effect.promise(() => fs.promises.realpath(service.tmp))
    return Service.of({ ...service, tmp: input.tmp ?? canonicalTmp })
  })

const layer = Layer.effect(
  Service,
  Effect.suspend(() => acquire({ config: process.env.VULKARA_CONFIG_DIR ?? Path.config })),
)

export const node = makeGlobalNode({ service: Service, layer: layer, deps: [] })

export const layerWith = (input: Partial<Interface>) => Layer.effect(Service, acquire(input))

export * as Global from "./global.js"
