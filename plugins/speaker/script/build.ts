import { transformSync } from "@babel/core"
import tsPreset from "@babel/preset-typescript"
import solidPreset from "babel-preset-solid"
import { cp, mkdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

const root = join(import.meta.dir, "..")
const dist = join(root, "dist")
const manifest = await Bun.file(join(root, "METAINF")).json()

await rm(dist, { recursive: true, force: true })
await mkdir(join(dist, "server"), { recursive: true })

const build = await Bun.build({
  entrypoints: [join(root, "server", "main.ts")],
  target: "bun",
  format: "esm",
  outdir: join(dist, "server"),
  naming: "main.js",
  external: [...manifest.externals, "node:*"],
})
if (!build.success) {
  for (const log of build.logs) console.error(log)
  process.exit(1)
}

// GUI 在桌面客户端的主进程与所有窗口里跑：Solid 的 JSX 走 Babel 的 Solid preset，产物是 CJS。
await mkdir(join(dist, "gui"), { recursive: true })
const gui = await Bun.build({
  entrypoints: [join(root, "gui", "main.tsx")],
  target: "node",
  format: "cjs",
  outdir: join(dist, "gui"),
  naming: "main.js",
  external: [
    "effect",
    "@vulkara/vkx/gui",
    "@vulkara/vkx/gui/main",
    "@vulkara/vkx",
    "@vulkara/client",
    "solid-js",
    "solid-js/web",
    "solid-js/store",
    "node:*",
  ],
  plugins: [
    {
      name: "solid-jsx",
      setup(build) {
        build.onLoad({ filter: /\.tsx$/ }, async (args) => {
          const result = transformSync(await Bun.file(args.path).text(), {
            filename: args.path,
            presets: [[solidPreset, {}], [tsPreset, {}]],
            babelrc: false,
            configFile: false,
            sourceMaps: "inline",
          })
          if (!result?.code) throw new Error(`failed to compile ${args.path}`)
          return { contents: result.code, loader: "js" }
        })
      },
    },
  ],
})
if (!gui.success) {
  for (const log of gui.logs) console.error(log)
  process.exit(1)
}

// Python 转写桥接随包分发；模型权重不进构建，打包前手动复制到 dist/models/spk-sensevoice-small-v<version>/。
// `__pycache__` 是本地运行残留，不能打进包。
for (const item of ["bridge", "METAINF"]) {
  await cp(join(root, item), join(dist, item), {
    recursive: true,
    filter: (source) => !source.split(/[\\/]/).includes("__pycache__"),
  })
}



await writeFile(
  join(dist, "package.json"),
  JSON.stringify(
    {
      name: manifest.id,
      version: manifest.version,
      type: "module",
      license: "MIT",
      main: "./server/main.js",
      exports: { ".": "./server/main.js" },
    },
    null,
    2,
  ) + "\n",
)

console.log(`built ${manifest.id} ${manifest.version} into ${dist}`)
