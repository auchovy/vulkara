/**
 * The Explore catalog: the plugins and skills people publish for Vulkara, as the sidebar's "Discover" lists.
 *
 * The server answers one merged list: the bundles this machine already has in `~/.distribution/` and the ones the
 * configured registry publishes. A version the registry serves carries a download URL and its checksum; a version
 * that exists only here carries neither, so the card can say what it can install and what it cannot.
 */
import type { PluginLocalEntry } from "@vulkara/client/promise"
import { Catalog } from "@vulkara/schema/catalog"

/** One installable version: where it is, and — when a registry serves it — where to download it from and what it must hash to. */
export type CatalogVersion = {
  version: string
  file: string
  url?: string
  sha256?: string
  size?: number
}

export type CatalogPlugin = {
  id: string
  name: string
  /** Which shelf the list groups this entry under. */
  category: Catalog.Category | undefined
  /** The publisher shown under the name on the detail page. */
  author: string
  /** One line under the name in the list. */
  description: string
  /** The plugin's own inline SVG mark, when its manifest declares `display.icon`. */
  icon?: string
  /** The plugin's README, the longer introduction its own page shows; the list's description stands in when absent. */
  details?: string
  /** The npm package a config entry loads the plugin from. */
  package: string
  repository: string
  /**
   * Ships inside the app: installing only writes the config entry that enables it, so no package is downloaded.
   */
  integrated?: boolean
  /**
   * A single-file `.vix` bundle. There is no package to fetch and no config entry to write: the host unpacks the
   * file into `~/.vulkara/vix/<id>/`, so the card shows the bundle instead of offering a package install.
   */
  bundle?: { file: string; format: "vix" }
  /** The version shown on the install card. */
  version?: string
  /** Every version available in the local discover directory, newest first. */
  versions?: readonly CatalogVersion[]
  /** Tool families the plugin registers, for the install card. */
  tools?: readonly string[]
  /** MCP servers the plugin starts, when the catalog knows them. */
  mcpServers?: readonly { name: string }[]
  /** Skills the plugin ships, when the catalog knows them. */
  skills?: readonly { name: string; description: string }[]
  /** The interpreter environment installing this plugin prepares, when its manifest declares one. */
  runtime?: NonNullable<PluginLocalEntry["runtime"]>
}

export type CatalogSkill = {
  /** Also the SKILL.md directory name, so it must stay a lowercase hyphenated slug. */
  id: string
  title: string
  description: string
  /** The skill's own inline SVG mark, when its SKILL.md declares `icon`. */
  icon?: string
  /** The client-defined shelf this skill belongs to, when its SKILL.md declares a known one. */
  category?: Catalog.Category
  /** The markdown body written below the frontmatter. */
  instructions: string
}

export type CatalogSource = {
  plugins: readonly CatalogPlugin[]
  skills: readonly CatalogSkill[]
}

export type CatalogServer = {
  api: {
    experimental: {
      plugin: { local: () => Promise<{ data: PluginLocalEntry[] }> }
      skill: { local: () => Promise<{ data: readonly LocalSkill[] }> }
    }
  }
}

type LocalSkill = {
  id: string
  name: string
  description?: string
  icon?: string
  category?: string
  content: string
}

/**
 * The skills shelf reads the local distribution directory, where each skill is a directory with a `SKILL.md`.
 * Results are newest first by id, matching how the plugin shelf lists bundle versions.
 */
export function loadCatalog(server: CatalogServer): Promise<CatalogSource> {
  return server.api.experimental.skill.local().then((result) => ({
    plugins: [],
    skills: result.data.map((skill) => {
      const entry: CatalogSkill = {
        id: skill.id,
        title: skill.name,
        description: skill.description ?? "",
        instructions: skill.content,
      }

      if (skill.icon) entry.icon = skill.icon

      if (Catalog.isCategory(skill.category)) entry.category = skill.category

      return entry
    }),
  }))
}

/**
 * Maps one catalog entry onto a card. The server merges the local bundles with the registry's published ones, so an
 * entry reads the same before and after installing; its versions are newest first, as the server returns them.
 */
export function loadPluginCatalog(server: {
  api: { experimental: { plugin: { catalog: () => Promise<{ data: PluginLocalEntry[] }> } } }
}): Promise<CatalogSource> {
  return server.api.experimental.plugin.catalog().then((result) => ({
    plugins: result.data.map((entry) => {
      const newest = entry.versions[0]
      const display = entry.display

      const plugin: CatalogPlugin = {
        id: entry.id,
        name: display?.name ?? entry.id,
        category: categoryOf(display?.category),
        author: display?.author ?? "",
        description: display?.description ?? "",
        package: entry.id,
        repository: display?.repository ?? "",
        bundle: { file: newest?.file ?? `${entry.id}.vix`, format: "vix" },
        versions: entry.versions,
      }

      if (display?.icon) plugin.icon = display.icon

      if (entry.details) plugin.details = entry.details

      if (newest) plugin.version = newest.version

      if (display?.tools) plugin.tools = display.tools

      if (entry.runtime) plugin.runtime = entry.runtime

      if (display?.skills) {
        plugin.skills = display.skills.map((skill) => ({ name: skill.name, description: skill.description }))
      }

      return plugin
    }),
    skills: [],
  }))
}

/**
 * The client's categories only. A value the product does not ship has no shelf to land on, so it is left out instead
 * of being guessed into a heading the author never asked for.
 */
export function categoryOf(input: string | undefined): Catalog.Category | undefined {
  return Catalog.isCategory(input) ? input : undefined
}

/**
 * The release an installed version can move to. A catalog entry lists its versions newest first, so an installed
 * version found later in that list has a newer release; one the catalog never published, or one that is already
 * newest, says nothing about an update.
 */
export function updateOf(entry: CatalogPlugin | undefined, installed: string | undefined): CatalogPlugin | undefined {
  if (entry === undefined || installed === undefined) return undefined

  const index = entry.versions?.findIndex((version) => version.version === installed) ?? -1

  return index > 0 ? entry : undefined
}
