export * as Knowledge from "./knowledge.js"

import { Schema } from "effect"
import { DateTimeUtcFromMillis, NonNegativeInt, optional } from "./schema.js"
import { ProjectID } from "./project-id.js"

/** A library the server can search. */
export const Status = Schema.Literals(["empty", "indexing", "ready", "failed"]).annotate({
  identifier: "Knowledge.Status",
})
export type Status = typeof Status.Type

export const DocumentKind = Schema.Literals(["document", "spreadsheet", "text"]).annotate({
  identifier: "Knowledge.DocumentKind",
})
export type DocumentKind = typeof DocumentKind.Type

/** Why an import left a file out. */
export const DiscardReason = Schema.Literals([
  "duplicate",
  "similar",
  "unsupported",
  "noise",
  "tooLarge",
  "empty",
]).annotate({ identifier: "Knowledge.DiscardReason" })
export type DiscardReason = typeof DiscardReason.Type

/** One file an import left out, with enough detail to explain the decision. */
export const Discard = Schema.Struct({
  reason: DiscardReason,
  /** Absolute path of the original file, or the library path for a duplicate. */
  path: Schema.String,
  name: Schema.String,
  /** Library path of the document this one duplicated or nearly matched. */
  matched: Schema.String.pipe(optional),
}).annotate({ identifier: "Knowledge.Discard" })
export type Discard = typeof Discard.Type

/** Totals from the imports that built a library, summed across runs. */
export const ImportStats = Schema.Struct({
  scanned: NonNegativeInt,
  kept: NonNegativeInt,
  duplicates: NonNegativeInt,
  similar: NonNegativeInt,
  skipped: NonNegativeInt,
}).annotate({ identifier: "Knowledge.ImportStats" })
export type ImportStats = typeof ImportStats.Type

/** One file an import handed to the server. `text` is the converted Markdown body. */
export const Document = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
  kind: DocumentKind,
  size: NonNegativeInt,
  /** Folder the document was imported from; empty for a file imported on its own. */
  root: Schema.String,
  /** Absolute path of the original document, kept to show where it came from. */
  source: Schema.String,
  /** Whitespace-insensitive digest of the text, computed by the client that read it. */
  hash: Schema.String,
  /** 64-bit SimHash as 16 hex characters, used to catch near-duplicates. */
  signature: Schema.String,
  /** Length of the normalised text, so short fingerprints are not treated as similar. */
  length: NonNegativeInt,
  text: Schema.String,
}).annotate({ identifier: "Knowledge.Document" })
export type Document = typeof Document.Type

/** A library the server owns, with everything the workspace lists it by. */
export const Info = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String.pipe(optional),
  status: Status,
  documentCount: NonNegativeInt,
  chunkCount: NonNegativeInt,
  /** Slices that carry a vector. Below `chunkCount` means semantic search is degraded or absent. */
  embeddedChunkCount: NonNegativeInt,
  indexedAt: DateTimeUtcFromMillis.pipe(optional),
  favorite: Schema.Boolean,
  /** Last time the library was opened, for the recent list. */
  openedAt: DateTimeUtcFromMillis.pipe(optional),
  /** Folders the user created to file documents into, beyond the imported roots. */
  folders: Schema.Array(Schema.String),
  /** Folders and files this library took content from. */
  sources: Schema.Array(Schema.String),
  /** Totals from every import, so a card can report what was deduplicated. */
  stats: ImportStats,
  time: Schema.Struct({ created: DateTimeUtcFromMillis, updated: DateTimeUtcFromMillis }),
}).annotate({ identifier: "Knowledge.Info" })
export type Info = typeof Info.Type

