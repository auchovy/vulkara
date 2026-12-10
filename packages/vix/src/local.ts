export * as PluginLocal from "./local.js"

import type { Plugin } from "@vulkara/schema/plugin"
import { Catalog } from "@vulkara/schema/catalog"
import { PluginManifest } from "@vulkara/schema/plugin-manifest"
import { Option, Schema } from "effect"
import { readdir, readFile, stat } from "node:fs/promises"
import path from "node:path"

/**
 * The local discover directory mirrors what a registry would publish: one folder per plugin id, one folder per
 * version inside it, and the `.vix` bundle in that version folder. The app lists it as the catalog, so this
 * machine can try the full install flow before a registry exists. Plugins and skills share one distribution root.
 */
export const root = (home: string) => path.join(home, ".distribution", "plugins")

/** Where installed bundles are unpacked, one directory per plugin id. */
export const installRoot = (home: string) => path.join(home, ".vulkara", "vix")

/**
 * Where an unpack stays until it is complete enough to move into the install root. It must stay outside that root:
 * discovery watches the root, and on Windows a watcher or loader that opens a file inside a half-unpacked staging
 * holds a handle that makes the final rename fail with EPERM. Same volume as the install root, so the rename holds.
 */
export const stagingRoot = (home: string) => path.join(home, ".vulkara", "vix-staging")

type Manifest = {
  id?: unknown
  version?: unknown
  display?: unknown
  skills?: unknown
  runtime?: unknown
}

type Found = { version: string; file: string; manifest?: Manifest; details?: string }

/**
 * Reading a bundle means opening the archive for its manifest and its README, which costs more the larger the plugin
 * is. The answer only changes when a bundle appears, disappears or is rewritten, so it is kept until the directory
 * says otherwise: a snapshot of every `.vix` file's path, mtime and size is cheap to take and exact enough.
 */
const listings = new Map<string, { snapshot: string; entries: Plugin.LocalEntry[] }>()

/** Every id with at least one bundle, newest version first, keyed by id. */
export async function list(input: { home: string }): Promise<Plugin.LocalEntry[]> {
  const directory = root(input.home)
  const ids = await readdir(directory, { withFileTypes: true }).catch(() => [])
  const folders = ids.filter((entry) => entry.isDirectory())
  const snapshot = await fingerprint(directory, folders)
  const cached = listings.get(directory)

  if (cached?.snapshot === snapshot) return cached.entries

  const entries = await Promise.all(folders.map((entry) => read(directory, entry.name)))
  const listing = entries
    .filter((entry): entry is Plugin.LocalEntry => entry !== undefined)
    .sort((a, b) => compare(a.id, b.id))

  listings.set(directory, { snapshot, entries: listing })
  return listing
}

/** What the listing was built from, so a changed, added or removed bundle invalidates exactly that listing. */
async function fingerprint(directory: string, folders: readonly { name: string }[]) {
  const ids = await Promise.all(
    folders.map(async (folder) => {
      const versions = await readdir(path.join(directory, folder.name), { withFileTypes: true }).catch(() => [])
      const stamps = await Promise.all(
        versions
          .filter((version) => version.isDirectory())
          .map(async (version) => {
            const names = await readdir(path.join(directory, folder.name, version.name)).catch(() => [])
            const bundle = names.find((name) => name.endsWith(".vix"))
            if (bundle === undefined) return `${version.name}:none`
            const info = await stat(path.join(directory, folder.name, version.name, bundle)).catch(() => undefined)
            return `${version.name}/${bundle}:${info?.mtimeMs ?? 0}:${info?.size ?? 0}`
          }),
      )
      return `${folder.name}[${stamps.sort().join(",")}]`
    }),
  )

  return ids.sort().join("|")
}

export function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}

/** Semver order when both versions parse, byte order otherwise. */
export function compareVersions(a: string, b: string) {
  const ordered = semver(a, b)
  return ordered ?? compare(a, b)
}

async function read(directory: string, id: string): Promise<Plugin.LocalEntry | undefined> {
  const versions = await readdir(path.join(directory, id), { withFileTypes: true }).catch(() => [])
  const found = (
    await Promise.all(
      versions.filter((entry) => entry.isDirectory()).map((entry) => readVersion(path.join(directory, id), entry.name)),
    )
  )
    .filter((entry): entry is Found => entry !== undefined)
    .sort((a, b) => compareVersions(a.version, b.version))
    .reverse()
  if (found.length === 0) return undefined

  // The newest bundle describes the plugin; older versions keep their own bundle but share the entry's copy.
  const display = found.map((entry) => displayOf(entry.manifest)).find((entry) => entry !== undefined)
  const runtime = found.map((entry) => runtimeOf(entry.manifest)).find((entry) => entry !== undefined)
  // `found` is newest first, so the introduction comes from the version the card offers to install.
  const details = found[0]?.details
  return {
    id,
    ...(display ? { display } : {}),
    ...(details ? { details } : {}),
    ...(runtime ? { runtime } : {}),
    versions: found.map((entry) => ({ version: entry.version, file: entry.file })),
  }
}

