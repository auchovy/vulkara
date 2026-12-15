import { $ } from "bun"
import { existsSync } from "node:fs"
import { chmod, copyFile, mkdir, readdir, rm, stat, symlink } from "node:fs/promises"
import { constants, setPriority } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { embeddingTarget, serverFileName } from "../src/main/service/embedding"
import { prepareDevElectron } from "./dev-electron"
import { compatLinks, FALLBACK_MODEL_FILE, MODEL_FILE, rootFileNames, VERSION_FILE } from "./embedding-assets"
import { downloadCliToResources, windowsify } from "./utils"

type ServerSource = { type: "build" } | { type: "download"; version: string }

type DevOptions = { server: ServerSource; electron: string[] }

export async function main() {
  process.env.VULKARA_CHANNEL = "local"
  process.env.VULKARA_VERSION ??= `2.0.0-local-${Date.now()}`
  process.env.VULKARA_DISABLE_CHANNEL_DB = "0"
  const options = selectOptions()

  if (options.server.type === "build") process.env.VULKARA_DESKTOP_SERVER_CHANNEL = "local"
  process.env.VULKARA_DESKTOP_ISOLATED_SERVER ??= "1"
  await prepareDesktop()
  await prepareServer(options.server)
  await prepareSdk()
  await prepareEmbedding()
  await startDesktop(options.electron)
}

// The creator skill resolves the plugin SDK from VULKARA_SDK_ROOT. Rebuilding every workspace package on every
// development start costs minutes, so the tree built once is reused until it is removed.
async function prepareSdk() {
  if (existsSync(join(import.meta.dirname, "../resources/sdk/npm"))) return
  console.log("Building the plugin SDK for the first development run")
  await $`bun run script/sdk.ts`
}

async function prepareDesktop() {
  // `resources/icons` is a shared repository asset; a sandbox only reads it unless the tree has never been
  // prepared, so it does not rewrite the directory a concurrent dev instance starts its windows from.
  const iconsReady = process.env.VULKARA_DESKTOP_SANDBOX === "1" && existsSync(join(import.meta.dirname, "../resources/icons"))

  await Promise.all([
    $`bun run install-electron`,
    iconsReady
      ? Promise.resolve()
      : $`bun ./script/copy-icons.ts ${process.env.VULKARA_CHANNEL ?? "dev"}`,
  ])

  if (process.platform === "darwin")
    process.env.ELECTRON_EXEC_PATH = await prepareDevElectron({
      name: process.env.VULKARA_DESKTOP_APP_NAME ?? "Vulkara Dev",
      id: process.env.VULKARA_DESKTOP_APP_ID ?? "changhong.vulkara.desktop.dev",
    })
}

/**
 * A packaged install gets its memory runtime from `bundledEmbeddingEnv`; a dev run never reaches it
 * because that step only wires `app.isPackaged`. Stage the same per-target file set into the dev
 * cache, recreate the compatibility links and execute bits the repository cannot carry, and point
 * the environment at it before Electron starts, so every development run gets the vector channel
 * too. A host with no runtime directory for its platform keeps the trigger + lexical fallback.
 */
export async function prepareEmbedding() {
  const target = embeddingTarget(process.platform, process.arch)

  if (target === undefined) return

  const source = join(import.meta.dirname, "../resources/embedding")

  if (!existsSync(join(source, target)))
    throw new Error(`embedding runtime missing for ${target}; stage it with bun run script/embedding-assets.ts`)
  const version = (await Bun.file(join(source, VERSION_FILE)).text()).trim()
  const cache = join(import.meta.dirname, "../node_modules/.cache/vulkara-embedding")

  const name = `${target}-${version}`

  const dest =
    (await readyCopy(cache, name)) ??
    (await stageCopy(source, target, join(cache, `${name}.build-${crypto.randomUUID()}`)))

  // A sandbox only reads this shared runtime cache; pruning belongs to the dev instance that owns it.
  if (process.env.VULKARA_DESKTOP_SANDBOX !== "1") await pruneCopies(cache, target, name)

  const server = join(dest, serverFileName(process.platform))

  process.env.VULKARA_LLAMA_SERVER = server
  process.env.VULKARA_EMBED_MODEL = join(dest, MODEL_FILE)
  process.env.VULKARA_EMBED_MODEL_FALLBACK = join(dest, FALLBACK_MODEL_FILE)
}

// A copy only gets `ready` once every file is in place; the newest ready copy is the one to use.
async function readyCopy(cache: string, name: string) {
  const entries = await readdir(cache).catch(() => [])

  const candidates = entries.filter(
    (entry) => (entry === name || entry.startsWith(`${name}.build-`)) && existsSync(join(cache, entry, "ready")),
  )

  const stamped = await Promise.all(
    candidates.map(async (entry) => ({
      directory: join(cache, entry),
      modified: await stat(join(cache, entry, "ready")).then(
        (info) => info.mtimeMs,
        () => 0,
      ),
    })),
  )

  return stamped.sort((a, b) => b.modified - a.modified)[0]?.directory
}

