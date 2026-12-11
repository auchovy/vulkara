import { existsSync, readFileSync, realpathSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"

export type RuntimeModuleLoader = () => Record<string, unknown> | Promise<Record<string, unknown>>

// The packages a plugin imports from the host instead of bundling. Schema is here because every server bundle
// externalizes it and a compiled host has no package directory an installer could link onto disk.
export const runtimePackages = ["effect", "@vulkara/vix", "@vulkara/schema"] as const

export function resolveHostPackageRoots(from = import.meta.dir, packages: readonly string[] = runtimePackages) {
  return packages.flatMap((pkgName) => {
    const dir = path.dirname(Bun.resolveSync(`${pkgName}/package.json`, from))
    return [dir, findNodeModulesDir(pkgName, from, dir)]
  })
}

export function loadRuntimeModules(): Readonly<Record<string, RuntimeModuleLoader>> {
  const entries = discoverPluginRuntimeSpecifiers()
  const effectEntry = entries.get("effect")
  if (effectEntry) require(effectEntry)
  return Object.fromEntries(
    [...entries.entries()].map(([specifier, resolved]) => [
      specifier,
      specifier.endsWith("/package.json") ? manifestLoader(resolved) : createLoader(resolved),
    ]),
  )
}

export function discoverPluginRuntimeSpecifiers(
  from = import.meta.dir,
  packages: readonly string[] = runtimePackages,
): ReadonlyMap<string, string> {
  const entries = new Map<string, string>()
  for (const pkgName of packages) {
    const manifestPath = Bun.resolveSync(`${pkgName}/package.json`, from)
    const realDir = path.dirname(manifestPath)
    // Resolve workspace @vulkara/vix paths via node_modules so OpenTUI does not wrap host files in async rewrite loaders.
    const loadDir = findNodeModulesDir(pkgName, from, realDir)
    const toLoadPath = (resolved: string) =>
      loadDir === realDir ? resolved : path.join(loadDir, path.relative(realDir, resolved))
    const rootEntry = Bun.resolveSync(pkgName, from)
    const relParts = path.relative(realDir, rootEntry).replaceAll("\\", "/").split("/")
    const scanDir = relParts.length > 1 ? path.join(realDir, relParts[0]) : realDir
    const ext = path.extname(rootEntry) || ".js"
    const owned = [pkgName, `${pkgName}/package.json`]
    entries.set(pkgName, toLoadPath(rootEntry))
    // A library that reads the host's version asks for `<package>/package.json` (`effect` itself does, through the
    // packages that depend on it). The compiled host has no package directory to answer from, so the manifest is a
    // module like the rest of the table.
    entries.set(`${pkgName}/package.json`, toLoadPath(manifestPath))
    for (const file of new Bun.Glob(`**/*${ext}`).scanSync({ cwd: scanDir })) {
      const normalized = file.replaceAll("\\", "/")
      // The GUI SDK and its Vite preset (`gui/`) run in the desktop app and at build time, never in the server or the TUI.
      if (
        normalized.startsWith("internal/") ||
        normalized.includes("/internal/") ||
        normalized.startsWith("source.") ||
        normalized.startsWith("runtime") ||
        normalized.startsWith("gui/")
      ) {
        continue
      }
      const base = normalized.slice(0, -ext.length)
      if (base === "index") continue
      const candidates = base.endsWith("/index")
        ? [`${pkgName}/${base.slice(0, -"/index".length)}`, `${pkgName}/${base}`]
        : [`${pkgName}/${base}`]
      for (const specifier of candidates) {
        if (entries.has(specifier)) continue
        try {
          entries.set(specifier, toLoadPath(Bun.resolveSync(specifier, from)))
          owned.push(specifier)
        } catch {}
      }
    }
    // Bundles published before the rename import `@vulkara/plugin`. Serving the same modules under that name keeps
    // them loading without a link into a package directory a compiled install does not have.
    if (pkgName === "@vulkara/vix")
      for (const specifier of owned) {
        const alias = specifier.replace(/^@vulkara\/vix/, "@vulkara/plugin")
        const resolved = entries.get(specifier)
        if (resolved !== undefined && !entries.has(alias)) entries.set(alias, resolved)
      }
  }
  return entries
}

export function pluginRuntimeLoaderCode(specifier: string, entries: ReadonlyMap<string, string>) {
  // The deprecated package name is served from the renamed package's files, and loading it by its own name at build
  // time would find no such package on disk.
  const canonical = specifier.replace(/^@vulkara\/plugin(?=\/|$)/, "@vulkara/vix")
  const manifestPath = entries.get(canonical)
  // The compiled host reads nothing from disk, so the manifest is embedded as its text and parsed once here. Both
  // `require("<package>/package.json").version` and `import pkg from "<package>/package.json"` answer it.
  if (manifestPath && canonical.endsWith("/package.json")) {
    const text = readFileSync(manifestPath, "utf8").replace(/^\uFEFF/, "")
    return `() => { const manifest = JSON.parse(${JSON.stringify(text)}); return { ...manifest, default: manifest } }`
  }
  if (canonical.startsWith("effect/")) {
    const slash = canonical.lastIndexOf("/")
    const parent = canonical.slice(0, slash)
    const member = canonical.slice(slash + 1)
    const parentResolved = entries.get(parent)
    const resolved = entries.get(canonical)
    if (
      member !== "index" &&
      parentResolved &&
      resolved &&
      (require(parentResolved) as Record<string, unknown>)[member] === require(resolved)
    ) {
      return `() => require(${JSON.stringify(parent)})[${JSON.stringify(member)}]`
    }
  }
  return `() => require(${JSON.stringify(canonical)})`
}

function manifestLoader(resolved: string): RuntimeModuleLoader {
  return () => {
    const manifest = require(resolved) as Record<string, unknown>
    return { ...manifest, default: manifest }
  }
}

export function createLoader(resolved: string): RuntimeModuleLoader {
  let cached: Record<string, unknown> | undefined
  let pending: Promise<Record<string, unknown>> | undefined
  return () => {
    if (cached) return cached
    if (pending) return pending
    try {
      return (cached = require(resolved) as Record<string, unknown>)
    } catch {
      return (pending = import(pathToFileURL(resolved).href).then(
        (mod: Record<string, unknown>) => (cached = mod),
        (error) => {
          pending = undefined
          throw error
        },
      ))
    }
  }
}

function findNodeModulesDir(pkgName: string, from: string, realDir: string) {
  if (/[/\\]node_modules[/\\]/.test(realDir)) return realDir
  for (let dir = path.resolve(from); ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", pkgName)
    if (existsSync(candidate) && realpathSync(candidate) === realDir) return candidate
    if (path.dirname(dir) === dir) return realDir
  }
}
