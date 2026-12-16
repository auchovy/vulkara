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

// GUI 挂在 设置 → 服务器 里：Solid 的 JSX 必须走 Babel 的 Solid 预设，产物是 CommonJS。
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
        // Bun 的自动 JSX 运行时会把 props 求值后再传进去，`when`/`each` 失去响应式；改用 Babel 的 Solid 预设，
        // props 变成 getter，`insert` 追踪其中的表达式，更新只落在少量 DOM 节点上。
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

// 服务端激活时读 skills/ptyctl/SKILL.md 与 METAINF，二者都随包走。
for (const item of ["skills", "METAINF"]) {
  await cp(join(root, item), join(dist, item), { recursive: true }).catch(() => undefined)
}

// 解包后的目录本身就是插件根，清单指向构建产物。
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
