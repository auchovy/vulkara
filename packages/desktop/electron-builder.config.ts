import { existsSync } from "node:fs"
import { chmod, copyFile, readdir, rm, stat, symlink } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { Arch, type Configuration } from "electron-builder"
import { NativeArch } from "../../script/native-arch"
import { DESKTOP_NATIVE_ENGLISH } from "@vulkara/app/i18n/desktop-native"
import { LICENSE_FILE, MODEL_FILE, compatLinks, rootFileNames } from "./script/embedding-assets"
import { type EmbeddingTarget, embeddingTarget, serverFileName } from "./src/main/service/embedding"
import { CLI_BINARIES, getCurrentCli, nodePtyPackage } from "./script/utils"

const packageDir = path.dirname(fileURLToPath(import.meta.url))

// The Electron 42 packaging update briefly installed Linux launchers/icons under
// "vulkara-desktop". Keep that hidden desktop entry around so existing GNOME/KDE
// pins still resolve after the canonical app id changes back to changhong.vulkara.desktop.
const legacyDesktopEntry = path.join(packageDir, "resources", "linux", "vulkara-desktop.desktop")

const legacyDesktopEntryFpm = `${legacyDesktopEntry}=/usr/share/applications/vulkara-desktop.desktop`

// rpmbuild adds /usr/lib/.build-id links for every ELF file. The bundled Electron
// binaries are byte-identical across apps on the same Electron version, so those
// links collide with other Electron RPMs (Slack, Unity Hub, ...) and rpm/zypper
// refuse to install or update. They only serve debuginfo lookup, so skip them.
// fpm only accepts flags before the first src=dest mapping, so keep this first.
const rpmNoBuildIdLinksFpm = "--rpm-rpmbuild-define=_build_id_links none"

const metainfoFpm = (appId: string) =>
  `${path.join(packageDir, "resources", `${appId}.metainfo.xml`)}=/usr/share/metainfo/${appId}.metainfo.xml`

// Debian 和 RPM 的安装后脚本通过 /etc/profile.d（仅登录 shell 加载）持久化 VULKARA_DIR_ROOT / VULKARA_SDK_ROOT，
// 并把 `vkx` 链接到 /usr/bin；AppImage 不执行安装脚本，macOS 不写 shell profile。
// app-builder-lib 的 FpmTarget 按 packages/desktop 解析这些相对路径。
const linuxVkxScripts = {
  afterInstall: "resources/linux/after-install.sh",
  afterRemove: "resources/linux/after-remove.sh",
}

// Dev and beta package every commit, so they trade about 5% (deb) and 17% (rpm) larger files for xz -1, which
// compresses the payload about 3x faster than the deb default (-3) and 5x faster than the rpm default (-9).
const previewCompressionFpm = (target: "deb" | "rpm") => [`--${target}-compression-level`, "1"]

function resolveChannel() {
  const raw = process.env.VULKARA_CHANNEL

  if (raw === "dev" || raw === "beta" || raw === "prod") return raw

  if (raw === "latest") return "prod"

  return "dev"
}

const APP_IDS = {
  dev: "changhong.vulkara.desktop.dev",
  beta: "changhong.vulkara.desktop.beta",
  prod: "changhong.vulkara.desktop",
} as const

// libappimage (used by AppImageLauncher) resolves the .desktop entry inside an
// AppImage by globbing `*.desktop` at the squashfs root. If the main
// executable itself ends in `.desktop` (prod appId `changhong.vulkara.desktop`), the
// ELF binary matches the glob and is parsed as a desktop entry, so
// integration fails with `Malformed desktop entry: Unexpected char '\x7f' at 0`
// (0x7F is the first byte of the ELF magic).
// https://github.com/auchovy/vulkara/issues/51867
// Strip a trailing `.desktop` so the executable can never collide with the
// desktop-entry glob. Beta/dev appIds end in `.beta`/`.dev` and are unaffected.
function linuxExecutableName(appId: string): string {
  return appId.replace(/\.desktop$/, "")
}