// A runtime a previous dev server still runs cannot be replaced on Windows, so each build gets a directory of its
// own. Copies of the current version stay: another dev or sandbox instance may have selected one or still be
// staging one, and removing it would break its next spawn. Only older versions are removed best effort.
async function pruneCopies(cache: string, target: string, name: string) {
  const entries = await readdir(cache).catch(() => [])
  const current = (entry: string) => entry === name || entry.startsWith(`${name}.`)

  await Promise.all(
    entries
      .filter((entry) => entry.startsWith(`${target}-`) && !current(entry))
      .map((entry) =>
        rm(join(cache, entry), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined),
      ),
  )
}

async function stageCopy(source: string, target: string, dest: string) {
  await mkdir(dest, { recursive: true })
  const shared = rootFileNames().filter((name) => existsSync(join(source, name)))
  const runtime = await readdir(join(source, target))
  await Promise.all([
    ...shared.map((name) => copyFile(join(source, name), join(dest, name))),
    ...runtime.map((name) => copyFile(join(source, target, name), join(dest, name))),
  ])
  const names = [...shared, ...runtime]
  const links = compatLinks(target, names).filter((link) => !names.includes(link.link))
  await Promise.all(links.map((link) => symlink(link.to, join(dest, link.link))))

  // Windows checkouts lose the executable bit the sidecar spawn needs on unix; the dev cache is
  // ours to rewrite, unlike the tracked resources directory.
  if (process.platform !== "win32") await Promise.all(names.map((name) => chmod(join(dest, name), 0o755)))
  await Bun.write(join(dest, "ready"), "")

  return dest
}

function selectOptions(): DevOptions {
  const args = process.argv.slice(2)
  const build = args.indexOf("--build-server")
  const download = args.indexOf("--download-server")

  if (build >= 0 && download >= 0) {
    throw new Error("--build-server and --download-server cannot be used together")
  }

  if (download >= 0 && !args[download + 1]) throw new Error("--download-server requires a version")
  const consumed = new Set([build, download, download >= 0 ? download + 1 : -1])

  return {
    server: download >= 0 ? { type: "download", version: args[download + 1] } : { type: "build" },
    electron: args.filter((_, index) => !consumed.has(index)),
  }
}

async function prepareServer(source: ServerSource) {
  if (source.type === "download")
    return downloadCliToResources(source.version, windowsify("resources/vulkara-cli-dev"))

  // The pairing web UI is built into the repository's shared `packages/app/dist`; a sandbox is a
  // throwaway world and must not rewrite the tree a concurrent dev instance serves.
  if (process.env.VULKARA_DESKTOP_SANDBOX !== "1") buildWebUi()

  process.env.VULKARA_DESKTOP_BUN = process.execPath
  process.env.VULKARA_DESKTOP_CLI_DEV = join(import.meta.dirname, "../../cli")

  if (process.platform !== "win32") return
  process.env.VULKARA_DESKTOP_WSL_CLI_BUILD = join(import.meta.dirname, "../../cli/script/build.ts")
  process.env.VULKARA_DESKTOP_WSL_CLI_OUTPUT = join(import.meta.dirname, "../resources/vulkara-cli-wsl")
}

// The source CLI serves packages/app/dist only to paired devices, and nothing on the way to the
// desktop window reads it, so it builds alongside startup instead of before it. Idle priority also
// lowers its disk and memory priority on Windows; below-normal still delayed the window by seconds.
function buildWebUi() {
  const started = performance.now()

  const build = Bun.spawn([process.execPath, "run", "build"], {
    cwd: join(import.meta.dirname, "../../app"),
    env: { ...process.env, VITE_VULKARA_SERVER_MODE: "origin" },
    stdio: ["ignore", "ignore", "ignore"],
  })

  setPriority(build.pid, constants.priority.PRIORITY_LOW)
  build.unref()
  void build.exited.then((code) =>
    console.log(
      code === 0
        ? `Built the pairing web UI in ${((performance.now() - started) / 1000).toFixed(1)} s`
        : `Pairing web UI build failed with code ${code}; run 'bun run --cwd packages/app build' to see why`,
    ),
  )
}

async function startDesktop(args: string[]) {
  // Bun's implicit spawn environment omits values set during preparation.
  process.exitCode = await Bun.spawn(
    ["node", fileURLToPath(new URL("../bin/electron-vite.js", import.meta.resolve("electron-vite"))), "dev", ...args],
    { env: process.env, stdio: ["inherit", "inherit", "inherit"] },
  ).exited
}

if (import.meta.main) await main()
