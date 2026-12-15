#!/usr/bin/env bun
import { pack } from "@vulkara/vkx/pack"

// 仓库里的所有插件共用这个入口，确定性打包逻辑在 `@vulkara/vkx/pack`，不再各自维护一份。
const result = await pack()

console.log(
  `packed ${result.archive} (${result.entries} entries, ${(result.tarBytes / 1024 / 1024).toFixed(1)} MiB of tar)`,
)
