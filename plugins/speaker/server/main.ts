import { Plugin } from "@vulkara/vkx"
import type { Manifest } from "@vulkara/schema/plugin-manifest"
import { join } from "node:path"

const manifest = (await Bun.file(join(import.meta.dir, "..", "METAINF")).json()) as Manifest

export default Plugin.define({
  id: manifest.id,
  display: {
    name: manifest.display.name,
    description: manifest.display.description,
    category: manifest.display.category,
    icon: manifest.display.icon,
  },
  activate() {
    // 语音输入的所有能力都在 GUI 主进程与渲染进程，服务端不注册工具。
  },
})