// Dev installs in one click so a local build is installable without a wizard. Beta and prod show the
// wizard instead: the user picks the install directory, because those installs are long-lived.
function nsisOptions(oneClick: boolean): Configuration["nsis"] {
  const base: Configuration["nsis"] = {
    include: path.join(packageDir, "resources", "windows", "installer.nsh"),
    oneClick,
    perMachine: false,
    installerIcon: `resources/icons/icon.ico`,
    installerHeaderIcon: `resources/icons/icon.ico`,
  }

  if (oneClick) return base

  return { ...base, allowToChangeInstallationDirectory: true }
}

const getBase = (appId: string): Configuration => {
  const target = getCurrentCli()
  const bundle = embeddingTarget(target.os, target.cpu)
  const desktopName = `${appId}.desktop`

  return {
    artifactName: "vulkara-desktop-${version}-${os}-${arch}.${ext}",
    directories: {
      output: "dist",
      buildResources: "resources",
    },
    // Linux launchers are .desktop files, so this is the desktop file name,
    // not just the app id. For prod, app id "changhong.vulkara.desktop" becomes
    // "changhong.vulkara.desktop.desktop".
    // https://developer.gnome.org/documentation/guidelines/maintainer/integrating.html
    // https://www.electron.build/docs/linux/
    // Release builds take their version from VULKARA_VERSION instead of rewriting package.json.
    extraMetadata: process.env.VULKARA_VERSION
      ? { desktopName, version: process.env.VULKARA_VERSION }
      : { desktopName },
    files: [
      "out/**/*",
      "resources/**/*",
      "!resources/distribution{,/**/*}",
      "!resources/vulkara-cli*",
      "!resources/vkx{,/**/*}",
      // The embedding runtime is ~70 MB of native binaries and model data; like the CLI it stays
      // out of the asar and rides extraResources as plain files.
      "!resources/embedding{,/**/*}",
      // Keep only the target platform's node-pty prebuild when cross-packaging with --cpu=*.
      ...CLI_BINARIES.filter((item) => item.os !== target.os || item.cpu !== target.cpu).map(
        (item) => `!**/node_modules/@lydell/node-pty-${item.os}-${item.cpu}{,/**/*}`,
      ),
      // Log export imports Zip.js as ESM. Keep index.js and lib, including its inline worker.
      "!**/node_modules/@zip.js/zip.js/dist{,/**/*}",
      "!**/node_modules/@zip.js/zip.js/{index.cjs,index.min.js,index-fflate.js,deno.json,eslint.config.mjs}",
      // Renderer source maps are only for error reporting outside the installer (Sentry uploads them
      // from out/); shipping them adds ~59 MB to the asar for files no one reads at runtime.
      "!out/**/*.map",
      // Nothing executes type declarations or source maps, and every entry costs startup time: the
      // main process parses the whole asar header before it runs any JavaScript.
      "!**/node_modules/**/*.d.{ts,cts,mts}",
      "!**/node_modules/**/*.d.{ts,cts,mts}.map",
      "!**/node_modules/**/*.{js,cjs,mjs}.map",
      // These packages execute compiled JavaScript, not their sources.
      "!**/node_modules/ajv/lib{,/**/*}",
      "!**/node_modules/ajv-formats/src{,/**/*}",
      // Keep js-yaml's CommonJS sources and dist/js-yaml.mjs ESM entry, not browser bundles or its CLI.
      "!**/node_modules/js-yaml/dist/{js-yaml.js,js-yaml.min.js,*.map}",
      "!**/node_modules/js-yaml/bin{,/**/*}",
      // ExcelJS ships a 21 MB browser bundle next to the 1 MB of sources the main process loads.
      "!**/node_modules/exceljs/dist{,/**/*}",
      // Mammoth and turndown carry browser builds that only a renderer would load.
      "!**/node_modules/mammoth/mammoth.browser{,.min}.js",
      "!**/node_modules/turndown/dist{,/**/*}",
    ],
    extraResources: [
      {
        from: "resources/",
        to: "",
        filter: ["vulkara-cli", "vulkara-cli.exe", "vulkara-cli.version"],
      },
      // Copied into the user's ~/.distribution on launch; kept out of app.asar so the copy starts
      // without parsing the whole archive header. Only the prod channel prepares this directory.
      ...(existsSync(path.join(packageDir, "resources", "distribution"))
        ? [{ from: "resources/distribution", to: "distribution" }]
        : []),
      // File assets of built-in plugins: the sidecar reads them through VULKARA_BUILTIN_ASSETS.
      ...(existsSync(path.join(packageDir, "resources", "builtin"))
        ? [{ from: "resources/builtin", to: "builtin" }]
        : []),
      // The plugin SDK: unpacked tarballs the sidecar exports as VULKARA_SDK_ROOT for plugin authors.
      ...(existsSync(path.join(packageDir, "resources", "sdk"))
        ? [{ from: "resources/sdk", to: "sdk" }]
        : []),
      // Committed to the repo (script/embedding-assets.ts only regenerates it when the model or
      // llama build changes). Each installer carries the shared model plus only its own target
      // directory, so the other platforms' binaries never ride along; targets outside the runtime
      // matrix (win32-arm64, linux-arm64) keep the designed trigger + lexical fallback. From the
      // install directory the sidecar spawns llama-server in place; the update flow stops
      // $INSTDIR processes first, which covers the bundled runtime's file handles.
      ...(bundle && existsSync(path.join(packageDir, "resources", "embedding"))
        ? [{ from: "resources/embedding", to: "embedding", filter: [...rootFileNames(), `${bundle}/**/*`] }]
        : []),
    ],
    // Unix 的 `vkx` 启动脚本放在安装根目录（macOS 是 Contents，Linux 是应用目录），与 resources/ 同级；
    // Windows 不往包里放 vkx.exe，安装时由 NSIS 创建内置 CLI 的硬链接。
    extraFiles: target.os === "win32" ? [] : [{ from: "resources/vkx", to: ".", filter: ["vkx"] }],
    afterPack: async (context) => {
      const arch = Arch[context.arch]

      // The --arm64 flag picks Electron while VULKARA_TARGET picks the CLI and node-pty, so they can disagree.
      if (arch !== "x64" && arch !== "arm64") throw new Error(`Unsupported desktop architecture: ${arch}`)

      if (arch !== target.cpu) throw new Error(`Packaging ${arch} Electron with the ${target.target} CLI`)
      const resources = context.packager.getResourcesDir(context.appOutDir)
      const cli = path.join(resources, context.electronPlatformName === "win32" ? "vulkara-cli.exe" : "vulkara-cli")

      const file = await stat(cli)

      if (!file.isFile() || file.size === 0) throw new Error(`Bundled CLI must be a non-empty file: ${cli}`)
      await NativeArch.verify(cli, arch)
      const version = path.join(path.dirname(cli), "vulkara-cli.version")

      if ((await stat(version)).size === 0) throw new Error(`Bundled CLI version must be a non-empty file: ${version}`)

      // vkx 按自身所在安装根目录查找 CLI 和 SDK：Unix 用启动脚本，Windows 在安装时由 NSIS 创建 vkx.exe 硬链接。
      const platformRoot =
        context.electronPlatformName === "darwin" ? path.join(context.appOutDir, "Contents") : context.appOutDir

      if (context.electronPlatformName === "win32") {
        // 不在 appOutDir 里放 vkx.exe：7za 打包时不会带 -snh，会把硬链接实体化成第二份 230 MB 文件。
        await rm(path.join(platformRoot, "vkx.exe"), { force: true })
      } else {
        const shim = path.join(platformRoot, "vkx")
        const shimFile = await stat(shim).catch(() => undefined)

        if (!shimFile?.isFile() || shimFile.size === 0)
          throw new Error(`Bundled vkx shim must be a non-empty file: ${shim}`)

        await chmod(shim, 0o755)
      }

      const sdkManifest = path.join(resources, "sdk", "sdk.json")

      if (!existsSync(sdkManifest) || (await stat(sdkManifest)).size === 0)
        throw new Error(`Bundled plugin SDK must carry sdk.json: ${sdkManifest}`)

      // With an Icon Composer mac.icon, electron-builder bundles the ICNS that actool generates as the pre-macOS 26
      // fallback. That one tops out at 256px and draws a light ring around the squircle, so ship ours instead.
      if (context.electronPlatformName === "darwin")
        await copyFile(path.join(packageDir, "resources/icons/icon.icns"), path.join(resources, "icon.icns"))

      // Every installer inside the runtime matrix must carry the memory vector runtime; a silent
      // miss would ship an app whose vector channel can never start and whose corpus has no way to
      // notice. Targets outside the matrix ship no bundle and keep the trigger + lexical fallback.
      const embedding = embeddingTarget(context.electronPlatformName, arch)

      if (embedding) await packEmbedding(context.electronPlatformName, resources, embedding, arch)

      if (context.electronPlatformName !== "win32") return

      const prebuilds = path.join(
        resources,
        "app.asar.unpacked/node_modules",
        nodePtyPackage(target.target),
        "prebuilds",
        `${target.os}-${target.cpu}`,
      )

      const addon = path.join(prebuilds, "conpty.node")

      if ((await stat(addon)).size === 0) throw new Error(`Bundled node-pty must be a non-empty file: ${addon}`)
      const entries = await readdir(prebuilds, { recursive: true, withFileTypes: true })

      await Promise.all(
        entries
          .filter((entry) => entry.isFile())
          .map(async (entry) => {
            const file = path.join(entry.parentPath, entry.name)

            if (await NativeArch.isNative(file)) await NativeArch.verify(file, arch)
          }),
      )
    },
    mac: {
      category: "public.app-category.developer-tools",
      icon: `resources/icons/icon.icns`,
      extendInfo: {
        NSMicrophoneUsageDescription: DESKTOP_NATIVE_ENGLISH["desktop.microphoneUsage"],
        // The CLI server and its terminals run as children of the app, so macOS asks for their access to
        // these protected locations in the app's name. The prompt shows the description (#56479).
        NSDocumentsFolderUsageDescription: DESKTOP_NATIVE_ENGLISH["desktop.documentsFolderUsage"],
        NSDesktopFolderUsageDescription: DESKTOP_NATIVE_ENGLISH["desktop.desktopFolderUsage"],
        NSDownloadsFolderUsageDescription: DESKTOP_NATIVE_ENGLISH["desktop.downloadsFolderUsage"],
        NSNetworkVolumesUsageDescription: DESKTOP_NATIVE_ENGLISH["desktop.networkVolumesUsage"],
        NSRemovableVolumesUsageDescription: DESKTOP_NATIVE_ENGLISH["desktop.removableVolumesUsage"],
        NSAutoFillRequiresTextContentTypeForOneTimeCodeOnMac: true,
      },
      target: ["dmg", "zip"],
    },
    protocols: {
      name: "Vulkara",
      schemes: ["vulkara"],
    },
    win: {
      icon: `resources/icons/icon.ico`,
      target: ["nsis"],
      verifyUpdateCodeSignature: false,
    },
    nsis: nsisOptions(true),
    linux: {
      icon: `resources/icons`,
      category: "Development",
      executableName: linuxExecutableName(appId),
      // Derive the installed `.desktop` filename from `desktopName`
      // (`changhong.vulkara.desktop.desktop` for prod) instead of `executableName`,
      // so window association is unaffected by the executable rename above.
      syncDesktopName: true,
      desktop: {
        entry: {
          // Match the installed .desktop file and hicolor icon basename so
          // Linux shells can associate the running Electron window with its launcher.
          StartupWMClass: appId,
        },
      },
      target: ["AppImage", "deb", "rpm"],
    },
  }
}

