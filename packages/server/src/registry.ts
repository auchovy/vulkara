import { SkillLocal } from "@vulkara/kernel/skill/local"
import { Catalog } from "@vulkara/schema/catalog"
import { Plugin } from "@vulkara/schema/plugin"
import { PluginManifest } from "@vulkara/schema/plugin-manifest"
import { Skill } from "@vulkara/schema/skill"
import { PluginLocal } from "@vulkara/vkx/local"
import { Schema } from "effect"
import path from "node:path"
import { readFile } from "node:fs/promises"

/**
 * The published catalog, read from the distribution service and merged with what this machine already has.
 *
 * The registry is a deployment setting, not a client one: a client may talk to a server on another machine, so the
 * server resolves the base URL and the renderer never fetches the registry itself (its origin is often a self-signed
 * address, and a renderer cannot be given a trust anchor).
 */
const Entry = Schema.Struct({
  id: Schema.String,
  display: Plugin.Display.pipe(Schema.optional),
  // The store sends `null` for a plugin that declares no interpreter.
  runtime: Schema.NullOr(PluginManifest.Runtime).pipe(Schema.optional),
  versions: Schema.Array(
    Schema.Struct({
      version: Schema.String,
      file: Schema.String,
      url: Schema.String,
      sha256: Schema.String,
      size: Schema.Finite,
    }),
  ),
})

// The store validates the category when a skill is published, but an older store may not send the field at all.
const SkillEntry = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String.pipe(Schema.optional),
  category: Schema.String.pipe(Schema.optional),
  icon: Schema.String.pipe(Schema.optional),
  content: Schema.String,
})

const PublishedCatalog = Schema.Struct({
  plugins: Schema.Array(Entry),
  skills: Schema.Array(SkillEntry).pipe(Schema.optional),
})

type PublishedSkills = readonly (typeof SkillEntry.Type)[]

/** A registry entry as this machine's catalog speaks it: the same shape, with the download fields kept. */
const fromRegistry = (entries: readonly (typeof Entry.Type)[]): Plugin.LocalEntry[] =>
  entries.map((entry) => ({
    id: entry.id,
    ...(entry.display === undefined ? {} : { display: entry.display }),
    ...(entry.runtime === undefined || entry.runtime === null ? {} : { runtime: entry.runtime }),
    versions: entry.versions.map((version) => ({
      version: version.version,
      file: version.file,
      url: version.url,
      sha256: version.sha256,
      size: version.size,
    })),
  }))

const skillsFromRegistry = (entries: PublishedSkills): Skill.CatalogEntry[] =>
  entries.map((entry) => ({
    id: Skill.ID.make(entry.id),
    name: Skill.Name.make(entry.name),
    content: entry.content,
    ...(entry.description === undefined ? {} : { description: entry.description }),
    ...(entry.icon === undefined || entry.icon === "" ? {} : { icon: entry.icon }),
    ...(entry.category === undefined || !Catalog.isCategory(entry.category) ? {} : { category: entry.category }),
  }))

/**
 * One entry per plugin id. The local bundle wins for what it knows best (its display and its README), the registry
 * wins for what only it can say (a download URL and its checksum), and versions are unioned newest first so the app's
 * "first version" is the newest either side has.
 */
export function merge(local: readonly Plugin.LocalEntry[], registry: readonly Plugin.LocalEntry[]) {
  const entries = new Map<string, Plugin.LocalEntry>(registry.map((entry) => [entry.id, entry]))

  for (const entry of local) {
    const remote = entries.get(entry.id)
    entries.set(
      entry.id,
      remote === undefined ? entry : { ...remote, ...entry, versions: versions(entry.versions, remote.versions) },
    )
  }

  return [...entries.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

function versions(local: Plugin.LocalEntry["versions"], registry: Plugin.LocalEntry["versions"]) {
  const byVersion = new Map(local.map((version) => [version.version, version]))

  for (const version of registry) byVersion.set(version.version, { ...byVersion.get(version.version), ...version })

  return [...byVersion.values()].sort((a, b) => -PluginLocal.compareVersions(a.version, b.version))
}

/**
 * One entry per skill id, sorted by id. A local discover bundle wins over the registry entry with the same id: it
 * is what this machine already has, so the catalog shows it instead of a second copy.
 */
export function mergeSkills(local: readonly Skill.Info[], registry: readonly Skill.CatalogEntry[]): Skill.CatalogEntry[] {
  const entries = new Map<string, Skill.CatalogEntry>(registry.map((entry) => [entry.id, entry]))

  for (const skill of local) entries.set(skill.id, SkillLocal.catalogEntry(skill))

  return [...entries.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

function settings() {
  return { url: process.env.VULKARA_REGISTRY_URL?.trim() ?? "", ca: process.env.VULKARA_REGISTRY_CA?.trim() ?? "" }
}

/**
 * A published catalog changes far less often than a page is opened, so one answer is reused for a minute. After that
 * the registry is asked again with the ETag it gave: a 304 costs a round trip but no body, and keeps the answer for
 * another minute.
 */
const CATALOG_FRESH_MS = 60_000

type CatalogEntries = { plugins: Plugin.LocalEntry[]; skills: Skill.CatalogEntry[] }

let cached: { url: string; at: number; etag?: string; entries: CatalogEntries } | undefined

/** The registry's published catalog, or nothing when this deployment configures no registry. */
export async function catalog(): Promise<CatalogEntries> {
  const { url } = settings()

  if (url === "") return { plugins: [], skills: [] }

  const now = Date.now()
  const hit = cached?.url === url ? cached : undefined

  if (hit !== undefined && now - hit.at < CATALOG_FRESH_MS) return hit.entries

  const response = await request(new URL("/api/v1/catalog", url), hit?.etag)

  if (response.status === 304 && hit !== undefined) {
    cached = { ...hit, at: now }
    return hit.entries
  }

  if (!response.ok) throw new Error(`The registry answered ${response.status} for its catalog.`)

  const published = Schema.decodeUnknownSync(PublishedCatalog)(await response.json())
  const entries = {
    plugins: fromRegistry(published.plugins),
    skills: skillsFromRegistry(published.skills ?? []),
  }
  const etag = response.headers.get("etag")
  cached = { url, at: now, ...(etag === null ? {} : { etag }), entries }

  return entries
}

/** One plugin's README as the registry publishes it, checked against this plugin id. */
export async function readme(id: string, version?: string): Promise<string> {
  const { url } = settings()

  if (url === "") throw new Error("This deployment configures no plugin registry.")

  const target = new URL(`/api/v1/plugins/${encodeURIComponent(id)}/readme`, url)
  if (version !== undefined && version !== "") target.searchParams.set("version", version)

  const response = await request(target)

  if (!response.ok) throw new Error(`The registry answered ${response.status} for the ${id} README.`)

  return await response.text()
}

/**
 * A registry certificate that is not in the system store is trusted through `VULKARA_REGISTRY_CA` (a PEM path) rather
 * than by turning verification off: the deployment adds one anchor, nothing else changes.
 */
async function request(target: URL, etag?: string) {
  const { ca } = settings()

  return fetch(target, {
    headers: {
      accept: "application/json",
      "accept-encoding": "identity",
      ...(etag === undefined ? {} : { "if-none-match": etag }),
    },
    signal: AbortSignal.timeout(15_000),
    ...(ca === "" ? {} : { tls: { ca: await readFile(path.resolve(ca), "utf8") } }),
  })
}
