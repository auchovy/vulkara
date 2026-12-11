/**
 * 角色目录：每个角色一个文件夹，`meta.json` 存身份与状态，`script.js` 是 AI 写的脚本。
 *
 * 目录是唯一事实来源：插件重启后按文件夹恢复，不维护额外的索引。
 * 角色上限 8 个，颜色跟角色走而不是跟槽位走，删掉一个角色不会让别人的车变色。
 */
import { mkdir, readdir, rm } from "node:fs/promises"
import { join } from "node:path"
import { Schema } from "effect"
import { TankArena } from "./rpc.js"

export const max = 8
export const SOURCE_FILE = "script.js"
const META_FILE = "meta.json"

/** 与游戏默认名单同一套色相，保证角色在场地和记分板上始终是同一个颜色。 */
export const PALETTE = [
  "#b5342c",
  "#2f4e9b",
  "#bf6a1e",
  "#3f7a3a",
  "#64459a",
  "#a83c6e",
  "#1f7378",
  "#6b5a2a",
] as const

const State = Schema.Literals(["running", "ready", "failed"])

const Meta = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  color: Schema.String,
  providerID: Schema.String,
  modelID: Schema.String,
  modelLabel: Schema.String,
  createdAt: Schema.Number,
  sessionID: Schema.String,
  state: State,
  failure: Schema.optionalKey(TankArena.Failure),
})
export type Meta = typeof Meta.Type

const decode = Schema.decodeUnknownOption(Meta)

export function root(data: string) {
  return join(data, "characters")
}

export function directory(data: string, id: string) {
  return join(root(data), id)
}

export function sourcePath(data: string, id: string) {
  return join(directory(data, id), SOURCE_FILE)
}

export async function list(data: string): Promise<Meta[]> {
  const base = root(data)
  await mkdir(base, { recursive: true })
  const entries = await readdir(base, { withFileTypes: true }).catch(() => [])
  const found = await Promise.all(
    entries.filter((entry) => entry.isDirectory()).map((entry) => read(data, entry.name)),
  )
  return found
    .filter((entry): entry is Meta => entry !== undefined)
    .sort((a, b) => a.createdAt - b.createdAt)
}

export async function read(data: string, id: string): Promise<Meta | undefined> {
  const file = Bun.file(join(directory(data, id), META_FILE))
  if (!(await file.exists())) return undefined
  const stored = await file.json().catch(() => undefined)
  if (stored === undefined) return undefined
  const decoded = decode(stored)
  return decoded._tag === "Some" ? decoded.value : undefined
}

export async function write(data: string, meta: Meta): Promise<void> {
  const target = directory(data, meta.id)
  await mkdir(target, { recursive: true })
  await Bun.write(join(target, META_FILE), JSON.stringify(meta, null, 2) + "\n")
}

export async function readSource(data: string, id: string): Promise<string | undefined> {
  const file = Bun.file(sourcePath(data, id))
  if (!(await file.exists())) return undefined
  return file.text()
}

export async function writeSource(data: string, id: string, source: string): Promise<void> {
  await Bun.write(sourcePath(data, id), source)
}

export async function remove(data: string, id: string): Promise<void> {
  await rm(directory(data, id), { recursive: true, force: true })
}

/** 拿一个还没人用的颜色；8 个名额用完之前一定有空位。 */
export function pickColor(entries: readonly Meta[]): string {
  const used = new Set(entries.map((entry) => entry.color))
  return PALETTE.find((color) => !used.has(color)) ?? PALETTE[entries.length % PALETTE.length]
}