/**
 * Checks the embedding directory the installer copied and repairs what git could not store: the
 * tarballs' loader-visible compatibility symlinks (`@rpath/libggml.1.dylib`, `libllama.so.1`) are
 * recreated from the versioned real files per the script/embedding-assets.ts rule, because a Windows
 * checkout would drop them, and the executable bit is restored, because Windows git does not keep it.
 * The repo is the packaging source, so a missing bundle for an in-matrix target fails the build
 * instead of shipping a silently downgraded installer.
 */
async function packEmbedding(electronPlatformName: string, resources: string, target: EmbeddingTarget, arch: "x64" | "arm64") {
  const dir = path.join(resources, "embedding", target)

  if (!existsSync(dir)) throw new Error(`${target} builds must bundle the memory embedding runtime (missing ${dir})`)

  const server = path.join(dir, serverFileName(electronPlatformName))
  const model = path.join(resources, "embedding", MODEL_FILE)
  const license = path.join(resources, "embedding", LICENSE_FILE)

  if ((await stat(server)).size === 0) throw new Error(`Bundled embedding server must be a non-empty file: ${server}`)

  if ((await stat(model)).size === 0) throw new Error(`Bundled embedding model must be a non-empty file: ${model}`)

  if ((await stat(license)).size === 0)
    throw new Error(`Bundled embedding license must be a non-empty file: ${license}`)

  const files = await readdir(dir)

  await Promise.all(
    files.map(async (name) => {
      const file = path.join(dir, name)

      if ((await stat(file)).size === 0) throw new Error(`Bundled embedding runtime shipped an empty file: ${file}`)

      if (await NativeArch.isNative(file)) await NativeArch.verify(file, arch)
    }),
  )

  await Promise.all(
    compatLinks(target, files)
      .filter((link) => !files.includes(link.link))
      .map((link) => symlink(link.to, path.join(dir, link.link))),
  )

  // Windows checkouts lose the executable bit the sidecar spawn needs on unix; the install
  // directory is not user-editable, so 755 across the target directory is the safe uniform mode.
  if (electronPlatformName !== "win32") await Promise.all(files.map((name) => chmod(path.join(dir, name), 0o755)))
}

