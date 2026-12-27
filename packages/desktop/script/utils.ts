import { chmod, copyFile, mkdtemp, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Option, Schema } from "effect"

const CLI_VERSION = "dev"

const Manifest = Schema.fromJsonString(Schema.Struct({ version: Schema.NonEmptyString }))

export type Channel = "dev" | "beta" | "prod"

export function resolveChannel(): Channel {
  const raw = process.env.VULKARA_CHANNEL

  if (raw === "dev" || raw === "beta" || raw === "prod") return raw

  if (raw === "latest") return "prod"

  return "dev"
}

export const CLI_BINARIES: Array<{ target: string; package: string; os: string; cpu: string }> = [
  {
    target: "darwin-arm64",
    package: "@vulkara/cli-darwin-arm64",
    os: "darwin",
    cpu: "arm64",
  },
  {
    target: "darwin-x64",
    package: "@vulkara/cli-darwin-x64-baseline",
    os: "darwin",
    cpu: "x64",
  },
  {
    target: "windows-arm64",
    package: "@vulkara/cli-windows-arm64",
    os: "win32",
    cpu: "arm64",
  },
  {
    target: "windows-x64",
    package: "@vulkara/cli-windows-x64-baseline",
    os: "win32",
    cpu: "x64",
  },
  {
    target: "linux-x64",
    package: "@vulkara/cli-linux-x64-baseline",
    os: "linux",
    cpu: "x64",
  },
  {
    target: "linux-arm64",
    package: "@vulkara/cli-linux-arm64",
    os: "linux",
    cpu: "arm64",
  },
]

function nativeTarget() {
  const { platform, arch } = process

  if (platform === "darwin") return arch === "arm64" ? "darwin-arm64" : "darwin-x64"

  if (platform === "win32") return arch === "arm64" ? "windows-arm64" : "windows-x64"

  if (platform === "linux") return arch === "arm64" ? "linux-arm64" : "linux-x64"
  throw new Error(`Unsupported platform: ${platform}/${arch}`)
}

export function getCurrentCli(target = process.env.VULKARA_TARGET ?? nativeTarget()) {
  const binaryConfig = CLI_BINARIES.find((item) => item.target === target)

  if (!binaryConfig) throw new Error(`CLI configuration not available for target '${target}'`)

  return binaryConfig
}

export function nodePtyPackage(target?: string) {
  const cli = getCurrentCli(target)

  return `@lydell/node-pty-${cli.os}-${cli.cpu}`
}

export async function downloadCliToResources(version = CLI_VERSION, dest = windowsify("resources/vulkara-cli")) {
  const { $ } = await import("bun")
  const cli = getCurrentCli()
  const directory = await mkdtemp(join(tmpdir(), "vulkara-cli-"))

  try {
    await $`bun install --no-save --cwd ${directory} ${`${cli.package}@${version}`} ${`--os=${cli.os}`} ${`--cpu=${cli.cpu}`}`
    await copyCliToResources(join(directory, "node_modules", cli.package), dest)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }

  console.log(`Copied ${cli.package}@${version} to ${dest}`)
}

export async function copyBuiltCliToResources(root: string, dest = windowsify("resources/vulkara-cli")) {
  const cli = getCurrentCli()
  const directory = cli.package.replace("@vulkara/", "")
  await copyCliToResources(join(root, directory), dest)
}

// The package directory is an npm package: its package.json version is the string the executable
// prints for --version. Writing it next to the executable spares the desktop a ~400 ms spawn of the
// 200 MB binary on first launch.
async function copyCliToResources(pkg: string, dest: string) {
  const cli = getCurrentCli()
  await copyFile(join(pkg, "bin", cli.os === "win32" ? "vulkara.exe" : "vulkara"), dest)
  await prepareCli(dest)

  const manifest = Option.getOrUndefined(
    Schema.decodeUnknownOption(Manifest)(await Bun.file(join(pkg, "package.json")).text()),
  )

  if (!manifest) throw new Error(`Bundled CLI package has no version: ${pkg}`)
  await Bun.write(versionFile(dest), manifest.version)
}

