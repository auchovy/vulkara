export * as Skill from "./skill.js"

import { Schema } from "effect"
import { Catalog } from "./catalog.js"
import { optional } from "./schema.js"
import { AbsolutePath } from "./schema.js"
import { ephemeral, inventory } from "./event.js"

export const ID = Schema.String.pipe(Schema.brand("Skill.ID"), Schema.annotate({ identifier: "Skill.ID" }))
export type ID = typeof ID.Type

export const Name = Schema.String.pipe(Schema.brand("Skill.Name"), Schema.annotate({ identifier: "Skill.Name" }))
export type Name = typeof Name.Type

export interface DirectorySource extends Schema.Schema.Type<typeof DirectorySource> {}
export const DirectorySource = Schema.Struct({
  type: Schema.tag("directory"),
  path: AbsolutePath,
}).annotate({ identifier: "Skill.DirectorySource" })

export interface UrlSource extends Schema.Schema.Type<typeof UrlSource> {}
export const UrlSource = Schema.Struct({
  type: Schema.tag("url"),
  url: Schema.String,
}).annotate({ identifier: "Skill.UrlSource" })

export interface Info extends Schema.Schema.Type<typeof Info> {}
export const Info = Schema.Struct({
  id: ID,
  name: Name,
  description: Schema.String.pipe(optional),
  autoinvoke: Schema.Boolean.pipe(optional),
  path: AbsolutePath,
  content: Schema.String,
  /**
   * The skill's own inline SVG mark, declared as `icon` in its SKILL.md. It is the skill's identity mark, so the
   * design system's brand-mark exception allows color here even though functional icons stay monochrome.
   */
  icon: Schema.String.pipe(optional),
  /** The shelf the skill browser files this skill under; the client owns the value set. */
  category: Catalog.Category.pipe(optional),
  /** The plugin that contributed this skill; absent for the user's own skills. */
  plugin: Schema.String.pipe(optional),
}).annotate({ identifier: "Skill.Info" })

/** One installable skill as the catalog lists it, whether from this machine or from the registry. */
export interface CatalogEntry extends Schema.Schema.Type<typeof CatalogEntry> {}
export const CatalogEntry = Schema.Struct({
  id: ID,
  name: Name,
  description: Schema.String.pipe(optional),
  content: Schema.String,
  icon: Schema.String.pipe(optional),
  category: Catalog.Category.pipe(optional),
}).annotate({ identifier: "Skill.CatalogEntry" })

const Updated = ephemeral({ type: "skill.updated", schema: {} })
export const Event = { Updated, Definitions: inventory(Updated) }

export interface EmbeddedSource extends Schema.Schema.Type<typeof EmbeddedSource> {}
export const EmbeddedSource = Schema.Struct({
  type: Schema.tag("embedded"),
  skill: Schema.suspend(() => Info),
}).annotate({ identifier: "Skill.EmbeddedSource" })

export type Source = DirectorySource | UrlSource | EmbeddedSource
export const Source = Object.assign(
  Schema.Union([DirectorySource, UrlSource, EmbeddedSource]).pipe(
    Schema.toTaggedUnion("type"),
    Schema.annotate({ identifier: "Skill.Source" }),
  ),
  {
    equals: (a: Source, b: Source) => {
      if (a.type !== b.type) return false
      if (a.type === "directory" && b.type === "directory") return a.path === b.path
      if (a.type === "url" && b.type === "url") return a.url === b.url
      if (a.type === "embedded" && b.type === "embedded") return a.skill.id === b.skill.id
      return false
    },
    key: (source: Source) =>
      source.type === "directory"
        ? `directory:${source.path}`
        : source.type === "url"
          ? `url:${source.url}`
          : `embedded:${source.skill.id}`,
  },
)