async function readVersion(directory: string, version: string): Promise<Found | undefined> {
  const folder = path.join(directory, version)
  const files = await readdir(folder).catch(() => [])
  const file = files.find((name) => name.endsWith(".vix"))
  if (!file) return undefined
  const { manifest, details } = await readBundle(path.join(folder, file))
  // A bundle naming a category the client does not ship has no shelf to land on, so it is not discoverable either.
  if (!hasKnownCategory(manifest)) return undefined
  return { version, file, manifest, details }
}

function hasKnownCategory(manifest: Manifest | undefined) {
  if (typeof manifest?.display !== "object" || manifest.display === null) return true
  const category = (manifest.display as { category?: unknown }).category
  return category === undefined || Catalog.isCategory(category)
}

/**
 * The manifest travels inside the archive, so listing a version opens it. A bundle is self-contained on purpose:
 * the version directory holds one `.vix` and nothing else. Opening a large bundle (a plugin that ships a browser
 * driver) is the accepted cost of keeping the distribution directory clean.
 *
 * The same open reads the bundle's README, which every generated plugin project writes and packs: that is the
 * introduction a card shows once it is opened, in place of the manifest's one-line description.
 */
async function readBundle(file: string): Promise<{ manifest?: Manifest; details?: string }> {
  const archive = new Bun.Archive(new Uint8Array(await readFile(file)))
  const files = await archive.files()
  const declared = files.get("METAINF")
  if (!declared) return {}
  const parsed: unknown = await declared.json().catch(() => undefined)
  const readme = (await files.get("README.md")?.text())?.trim()
  return {
    manifest: isManifest(parsed) ? parsed : undefined,
    ...(readme ? { details: readme } : {}),
  }
}

function isManifest(input: unknown): input is Manifest {
  return typeof input === "object" && input !== null
}

/** The runtime the newest bundle declares, read with the same schema the host prepares it from. */
function runtimeOf(manifest: Manifest | undefined): Plugin.LocalEntry["runtime"] {
  return Option.getOrUndefined(Schema.decodeUnknownOption(PluginManifest.Runtime)(manifest?.runtime))
}

/**
 * The browser card a manifest declares. Exported for the loader: an installed bundle whose module export
 * projects fewer fields (older packs dropped `icon`) is filled from its own manifest, so the installed card
 * matches the catalog card the user installed from.
 */
export function displayOf(manifest: { display?: unknown; skills?: unknown } | undefined): Plugin.Display | undefined {
  if (typeof manifest?.display !== "object" || manifest.display === null) return undefined
  const display = manifest.display as Partial<Plugin.Display>
  if (typeof display.name !== "string" || typeof display.description !== "string") return undefined
  const skills = skillsOf(display.skills) ?? skillsOf(manifest.skills)
  const author = text(display.author)
  const repository = text(display.repository)
  const icon = text(display.icon)
  return {
    name: display.name,
    description: display.description,
    ...(author ? { author } : {}),
    ...(repository ? { repository } : {}),
    ...(Catalog.isCategory(display.category) ? { category: display.category } : {}),
    ...(icon ? { icon } : {}),
    ...(Array.isArray(display.tools) ? { tools: display.tools } : {}),
    ...(skills ? { skills } : {}),
  } as Plugin.Display
}

/** A declared string worth showing. A blank declaration reads as absent, so the card falls back to what it has. */
function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined
}

/** `display.skills` and a bundle's top-level `skills` share the fields a card reads; `path` only matters in the pack. */
function skillsOf(input: unknown): Plugin.Display["skills"] {
  if (!Array.isArray(input)) return undefined
  const skills = input.flatMap((item) => {
    if (typeof item !== "object" || item === null) return []
    const skill = item as { id?: unknown; name?: unknown; description?: unknown; icon?: unknown }
    if (typeof skill.id !== "string" || typeof skill.name !== "string" || typeof skill.description !== "string")
      return []
    const icon = text(skill.icon)
    return [
      {
        id: skill.id,
        name: skill.name,
        description: skill.description,
        ...(icon ? { icon } : {}),
      },
    ]
  })
  return skills.length > 0 ? skills : undefined
}

function semver(a: string, b: string) {
  try {
    return Bun.semver.order(a, b) as -1 | 0 | 1
  } catch {
    return undefined
  }
}