export function versionFile(cli: string) {
  return join(dirname(cli), "vulkara-cli.version")
}

// What a compiled CLI is built from: every workspace package's sources, the build scripts it compiles through, the
// manifests that name them, and the lockfile and catalog that pin third-party versions. Deliberately broad — a test
// or doc file inside `src` costs a needless rebuild, a missed source ships a sidecar missing the fix. Tests and
// `node_modules` are skipped, and desktop packaging scripts are not an input.
const cliSources = [
  "packages/*/src/**/*",
  "packages/cli/script/**/*",
  "packages/kernel/script/**/*",
  "packages/*/package.json",
  "package.json",
  "bun.lock",
]

/**
 * The newest source newer than the built artifact, or undefined when the artifact is current.
 *
 * The desktop build reuses `packages/cli/dist` as it finds it, so a sidecar compiled before a fix to core, vkx or the
 * app ships that fix missing and nothing shows it until a user hits the bug. Compare the artifact with its sources and
 * let the caller rebuild the stale one instead.
 */
export async function staleCliSource(artifact: string, root: string) {
  const built = await newestMtime(artifact)

  if (built === undefined) return undefined

  const newer: Array<{ file: string; modified: number }> = []

  for (const pattern of cliSources) {
    for await (const file of new Bun.Glob(pattern).scan({ cwd: root, onlyFiles: true })) {
      if (!isCliSource(file)) continue

      const modified = (await stat(join(root, file)).catch(() => undefined))?.mtimeMs

      if (modified !== undefined && modified > built) newer.push({ file, modified })
    }
  }

  return newer.toSorted((a, b) => b.modified - a.modified)[0]?.file
}

/** What a desktop build does for its sidecar: reuse a current artifact, rebuild a stale one, download a missing one. */
export type CliSourcePlan = "reuse" | "build" | "download"

export function cliSourcePlan(built: boolean, stale: string | undefined, channel: Channel): CliSourcePlan {
  if (built && stale === undefined) return "reuse"

  // A stale artifact is never what the app should ship, and production has no published CLI to fall back on.
  if (built || channel === "prod") return "build"

  return "download"
}

/** Rebuild the CLI the app ships, targeting exactly the artifact `getCurrentCli` names. */
export async function buildCli(pkgDir: string) {
  const { $ } = await import("bun")

  // `.env()` replaces the whole environment rather than adding to it, so carry it over: the CLI build reads the
  // channel, the release notes and the toolchain from it.
  await $`bun run --cwd ${pkgDir} build`.env({
    ...process.env,
    VULKARA_TARGET: getCurrentCli().package.replace("@vulkara/cli-", ""),
  })
}

function isCliSource(file: string) {
  const parts = file.split(/[/\\]/)

  if (parts.includes("node_modules") || parts.includes("test")) return false

  // The Electron app is not an input: the sidecar runs the CLI and serves the web UI, never desktop's main or renderer
  // code. Without this, every desktop edit would demand a CLI rebuild it does not need.
  if (parts[0] === "packages" && parts[1] === "desktop") return false

  // Tests sit beside the build scripts they cover; they never reach the binary.
  return !/\.test\.[cm]?[jt]sx?$/.test(file)
}

async function newestMtime(target: string) {
  const info = await stat(target).catch(() => undefined)

  if (info === undefined) return undefined

  if (!info.isDirectory()) return info.mtimeMs

  const modified: number[] = []

  for await (const file of new Bun.Glob("**/*").scan({ cwd: target, onlyFiles: true })) {
    const mtime = (await stat(join(target, file)).catch(() => undefined))?.mtimeMs

    if (mtime !== undefined) modified.push(mtime)
  }

  return modified.toSorted((a, b) => b - a)[0]
}

async function prepareCli(dest: string) {
  const { $ } = await import("bun")

  if (process.platform !== "win32") await chmod(dest, 0o755)

  if (process.platform === "darwin") await $`codesign --force --sign - ${dest}`
}

export function windowsify(path: string) {
  if (path.endsWith(".exe")) return path

  return `${path}${process.platform === "win32" ? ".exe" : ""}`
}
