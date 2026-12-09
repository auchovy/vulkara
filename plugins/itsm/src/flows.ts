/**
 * 固化流程：某次运行里用户填过的参数，连模板与标题一起存下来。
 * 一个人一份，和档案一样放在插件自己的 data 目录，不随模板分发。
 */
import { mkdir, readdir, rm } from "node:fs/promises"
import { join } from "node:path"
import { readJson, writeJson } from "./config.js"
import type { Flow } from "./rpc.js"

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

export type FlowRecord = Mutable<Omit<Flow, "answers" | "keywords">> & {
  answers: Mutable<Flow["answers"][number]>[]
  keywords: string[]
}

export async function save(data: string, flow: FlowRecord) {
  const dir = join(data, "flows")
  await mkdir(dir, { recursive: true })
  await writeJson(join(dir, `${flow.id}.json`), flow)
}

/** 删掉一个固化流程；文件不在也算删成功。 */
export async function remove(data: string, id: string) {
  await rm(join(data, "flows", `${id}.json`), { force: true })
}

export async function list(data: string): Promise<FlowRecord[]> {
  const dir = join(data, "flows")
  const files = await readdir(dir).catch(() => [] as string[])
  const records = await Promise.all(
    files
      .filter((name) => name.endsWith(".json"))
      .map((name) => readJson<FlowRecord | undefined>(join(dir, name), undefined)),
  )
  return records
    .filter((record): record is FlowRecord => record !== undefined)
    .map((record) => ({
      ...record,
      keywords: record.keywords ?? [],
      answers: record.answers ?? [],
      uses: record.uses ?? 0,
    }))
    .sort((a, b) => (b.lastRunAt ?? b.createdAt).localeCompare(a.lastRunAt ?? a.createdAt))
}
