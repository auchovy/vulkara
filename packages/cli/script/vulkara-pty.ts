import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import path from "node:path"

export type VulkaraPtyAsset = {
  readonly source: string
  readonly version: string
  readonly sha256: string
}

type Target = {
  readonly platform: string
  readonly arch: string
  readonly libc?: "glibc" | "musl"
}

const core = createRequire(path.resolve(import.meta.dirname, "../../kernel/package.json"))
const pty = createRequire(core.resolve("@opencode/pty/package.json"))

export async function resolveVulkaraPty(target: Target): Promise<VulkaraPtyAsset | undefined> {
  if (target.platform !== "darwin" && target.platform !== "linux" && target.platform !== "win32") return undefined
  if (target.arch !== "arm64" && target.arch !== "x64") return undefined

  const suffix = [target.platform, target.arch, target.platform === "linux" ? (target.libc ?? "glibc") : undefined]
    .filter(Boolean)
    .map((value) => (value === "glibc" ? "gnu" : value))
    .join("-")
  const name = `@opencode/pty-${suffix}`
  const local = process.env.VULKARA_PTY_BIN
  if (local && (target.platform !== process.platform || target.arch !== process.arch))
    throw new Error("VULKARA_PTY_BIN can only be embedded in a build for the current platform and architecture")
  const source = local
    ? path.resolve(local)
    // The published platform package ships `bin/opencode-pty[.exe]`; its `exports` map declares that exact path. The
    // fork's own `@vulkara/pty` (packages/process-daemon/npm) will ship `vulkara-pty`, so switching that dependency
    // must change this name too, and an unmatched name fails here loudly instead of embedding the wrong file.
    : pty.resolve(`${name}/bin/${target.platform === "win32" ? "opencode-pty.exe" : "opencode-pty"}`)
  const manifest: unknown = local
    ? { version: "local" }
    : JSON.parse(await readFile(pty.resolve(`${name}/package.json`), "utf8"))
  if (!manifest || typeof manifest !== "object" || !("version" in manifest) || typeof manifest.version !== "string")
    throw new Error(`Invalid package metadata for ${name}`)

  return {
    source,
    version: manifest.version,
    sha256: createHash("sha256")
      .update(await readFile(source))
      .digest("hex"),
  }
}
