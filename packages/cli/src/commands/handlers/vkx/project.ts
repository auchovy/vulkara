import { existsSync } from "node:fs"
import path from "node:path"
import { Schema } from "effect"
import { pack, type PackResult } from "@vulkara/vkx/pack"

const ProjectManifest = Schema.Struct({ id: Schema.NonEmptyString, version: Schema.NonEmptyString })

export function resolveProject(directory: string | undefined) {
  return path.resolve(process.cwd(), directory ?? ".")
}

export async function readProjectManifest(directory: string) {
  const file = path.join(directory, "METAINF")
  if (!existsSync(file)) {
    throw new Error(`No METAINF in ${directory}. Run this command in a plugin project or pass its directory.`)
  }
  return Schema.decodeUnknownSync(Schema.fromJsonString(ProjectManifest))(await Bun.file(file).text())
}

// 打包只读取已构建的 dist/：构建交给插件工程自己的 build 脚本，CLI 不去猜任意工程的构建命令。
export async function packProject(directory: string, out?: string): Promise<PackResult> {
  if (!existsSync(path.join(directory, "dist"))) {
    throw new Error(`dist/ was not found in ${directory}. Run \`bun run build\` first.`)
  }
  return pack({ root: directory, ...(out === undefined ? {} : { out }) })
}