export function getConfig() {
  const channel = resolveChannel()
  const appId = APP_IDS[channel]
  const base = getBase(appId)

  switch (channel) {
    case "dev": {
      return {
        ...base,
        appId,
        productName: "Vulkara Dev",
        publish: {
          provider: "generic",
          url: "https://vulk.auchovy.com/update/api/dev/desktop/vulkara/",
          channel: "latest",
        },
        deb: { ...linuxVkxScripts, fpm: [...previewCompressionFpm("deb"), metainfoFpm(appId)] },
        rpm: {
          packageName: "vulkara-dev",
          ...linuxVkxScripts,
          fpm: [rpmNoBuildIdLinksFpm, ...previewCompressionFpm("rpm"), metainfoFpm(appId)],
        },
      }
    }

    case "beta": {
      return {
        ...base,
        appId,
        productName: "Vulkara Beta",
        protocols: { name: "Vulkara Beta", schemes: ["vulkara"] },
        nsis: nsisOptions(false),
        publish: {
          provider: "generic",
          url: "https://vulk.auchovy.com/update/api/beta/desktop/vulkara/",
          channel: "latest",
        },
        deb: { ...linuxVkxScripts, fpm: [...previewCompressionFpm("deb"), metainfoFpm(appId)] },
        rpm: {
          packageName: "vulkara-beta",
          ...linuxVkxScripts,
          fpm: [rpmNoBuildIdLinksFpm, ...previewCompressionFpm("rpm"), metainfoFpm(appId)],
        },
      }
    }

    case "prod": {
      return {
        ...base,
        appId,
        productName: "Vulkara",
        protocols: { name: "Vulkara", schemes: ["vulkara"] },
        nsis: nsisOptions(false),
        // An Icon Composer package compiles to Assets.car, which macOS 26 and later draw the app icon from
        // (Dock, Finder, system dialogs and the system icon styles). Older macOS keeps using the ICNS.
        mac: { ...base.mac, icon: "resources/icons/icon.icon" },
        // The DMG volume icon would otherwise use the same actool-generated ICNS.
        dmg: { icon: "resources/icons/icon.icns" },
        publish: {
          provider: "generic",
          url: "https://vulk.auchovy.com/update/api/latest/desktop/vulkara/",
          channel: "latest",
        },
        deb: { ...linuxVkxScripts, fpm: [metainfoFpm(appId), legacyDesktopEntryFpm] },
        rpm: {
          packageName: "vulkara",
          ...linuxVkxScripts,
          fpm: [rpmNoBuildIdLinksFpm, metainfoFpm(appId), legacyDesktopEntryFpm],
        },
      }
    }
  }
}

export default getConfig()
