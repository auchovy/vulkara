import { expect, test } from "bun:test"
import { existsSync, statSync } from "node:fs"
import { cp, mkdtemp, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import type { Configuration } from "electron-builder"
import { getConfig } from "./electron-builder.config"
import { EMBEDDING_TARGETS, embeddingTarget, serverFileName } from "./src/main/service/embedding"
import { MODEL_FILE, rootFileNames } from "./script/embedding-assets"
import { CLI_BINARIES, getCurrentCli, nodePtyPackage } from "./script/utils"

// Use electron-builder's matcher so the tests also cover its glob and directory traversal semantics.
const { FileMatcher } = createRequire(import.meta.resolve("electron-builder"))("app-builder-lib/out/fileMatcher")

const channels = [
  { channel: "dev", appId: "changhong.vulkara.desktop.dev", feed: "dev" },
  { channel: "beta", appId: "changhong.vulkara.desktop.beta", feed: "beta" },
  { channel: "prod", appId: "changhong.vulkara.desktop", feed: "latest" },
] as const

function load(channel: string, target?: string): Configuration {
  const previous = process.env.VULKARA_CHANNEL
  const previousTarget = process.env.VULKARA_TARGET
  process.env.VULKARA_CHANNEL = channel

  if (target !== undefined) process.env.VULKARA_TARGET = target
  else delete process.env.VULKARA_TARGET

  try {
    return getConfig()
  } finally {
    delete process.env.VULKARA_CHANNEL
    delete process.env.VULKARA_TARGET

    if (previous !== undefined) process.env.VULKARA_CHANNEL = previous

    if (previousTarget !== undefined) process.env.VULKARA_TARGET = previousTarget
  }
}

function trimFilter(dir: string, config: Configuration) {
  const patterns = Array.isArray(config.files) ? config.files.flatMap((value) => (value ? [String(value)] : [])) : []

  return new FileMatcher(dir, "", (value: string) => value, [
    "**/*",
    ...patterns.filter((value) => value.startsWith("!")),
  ]).createFilter()
}

test.each(channels)("channel identity for $channel", async ({ channel, appId, feed }) => {
  const config = load(channel)
  expect(config.appId).toBe(appId)
  // Every published channel updates from its own feed on the update service.
  expect(config.publish).toEqual({
    provider: "generic",
    url: `https://vulk.auchovy.com/update/api/${feed}/desktop/vulkara/`,
    channel: "latest",
  })
  expect(config.extraMetadata?.desktopName).toBe(`${appId}.desktop`)
  // The executable must never end in `.desktop`: libappimage resolves the
  // AppImage's desktop entry by globbing `*.desktop`, and an ELF matching
  // that glob breaks integration (auchovy/vulkara#51867).
  expect(config.linux?.executableName).toBe(appId.replace(/\.desktop$/, ""))
  expect(config.linux?.executableName).not.toMatch(/\.desktop$/)
  // The installed `.desktop` filename still derives from `desktopName` so
  // window association (StartupWMClass/desktop file basename) is unchanged.
  expect(config.linux?.syncDesktopName).toBe(true)
  expect(config.linux?.desktop?.entry?.StartupWMClass).toBe(appId)

  for (const fpm of [config.deb?.fpm, config.rpm?.fpm]) {
    expect(fpm).toContainEqual(expect.stringContaining(`/usr/share/metainfo/${appId}.metainfo.xml`))
    expect(
      fpm?.some((entry) => entry.endsWith("vulkara-desktop.desktop=/usr/share/applications/vulkara-desktop.desktop")),
    ).toBe(channel === "prod")
  }

  // Shared Electron binaries must not ship /usr/lib/.build-id links that collide with other Electron RPMs.
  // fpm rejects flags after the first src=dest mapping, so the flag must come first.
  expect(config.rpm?.fpm?.[0]).toBe("--rpm-rpmbuild-define=_build_id_links none")
  expect(config.deb?.fpm).not.toContain("--rpm-rpmbuild-define=_build_id_links none")

  // Debian 和 RPM 安装器持久化插件环境变量，并把 vkx 链接到 /usr/bin。
  for (const scripts of [config.deb, config.rpm]) {
    expect(scripts?.afterInstall).toBe("resources/linux/after-install.sh")
    expect(scripts?.afterRemove).toBe("resources/linux/after-remove.sh")
  }

  const afterInstall = await Bun.file(path.join(import.meta.dirname, "resources/linux/after-install.sh")).text()
  expect(afterInstall).toContain("VULKARA_DIR_ROOT")
  expect(afterInstall).toContain("sdk.json")
  // 升级后 SDK 消失时必须删除旧的 profile.d 变量，不能留下失效路径。
  expect(afterInstall).toContain('rm -f "$PROFILE"')

  expect(await Bun.file(path.join(import.meta.dirname, "resources/linux/after-remove.sh")).text()).toContain(
    "/usr/bin/vkx",
  )
})

test("Windows installs the CLI hard link instead of a shell script", async () => {
  const config = load("prod", "windows-x64")
  expect(config.extraFiles).toEqual([])
  expect(config.files).toContain("!resources/vkx{,/**/*}")

  // 打包产物里不能带 vkx.exe，否则 7za 解包时会把它变成第二份 230 MB 实体；
  // 安装器在安装根目录创建指向内置 CLI 的硬链接，并用 REG_EXPAND_SZ 保留 PATH 中的变量。
  const include = await Bun.file(path.join(import.meta.dirname, "resources/windows/installer.nsh")).text()
  expect(include).toContain("CreateHardLinkW")
  expect(include).toContain('!insertmacro vulkaraLinkCli')
  expect(include).toContain("WriteRegExpandStr")
  expect(include).not.toMatch(/WriteRegStr[^\n]*Path/)
})

test("legacy Linux launcher stays hidden", async () => {
  const desktop = await Bun.file(path.join(import.meta.dirname, "resources/linux/vulkara-desktop.desktop")).text()
  expect(desktop).toContain("Exec=/opt/Vulkara/changhong.vulkara %U")
  expect(desktop).toContain("Icon=changhong.vulkara")
  expect(desktop).toContain("StartupWMClass=changhong.vulkara.desktop")
  expect(desktop).toContain("NoDisplay=true")
})

test.each(channels)("macOS bundle for $channel", ({ channel }) => {
  const config = load(channel)
  expect(config.mac?.icon).toBe(channel === "prod" ? "resources/icons/icon.icon" : "resources/icons/icon.icns")
  expect(config.dmg?.icon).toBe(channel === "prod" ? "resources/icons/icon.icns" : undefined)
  // The prod override must keep the rest of the shared macOS settings.
  expect(config.mac?.target).toEqual(["dmg", "zip"])

  for (const key of [
    "NSMicrophoneUsageDescription",
    "NSDocumentsFolderUsageDescription",
    "NSDesktopFolderUsageDescription",
    "NSDownloadsFolderUsageDescription",
    "NSNetworkVolumesUsageDescription",
    "NSRemovableVolumesUsageDescription",
  ])
    expect(config.mac?.extendInfo?.[key], key).toMatch(/\S/)
})

test("the production Icon Composer package references its bundled artwork", async () => {
  const icon = await Bun.file(path.join(import.meta.dirname, "icons/prod/icon.icon/icon.json")).json()
  expect(icon["supported-platforms"]).toEqual({ squares: ["macOS"] })
  const image = icon.groups[0].layers[0]["image-name"]
  expect(await Bun.file(path.join(import.meta.dirname, "icons/prod/icon.icon/Assets", image)).exists()).toBe(true)
})

test("shared packaging defaults", async () => {
  const config = load("dev")
  // Packaging runs in secretless build jobs; the release workflow signs and notarizes afterwards.
  expect(config.mac?.sign).toBeUndefined()
  expect(config.mac?.notarize).toBeUndefined()
  expect(config.win?.signtoolOptions).toBeUndefined()
  expect(config.dmg?.sign).not.toBe(true)
  expect(config.mac?.extendInfo?.NSAutoFillRequiresTextContentTypeForOneTimeCodeOnMac).toBe(true)
  const include = path.join(import.meta.dirname, "resources/windows/installer.nsh")
  expect(config.nsis?.include).toBe(include)
  expect(await Bun.file(include).exists()).toBe(true)
  expect(config.electronLanguages).toEqual(["en", "zh_CN"])
  expect(config.files).toContain("!resources/vulkara-cli*")
  expect(config.files).toContain("!resources/vkx{,/**/*}")
  expect(config.files).toContain("!resources/embedding{,/**/*}")
  expect(config.extraFiles).toEqual(
    getCurrentCli().os === "win32" ? [] : [{ from: "resources/vkx", to: ".", filter: ["vkx"] }],
  )
  // Staging directories are optional at config time (channel and platform gate them), so the
  // expected table mirrors the conditions in the config itself.

  const optional = (dir: string) =>
    existsSync(path.join(import.meta.dirname, "resources", dir)) ? [{ from: `resources/${dir}`, to: dir }] : []

  const embedding = embeddingTarget(getCurrentCli().os, getCurrentCli().cpu)

  expect(config.extraResources).toEqual([
    { from: "resources/", to: "", filter: ["vulkara-cli", "vulkara-cli.exe", "vulkara-cli.version"] },
    ...optional("builtin"),
    ...optional("sdk"),
    // Each installer carries the shared model plus only its own embedding target directory.
    ...(embedding && existsSync(path.join(import.meta.dirname, "resources", "embedding"))
      ? [{ from: "resources/embedding", to: "embedding", filter: [...rootFileNames(), `${embedding}/**/*`] }]
      : []),
  ])
})

test("the embedding filter ships only the target's own runtime directory", () => {
  const root = path.join(import.meta.dirname, "resources", "embedding")
  const fileStats = statSync(import.meta.filename)

  for (const target of EMBEDDING_TARGETS) {
    const included = new FileMatcher(
      root,
      "",
      (value: string) => value,
      [...rootFileNames(), `${target}/**/*`],
    ).createFilter()

    expect(included(path.join(root, target, serverFileName(target.split("-")[0])), fileStats), target).toBe(true)
    expect(included(path.join(root, MODEL_FILE), fileStats), `${target} keeps the shared model`).toBe(true)
    expect(included(path.join(root, "embedding.version"), fileStats), `${target} keeps the version marker`).toBe(true)

    for (const other of EMBEDDING_TARGETS.filter((item) => item !== target))
      expect(included(path.join(root, other, "ggml-dead-weight.bin"), fileStats), `${target} excludes ${other}`).toBe(false)
  }
})

test("trims external dependencies without excluding runtime files", () => {
  const fileStats = statSync(import.meta.filename)
  const dirStats = statSync(import.meta.dirname)
  const filter = trimFilter(import.meta.dirname, load("dev"))

  for (const prefix of ["node_modules/", "node_modules/parent/node_modules/"]) {
    const included = (file: string, stats = fileStats) => filter(path.join(import.meta.dirname, prefix, file), stats)

    // One file for each excluded pattern, including each brace alternative.
    for (const file of [
      "@zip.js/zip.js/dist/zip.js",
      ...["index.cjs", "index.min.js", "index-fflate.js", "deno.json", "eslint.config.mjs"].map(
        (name) => `@zip.js/zip.js/${name}`,
      ),
      ...["d.ts", "d.cts", "d.mts", "d.ts.map", "d.cts.map", "d.mts.map", "js.map", "cjs.map", "mjs.map"].map(
        (extension) => `unrelated/dist/index.${extension}`,
      ),
      "ajv/lib/core.ts",
      "ajv-formats/src/formats.ts",
      "js-yaml/dist/js-yaml.js",
      "js-yaml/dist/js-yaml.min.js",
      "js-yaml/dist/js-yaml.mjs.map",
      "js-yaml/bin/js-yaml.js",
    ]) {
      expect(included(file)).toBe(false)
    }

    for (const file of [
      "@zip.js/zip.js/index.js",
      "@zip.js/zip.js/lib/z-worker-inline.js",
      "electron-updater/out/main.js",
      "electron-updater/out/MacUpdater.js",
      "electron-updater/out/NsisUpdater.js",
      "electron-updater/out/providers/GitHubProvider.js",
      "builder-util-runtime/out/httpExecutor.js",
      "ajv/dist/ajv.js",
      "ajv/dist/refs/json-schema-draft-07.json",
      "ajv-formats/dist/formats.js",
      "js-yaml/index.js",
      "js-yaml/dist/js-yaml.mjs",
      "unrelated/dist/index.js",
      "unrelated/dist/index.cjs",
      "unrelated/dist/data.json",
      "unrelated/src/index.ts",
      ...["@zip.js/zip.js", "electron-updater", "builder-util-runtime", "ajv", "ajv-formats", "js-yaml"].flatMap(
        (name) => [`${name}/package.json`, `${name}/LICENSE`],
      ),
    ]) {
      expect(included(file)).toBe(true)
    }

    expect(included("@zip.js/zip.js/dist", dirStats)).toBe(false)
    expect(included("@zip.js/zip.js/lib", dirStats)).toBe(true)
  }

  // Renderer source maps stay in out/ for error reporting uploads; they must not reach the asar.
  const outFilter = trimFilter(import.meta.dirname, load("prod"))
  expect(outFilter(path.join(import.meta.dirname, "out/renderer/assets/main.js.map"), fileStats)).toBe(false)
  expect(outFilter(path.join(import.meta.dirname, "out/renderer/assets/main.js"), fileStats)).toBe(true)

  for (const item of CLI_BINARIES) {
    const targetFilter = trimFilter(import.meta.dirname, load("prod", item.target))
    const active = nodePtyPackage(item.target)

    for (const candidate of CLI_BINARIES) {
      const pkg = nodePtyPackage(candidate.target)
      const included = targetFilter(path.join(import.meta.dirname, "node_modules", pkg, "lib/index.js"), fileStats)
      expect(included).toBe(pkg === active)
    }
  }
})

test("the trimmed Zip.js package can still export compressed logs", async () => {
  const config = load("dev")
  const dir = await mkdtemp(path.join(os.tmpdir(), "vulkara-zip-package-"))
  const source = path.dirname(fileURLToPath(import.meta.resolve("@zip.js/zip.js/package.json")))
  const filter = trimFilter(dir, config)

  try {
    await cp(source, dir, {
      recursive: true,
      filter: (file) =>
        filter(path.join(dir, "node_modules/@zip.js/zip.js", path.relative(source, file)), statSync(file)),
    })
    const zip = await import(pathToFileURL(path.join(dir, "index.js")).href)
    const writer = new zip.ZipWriter(new zip.BlobWriter("application/zip"))
    await writer.add("desktop.log", new zip.BlobReader(new Blob(["diagnostic log\n".repeat(100)])))
    const reader = new zip.ZipReader(new zip.BlobReader(await writer.close()))
    const entries = await reader.getEntries()
    expect(entries.map((entry: { filename: string }) => entry.filename)).toEqual(["desktop.log"])
    expect(entries[0].compressionMethod).toBe(8)
    expect(await entries[0].getData(new zip.TextWriter())).toBe("diagnostic log\n".repeat(100))
    await reader.close()
    await zip.terminateWorkers()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
