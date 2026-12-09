/**
 * 配置文件住在插件包里的 `config/`，安装第一次运行时复制到插件自己的 data 目录。
 * 档案只补缺不覆盖，用户改过的东西不会被下次升级冲掉；模板是随插件发布的，
 * 按 version 跟着升级——旧模板里没有 `ask`，缺参数时会一路填进 undefined。
 */
import { cp, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"

const root = new URL("../", import.meta.url).pathname

/** 包内出厂配置：流程模板、档案示例、请求示例。 */
export const builtin = join(root, "config")

export async function ensureConfig(data: string) {
  const target = join(data, "config")
  if (!(await exists(join(target, "templates")))) {
    await mkdir(target, { recursive: true })
    await cp(builtin, target, { recursive: true })
  }
  for (const kind of ["templates", "profiles", "requests"]) {
    await mkdir(join(target, kind), { recursive: true })
  }
  await upgradeTemplates(join(builtin, "templates"), join(target, "templates"))
  return target
}

/** 本地模板比包里旧就整份换掉；同名文件不是出厂模板（版本一样或更高）时不动。 */
async function upgradeTemplates(from: string, to: string) {
  for (const name of await readdir(from)) {
    if (!/\.ya?ml$/u.test(name)) continue
    const bundled = await readYaml(join(from, name))
    const local = await readYaml(join(to, name)).catch(() => undefined)
    if (local !== undefined && Number(local.version ?? 0) >= Number(bundled.version ?? 0)) continue
    await cp(join(from, name), join(to, name))
  }
}

async function exists(target: string) {
  return stat(target).then(
    () => true,
    () => false,
  )
}

export async function readYaml(path: string): Promise<Record<string, any>> {
  const text = await Bun.file(path).text()
  const parsed = Bun.YAML.parse(text)
  if (parsed === null || typeof parsed !== "object") throw new Error(`${path} 不是一个映射`)
  return parsed as Record<string, any>
}

export async function writeYaml(path: string, value: Record<string, any>, header?: readonly string[]) {
  const comments = (header ?? []).map((line) => `# ${line}\n`).join("")
  await writeFile(path, comments + Bun.YAML.stringify(value, null, 2))
}

/** 某种配置（templates / profiles / requests）下所有条目的 id 与内容。 */
export async function entries(dir: string) {
  const files = await readdir(dir).catch(() => [] as string[])
  return Promise.all(
    files
      .filter((name) => name.endsWith(".yaml") || name.endsWith(".yml"))
      .sort()
      .map(async (name) => ({
        id: name.replace(/\.ya?ml$/u, ""),
        path: join(dir, name),
        value: await readYaml(join(dir, name)).catch(() => ({})),
      })),
  )
}

export async function readJson<T>(path: string, fallback: T): Promise<T> {
  const text = await readFile(path, "utf8").catch(() => undefined)
  if (text === undefined) return fallback
  try {
    return JSON.parse(text) as T
  } catch {
    return fallback
  }
}

export async function writeJson(path: string, value: unknown) {
  await writeFile(path, JSON.stringify(value, null, 2) + "\n")
}