/** One document a library holds. The text stays on the server; this is the list entry. */
export const DocumentInfo = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
  kind: DocumentKind,
  size: NonNegativeInt,
  root: Schema.String,
  source: Schema.String,
  hash: Schema.String,
  signature: Schema.String,
  length: NonNegativeInt,
  /** Slices the server cut this document into. Absent while a server older than the field is running. */
  chunkCount: NonNegativeInt.pipe(optional),
  /** Slices that carry a vector; below `chunkCount` while the index builds or when it degraded. */
  embeddedChunkCount: NonNegativeInt.pipe(optional),
  /** A user-written name, when it differs from `name`. */
  label: Schema.String.pipe(optional),
  /** The folder the user filed it into. */
  folder: Schema.String.pipe(optional),
  favorite: Schema.Boolean,
  openedAt: DateTimeUtcFromMillis.pipe(optional),
  updatedAt: DateTimeUtcFromMillis,
  /** Set while the document sits in the trash; restoring clears it. */
  deletedAt: DateTimeUtcFromMillis.pipe(optional),
  /** Why an import judged the document off-topic, or empty for a hand-made mark. */
  flag: Schema.String.pipe(optional),
}).annotate({ identifier: "Knowledge.DocumentInfo" })
export type DocumentInfo = typeof DocumentInfo.Type

export const CreateInput = Schema.Struct({
  name: Schema.String,
  description: Schema.String.pipe(optional),
}).annotate({ identifier: "Knowledge.CreateInput" })
export type CreateInput = typeof CreateInput.Type

/** `null` clears a field; omitting it leaves the stored value alone. */
export const UpdateInput = Schema.Struct({
  name: Schema.String.pipe(optional),
  description: Schema.NullOr(Schema.String).pipe(optional),
  favorite: Schema.Boolean.pipe(optional),
  /** Records that the workspace just opened the library. */
  opened: Schema.Boolean.pipe(optional),
}).annotate({ identifier: "Knowledge.UpdateInput" })
export type UpdateInput = typeof UpdateInput.Type

/** One change applied to every listed document. `null` clears the field. */
export const DocumentPatch = Schema.Struct({
  paths: Schema.Array(Schema.String),
  label: Schema.NullOr(Schema.String).pipe(optional),
  folder: Schema.NullOr(Schema.String).pipe(optional),
  favorite: Schema.Boolean.pipe(optional),
  /** Records that the workspace just read the document, for the recent list. */
  opened: Schema.Boolean.pipe(optional),
  /** Moves the documents to the trash, or restores them. */
  deleted: Schema.Boolean.pipe(optional),
  /** The reason an import flagged the document; `null` clears the mark. */
  flag: Schema.NullOr(Schema.String).pipe(optional),
}).annotate({ identifier: "Knowledge.DocumentPatch" })
export type DocumentPatch = typeof DocumentPatch.Type

export const FolderInput = Schema.Struct({
  path: Schema.String,
}).annotate({ identifier: "Knowledge.FolderInput" })
export type FolderInput = typeof FolderInput.Type

export const SyncInput = Schema.Struct({
  name: Schema.String,
  description: Schema.String.pipe(optional),
  documents: Schema.Array(Document),
  /** Folders and files this import read, merged into the library's sources. */
  sources: Schema.Array(Schema.String),
  /** What this import looked at, folded into the library's totals. */
  stats: ImportStats,
  /** Everything this import left out. */
  discards: Schema.Array(Discard),
}).annotate({ identifier: "Knowledge.SyncInput" })
export type SyncInput = typeof SyncInput.Type

export const SearchInput = Schema.Struct({
  query: Schema.String,
  limit: Schema.Number.pipe(optional),
}).annotate({ identifier: "Knowledge.SearchInput" })
export type SearchInput = typeof SearchInput.Type

export const SearchHit = Schema.Struct({
  libraryID: Schema.String,
  libraryName: Schema.String,
  path: Schema.String,
  name: Schema.String,
  ordinal: NonNegativeInt,
  text: Schema.String,
  score: Schema.Number,
}).annotate({ identifier: "Knowledge.SearchHit" })
export type SearchHit = typeof SearchHit.Type

export const Assigned = Schema.Struct({
  projectID: ProjectID,
  libraryID: Schema.String,
  time: DateTimeUtcFromMillis,
}).annotate({ identifier: "Knowledge.Assigned" })
export type Assigned = typeof Assigned.Type
