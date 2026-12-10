/**
 * 角色清单的持久化：整份数组存在插件自己的 storage 里，读坏了就当空名单。
 *
 * 引擎的 8 个槽位对应 8 种颜色，颜色跟角色走而不是跟槽位走，删掉一个角色不会让别人的车变色。
 */
import { Schema } from "effect"
import type { StorageDomain } from "@vulkara/vix/promise/storage"
import { TankArena } from "./rpc.js"

const KEY = "characters"
const LIMIT = 8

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

const decode = Schema.decodeUnknownOption(Schema.Array(TankArena.Character))

export const max = LIMIT

export async function load(storage: StorageDomain): Promise<TankArena.Character[]> {
  const stored = await storage.get(KEY)
  if (stored === undefined) return []
  const decoded = decode(stored)
  return decoded._tag === "Some" ? decoded.value.slice(0, LIMIT) : []
}

export async function save(storage: StorageDomain, characters: readonly TankArena.Character[]): Promise<void> {
  await storage.set(KEY, characters as TankArena.Character[])
}

/** 拿一个还没人用的颜色；8 个名额用完之前一定有空位。 */
export function pickColor(characters: readonly TankArena.Character[]): string {
  const used = new Set(characters.map((character) => character.color))
  return PALETTE.find((color) => !used.has(color)) ?? PALETTE[characters.length % PALETTE.length]
}
