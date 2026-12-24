import { expect, test } from "bun:test"
import { copyFile, mkdir, mkdtemp, readdir, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { nsisPathCases } from "./nsis-path-cases"

const windows = test.skipIf(process.platform !== "win32")

// Matches the 16 hex characters the staged directory name takes from APP_64_HASH.
const payloadHash = "0123456789ABCDEF0123456789ABCDEF"

// The installer clears the uninstall entry of an install it moves; the tests point it at their own key.
const uninstallKey = "Software\\VulkaraInstallerTest"

async function harness() {
  const { getMakeNsisPath, getNsisPluginsPath } = await import("app-builder-lib/out/toolsets/windows")
  const { nsisTemplatesDir } = await import("app-builder-lib/out/targets/nsis/nsisUtil")
  const { NsisScriptGenerator } = await import("app-builder-lib/out/targets/nsis/nsisScriptGenerator")
  const config = (await import("../electron-builder.config")).default
  const compiler = await getMakeNsisPath(config.toolsets?.nsis, config.nsis?.customNsisBinary)
  const plugins = await getNsisPluginsPath(config.toolsets?.nsis, config.nsis?.customNsisResources)
  const dir = await mkdtemp(path.join(os.tmpdir(), "vulkara-installer-"))
  // electron-builder generates the command-line flags such as ${isUpdated}.
  const flags = new NsisScriptGenerator()
  flags.flags(["updated"])

  const run = async (cmd: string[], env: Record<string, string> = {}) => {
    const result = Bun.spawn(cmd, { env: { ...process.env, ...compiler.env, ...env }, stdout: "pipe", stderr: "pipe" })

    const [stdout, stderr, code] = await Promise.all([
      new Response(result.stdout).text(),
      new Response(result.stderr).text(),
      result.exited,
    ])

    return { stdout: stdout.trim(), stderr, code }
  }

  // Compiles the custom include with the template's flags and messages around one section body.
  const compile = async (name: string, section: string, appId = "changhong.vulkara.desktop") => {
    const script = path.join(dir, `${name}.nsi`)
    const exe = path.join(dir, `${name}.exe`)
    await Bun.write(
      script,
      `Unicode true
RequestExecutionLevel user
SilentInstall silent
OutFile "${exe}"
!addplugindir /x86-unicode "${path.join(plugins, "x86-unicode")}"
!addincludedir "${path.join(nsisTemplatesDir, "include")}"
!include LogicLib.nsh
!include StdUtils.nsh
${flags.build()}
LoadLanguageFile "\${NSISDIR}\\Contrib\\Language files\\English.nlf"
LangString appRunning \${LANG_ENGLISH} "running"
LangString appClosing \${LANG_ENGLISH} "closing"
LangString appCannotBeClosed \${LANG_ENGLISH} "cannot close"
!define APP_EXECUTABLE_FILENAME "Vulkara.exe"
!define APP_ID "${appId}"
!define APP_FILENAME "@vulkaradesktop"
!define UNINSTALL_FILENAME "Uninstall Vulkara.exe"
!define UNINSTALL_REGISTRY_KEY "${uninstallKey}"
!define VULKARA_ENV_REGISTRY_KEY "${uninstallKey}\\Environment"
!define VULKARA_CHANNELS_REGISTRY_KEY "${uninstallKey}\\Channels"
!define SHORTCUT_NAME "Vulkara Installer Test"
!define APP_64 "${path.join(dir, "app.7z")}"
!define APP_64_HASH "${payloadHash}"
!define APP_64_UNPACKED_SIZE 1
!include "${config.nsis?.include}"
Section
${section}
SectionEnd
`,
    )
    const result = await run([compiler.path, script])
    expect(result.code, `${result.stdout}\n${result.stderr}`).toBe(0)

    return exe
  }

  return { dir, run, compile, cleanup: () => rm(dir, { recursive: true, force: true }) }
}

windows(
  "installer grants sandbox access without changing unrelated permissions",
  async () => {
    const installer = await harness()

    const succeed = async (cmd: string[]) => {
      const result = await installer.run(cmd, { VULKARA_INSTALLER_TEST_ROOT: installer.dir })
      expect(result.code, `${result.stdout}\n${result.stderr}`).toBe(0)

      return result.stdout
    }

    const acl = (file: string) =>
      succeed([
        "pwsh",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `(Get-Acl -LiteralPath (Join-Path $env:VULKARA_INSTALLER_TEST_ROOT '${file}')).Sddl`,
      ])

    try {
      await Bun.write(path.join(installer.dir, "app/runtime/icudtl.dat"), "runtime fixture")
      await Bun.write(path.join(installer.dir, "unrelated.txt"), "outside the installation")
      await succeed(["icacls.exe", path.join(installer.dir, "app"), "/grant", "*S-1-15-2-999-999-999:(OI)(CI)(F)"])
      const parent = await acl(".")
      const unrelated = await acl("unrelated.txt")

      const exe = await installer.compile(
        "acl",
        `  StrCpy $INSTDIR "$EXEDIR\\app"
  !insertmacro customInstall`,
      )

      await succeed([exe])
      const installed = await acl("app/runtime/icudtl.dat")
      expect(installed).toContain("(A;ID;0x1200a9;;;S-1-15-2-2)")
      expect(installed).toContain("S-1-15-2-999-999-999")
      await succeed([exe])
      expect(await acl("app/runtime/icudtl.dat")).toBe(installed)
      expect(await acl(".")).toBe(parent)
      expect(await acl("unrelated.txt")).toBe(unrelated)
    } finally {
      await installer.run(["reg.exe", "delete", `HKCU\\${uninstallKey}`, "/f"])
      await installer.cleanup()
    }
  },
  120_000,
)

windows(
  "persists the plugin environment and removes only its own values on uninstall",
  async () => {
    const installer = await harness()
    const envKey = `HKCU\\${uninstallKey}\\Environment`
    const channelsKey = `HKCU\\${uninstallKey}\\Channels`

    const query = async (value: string, key = envKey) => {
      const result = await installer.run(["reg.exe", "query", key, "/v", value])

      if (result.code !== 0) return undefined

      const match = result.stdout.match(
        new RegExp(`^\\s*${value.replaceAll(".", "\\.")}\\s+(REG_\\w+)\\s+(.*?)\\r?$`, "m"),
      )

      return match ? { type: match[1], value: match[2] } : undefined
    }

    const setPath = async (value: string | undefined, type = "REG_SZ") => {
      if (value === undefined) {
        await installer.run(["reg.exe", "delete", envKey, "/v", "Path", "/f"])
      } else {
        await installer.run(["reg.exe", "add", envKey, "/v", "Path", "/t", type, "/d", value, "/f"])
      }
    }

    try {
      const install = path.join(installer.dir, "app")
      const sdk = path.join(install, "resources", "sdk")
      await mkdir(sdk, { recursive: true })
      await Bun.write(path.join(sdk, "sdk.json"), "{}")

      const installExe = await installer.compile(
        "env-install",
        `  StrCpy $INSTDIR "$EXEDIR\\app"
  !insertmacro customInstall`,
      )

      const uninstallExe = await installer.compile(
        "env-uninstall",
        `  StrCpy $INSTDIR "$EXEDIR\\app"
  !insertmacro customUnInstall`,
      )

      const pathCases = nsisPathCases(install)

      for (const item of pathCases) {
        await setPath(item.initial, item.type)
        expect((await installer.run([installExe])).code, item.name).toBe(0)
        expect(await query("VULKARA_DIR_ROOT"), item.name).toEqual({ type: "REG_SZ", value: install })
        expect(await query("VULKARA_SDK_ROOT"), item.name).toEqual({ type: "REG_SZ", value: sdk })
        expect(await query("changhong.vulkara.desktop", channelsKey), item.name).toEqual({
          type: "REG_SZ",
          value: install,
        })
        expect(await query("Path"), item.name).toEqual({ type: "REG_EXPAND_SZ", value: item.after })

        // 重复安装不会在 PATH 里留下重复条目。
        expect((await installer.run([installExe])).code, item.name).toBe(0)
        expect(await query("Path"), item.name).toEqual({ type: "REG_EXPAND_SZ", value: item.after })

        expect((await installer.run([uninstallExe])).code, item.name).toBe(0)
        expect(await query("VULKARA_DIR_ROOT"), item.name).toBeUndefined()
        expect(await query("VULKARA_SDK_ROOT"), item.name).toBeUndefined()
        expect(await query("changhong.vulkara.desktop", channelsKey), item.name).toBeUndefined()
        expect(await query("Path"), item.name).toEqual(
          item.removed === undefined ? undefined : { type: "REG_EXPAND_SZ", value: item.removed },
        )
      }
    } finally {
      await installer.run(["reg.exe", "delete", `HKCU\\${uninstallKey}`, "/f"])
      await installer.cleanup()
    }
  },
  120_000,
)

// 双 channel 并存时卸载一个 channel，共享的 VULKARA_DIR_ROOT/VULKARA_SDK_ROOT 交给另一个仍安装且 CLI 存在的 channel，
// 没有可交接的 channel 才删除；其他 channel 正在使用的环境变量不能被误删。
windows(
  "uninstall hands the shared plugin environment to another channel",
  async () => {
    const installer = await harness()
    const devId = "changhong.vulkara.desktop.dev"
    const prodId = "changhong.vulkara.desktop"
    const root = path.join(installer.dir, "channels")
    const devDir = path.join(root, "dev")
    const prodDir = path.join(root, "prod")
    const customSdk = path.join(root, "custom-sdk")
    const envKey = `HKCU\\${uninstallKey}\\Environment`
    const channelsKey = `HKCU\\${uninstallKey}\\Channels`

    const query = async (key: string, value: string) => {
      const result = await installer.run(["reg.exe", "query", key, "/v", value])

      if (result.code !== 0) return undefined

      const match = result.stdout.match(
        new RegExp(`^\\s*${value.replaceAll(".", "\\.")}\\s+(REG_\\w+)\\s+(.*?)\\r?$`, "m"),
      )

      return match ? { type: match[1], value: match[2] } : undefined
    }

    type HandoffCase = {
      name: string
      others: readonly { appId: string; dir: string; files: readonly string[] }[]
      env: Partial<Record<"VULKARA_DIR_ROOT" | "VULKARA_SDK_ROOT", string>>
      expectedEnv: Partial<Record<"VULKARA_DIR_ROOT" | "VULKARA_SDK_ROOT", string>>
      expectedChannels: Record<string, string>
    }

    const cases: readonly HandoffCase[] = [
      {
        name: "hands the environment to another installed channel",
        others: [{ appId: prodId, dir: prodDir, files: ["resources/vulkara-cli.exe", "resources/sdk/sdk.json"] }],
        env: { VULKARA_DIR_ROOT: devDir, VULKARA_SDK_ROOT: path.join(devDir, "resources", "sdk") },
        expectedEnv: { VULKARA_DIR_ROOT: prodDir, VULKARA_SDK_ROOT: path.join(prodDir, "resources", "sdk") },
        expectedChannels: { [prodId]: prodDir },
      },
      {
        name: "keeps the directory handoff when the other channel has no SDK",
        others: [{ appId: prodId, dir: prodDir, files: ["resources/vulkara-cli.exe"] }],
        env: { VULKARA_DIR_ROOT: devDir, VULKARA_SDK_ROOT: path.join(devDir, "resources", "sdk") },
        expectedEnv: { VULKARA_DIR_ROOT: prodDir },
        expectedChannels: { [prodId]: prodDir },
      },
      {
        name: "leaves another channel's environment untouched",
        others: [{ appId: prodId, dir: prodDir, files: ["resources/vulkara-cli.exe", "resources/sdk/sdk.json"] }],
        env: {
          VULKARA_DIR_ROOT: prodDir,
          VULKARA_SDK_ROOT: path.join(prodDir, "resources", "sdk"),
        },
        expectedEnv: {
          VULKARA_DIR_ROOT: prodDir,
          VULKARA_SDK_ROOT: path.join(prodDir, "resources", "sdk"),
        },
        expectedChannels: { [prodId]: prodDir },
      },
      {
        name: "leaves a custom SDK path alone",
        others: [{ appId: prodId, dir: prodDir, files: ["resources/vulkara-cli.exe", "resources/sdk/sdk.json"] }],
        env: { VULKARA_DIR_ROOT: devDir, VULKARA_SDK_ROOT: customSdk },
        expectedEnv: { VULKARA_DIR_ROOT: prodDir, VULKARA_SDK_ROOT: customSdk },
        expectedChannels: { [prodId]: prodDir },
      },
      {
        name: "removes the environment when no other channel is left",
        others: [],
        env: { VULKARA_DIR_ROOT: devDir, VULKARA_SDK_ROOT: path.join(devDir, "resources", "sdk") },
        expectedEnv: {},
        expectedChannels: {},
      },
      {
        name: "does not hand off to a channel whose CLI is gone",
        others: [{ appId: prodId, dir: prodDir, files: [] }],
        env: { VULKARA_DIR_ROOT: devDir, VULKARA_SDK_ROOT: path.join(devDir, "resources", "sdk") },
        expectedEnv: {},
        expectedChannels: { [prodId]: prodDir },
      },
    ]

    try {
      await mkdir(path.join(devDir, "resources"), { recursive: true })
      await Bun.write(path.join(devDir, "resources", "vulkara-cli.exe"), "dev cli")

      const uninstallExe = await installer.compile(
        "handoff-uninstall",
        `  StrCpy $INSTDIR "${devDir}"
  !insertmacro customUnInstall`,
        devId,
      )

      for (const item of cases) {
        await installer.run(["reg.exe", "delete", `HKCU\\${uninstallKey}`, "/f"])
        await rm(root, { recursive: true, force: true })
        await mkdir(path.join(devDir, "resources"), { recursive: true })
        await Bun.write(path.join(devDir, "resources", "vulkara-cli.exe"), "dev cli")

        const channels = [{ appId: devId, dir: devDir, files: new Array<string>() }, ...item.others]

        for (const channel of channels) {
          for (const file of channel.files) {
            const target = path.join(channel.dir, file)
            await mkdir(path.dirname(target), { recursive: true })
            await Bun.write(target, "installed")
          }
        }

        for (const channel of channels) {
          await installer.run([
            "reg.exe",
            "add",
            channelsKey,
            "/v",
            channel.appId,
            "/t",
            "REG_SZ",
            "/d",
            channel.dir,
            "/f",
          ])
        }

        for (const [name, value] of Object.entries(item.env)) {
          await installer.run(["reg.exe", "add", envKey, "/v", name, "/t", "REG_SZ", "/d", value, "/f"])
        }

        expect((await installer.run([uninstallExe])).code, item.name).toBe(0)

        for (const name of ["VULKARA_DIR_ROOT", "VULKARA_SDK_ROOT"] as const) {
          const expected = item.expectedEnv[name]

          expect(await query(envKey, name), `${item.name}: ${name}`).toEqual(
            expected === undefined ? undefined : { type: "REG_SZ", value: expected },
          )
        }

        expect(await query(channelsKey, devId), item.name).toBeUndefined()

        const expectedProd = item.expectedChannels[prodId]

        expect(await query(channelsKey, prodId), `${item.name}: ${prodId}`).toEqual(
          expectedProd === undefined ? undefined : { type: "REG_SZ", value: expectedProd },
        )
      }
    } finally {
      await installer.run(["reg.exe", "delete", `HKCU\\${uninstallKey}`, "/f"])
      await installer.cleanup()
    }
  },
  120_000,
)

windows(
  "links vkx.exe to the bundled CLI without a second copy in the payload",
  async () => {
    const installer = await harness()

    try {
      const install = path.join(installer.dir, "app")
      const cli = path.join(install, "resources", "vulkara-cli.exe")
      await mkdir(path.dirname(cli), { recursive: true })
      await Bun.write(cli, "bundled cli")

      const exe = await installer.compile(
        "vkx-link",
        `  StrCpy $INSTDIR "$EXEDIR\\app"
  !insertmacro customInstall`,
      )

      expect((await installer.run([exe])).code).toBe(0)
      const vkx = path.join(install, "vkx.exe")
      expect(await Bun.file(vkx).text()).toBe("bundled cli")

      const links = await installer.run(["fsutil.exe", "hardlink", "list", vkx])
      expect(links.code, `${links.stdout}\n${links.stderr}`).toBe(0)
      const linked = links.stdout.split(/\r?\n/).filter(Boolean)
      expect(linked.map((line) => line.toLowerCase()).sort()).toEqual([cli.toLowerCase(), vkx.toLowerCase()].sort())

      // 升级或重复安装会替换链接，仍然只有这两条路径指向同一份实体。
      expect((await installer.run([exe])).code).toBe(0)
      const relinked = await installer.run(["fsutil.exe", "hardlink", "list", vkx])
      expect(relinked.code).toBe(0)
      expect(relinked.stdout.split(/\r?\n/).filter(Boolean)).toHaveLength(2)

      // 硬链接不在安装清单里，卸载自定义动作必须删除它，不能留下悬空实体。
      const uninstallExe = await installer.compile(
        "vkx-link-uninstall",
        `  StrCpy $INSTDIR "$EXEDIR\\app"
  !insertmacro customUnInstall`,
      )

      expect((await installer.run([uninstallExe])).code).toBe(0)
      expect(await Bun.file(vkx).exists()).toBe(false)
      expect(await Bun.file(cli).exists()).toBe(true)
    } finally {
      await installer.run(["reg.exe", "delete", `HKCU\\${uninstallKey}`, "/f"])
      await installer.cleanup()
    }
  },
  120_000,
)

// The running app unpacks an update beside the install directory before the restart. The install takes it
// only when it belongs to this payload and the old version is gone, and never leaves a staged copy behind.
const stagedCases = [
  {
    name: "moves the staged app into the emptied install directory",
    installed: [],
    staged: { [`update-${payloadHash.slice(0, 16)}`]: ["Vulkara.exe", "resources/app.asar"] },
    moved: true,
    expected: ["Vulkara.exe", "resources/app.asar"],
  },
  {
    name: "keeps an install directory that still holds files",
    installed: ["locked.dll"],
    staged: { [`update-${payloadHash.slice(0, 16)}`]: ["Vulkara.exe"] },
    moved: false,
    expected: ["locked.dll"],
  },
  {
    name: "discards an update staged from another payload",
    installed: [],
    staged: { "update-FEDCBA9876543210": ["Vulkara.exe"] },
    moved: false,
    expected: [],
  },
  {
    name: "discards staging that never finished",
    installed: [],
    staged: { staging: ["Vulkara.exe"] },
    moved: false,
    expected: [],
  },
]

windows(
  "installs a staged update only into an emptied install directory",
  async () => {
    const installer = await harness()

    try {
      const exe = await installer.compile(
        "staged",
        `  InitPluginsDir
  SetOutPath $INSTDIR
  !insertmacro customInstallStagedApp
  \${If} $R0 == "installed"
    SetErrorLevel 0
  \${Else}
    SetErrorLevel 3
  \${EndIf}`,
      )

      for (const item of stagedCases) {
        const root = path.join(installer.dir, item.name.replaceAll(" ", "-"))
        const install = path.join(root, "app")
        await mkdir(install, { recursive: true })
        await Promise.all([
          ...item.installed.map((file) => Bun.write(path.join(install, file), "old")),
          ...Object.entries(item.staged).flatMap(([suffix, files]) =>
            files.map((file) => Bun.write(path.join(`${install}.${suffix}`, file), "new")),
          ),
        ])

        const result = await installer.run([exe, `/D=${install}`])
        const files = await readdir(install, { recursive: true, withFileTypes: true })

        expect(result.code, item.name).toBe(item.moved ? 0 : 3)
        expect(
          files
            .filter((entry) => entry.isFile())
            .map((entry) => path.relative(install, path.join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
            .toSorted(),
          item.name,
        ).toEqual(item.expected)
        expect(await readdir(root), item.name).toEqual(["app"])
      }
    } finally {
      await installer.cleanup()
    }
  },
  120_000,
)

// Every channel used to install into one directory named after the package. Each channel now installs into
// a directory named after its app ID and leaves the shared one without touching the other channels' files.
const directoryCases = [
  {
    name: "a first install uses the app ID",
    from: "@vulkaradesktop",
    shared: [],
    expected: "changhong.vulkara.desktop",
    left: undefined,
    uninstallKept: true,
  },
  {
    name: "leaving the shared directory keeps the other channels",
    from: "@vulkaradesktop",
    shared: [
      "Vulkara.exe",
      "Uninstall Vulkara.exe",
      "Vulkara Beta.exe",
      "Uninstall Vulkara Beta.exe",
      "resources/app.asar",
    ],
    expected: "changhong.vulkara.desktop",
    left: ["Vulkara Beta.exe", "Uninstall Vulkara Beta.exe", "resources/app.asar"],
    uninstallKept: false,
  },
  {
    name: "the last channel removes the shared directory",
    from: "@vulkaradesktop",
    shared: ["Vulkara.exe", "Uninstall Vulkara.exe", "resources/app.asar"],
    expected: "changhong.vulkara.desktop",
    left: undefined,
    uninstallKept: false,
  },
  {
    name: "an install elsewhere stays where it is",
    from: "custom",
    shared: ["Vulkara.exe", "Uninstall Vulkara.exe"],
    expected: "custom",
    left: ["Vulkara.exe", "Uninstall Vulkara.exe"],
    uninstallKept: true,
  },
]

windows(
  "installs each channel into a directory named after its app ID",
  async () => {
    const installer = await harness()
    const registry = (args: string[]) => installer.run(["reg.exe", ...args, "/f"])

    try {
      const exe = await installer.compile(
        "directory",
        `  !insertmacro customInit
  FileOpen $0 "$EXEDIR\\instdir.txt" w
  FileWrite $0 $INSTDIR
  FileClose $0
  !insertmacro leaveSharedInstall`,
      )

      for (const item of directoryCases) {
        const root = path.join(installer.dir, item.name.replaceAll(" ", "-"))
        const from = path.join(root, item.from)
        await mkdir(root, { recursive: true })
        await Promise.all(item.shared.map((file) => Bun.write(path.join(from, file), "old")))
        await registry(["add", `HKCU\\${uninstallKey}`, "/v", "UninstallString", "/d", "uninstall"])

        expect((await installer.run([exe, `/D=${from}`])).code, item.name).toBe(0)
        expect(await Bun.file(path.join(installer.dir, "instdir.txt")).text(), item.name).toBe(
          path.join(root, item.expected),
        )

        const left = (await readdir(from, { recursive: true, withFileTypes: true }).catch(() => undefined))
          ?.filter((entry) => entry.isFile())
          .map((entry) => path.relative(from, path.join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
          .toSorted()

        expect(left, item.name).toEqual(item.left)

        const query = await installer.run(["reg.exe", "query", `HKCU\\${uninstallKey}`, "/v", "UninstallString"])

        expect(query.code === 0, item.name).toBe(item.uninstallKept)
      }
    } finally {
      await installer.run(["reg.exe", "delete", `HKCU\\${uninstallKey}`, "/f"])
      await installer.cleanup()
    }
  },
  120_000,
)

// The install mode page reloads $INSTDIR from the registry when it is left, pointing back at the shared
// directory customInit moved away from. An overwrite install must put it back on the app ID directory
// before installing and must never let leaveSharedInstall remove the directory it just installed into.
const resumeCases = [
  { name: "the install mode page leave hook resumes the app ID directory", hook: "customInstallModeLeave" },
  { name: "the section hook resumes the app ID directory", hook: "customSectionInit" },
]

windows(
  "an overwrite install replaces the shared directory in one run",
  async () => {
    const installer = await harness()
    const appId = "changhong.vulkara.desktop"

    try {
      for (const item of resumeCases) {
        const root = path.join(installer.dir, item.name.replaceAll(" ", "-"))
        const shared = path.join(root, "@vulkaradesktop")
        const target = path.join(root, appId)
        await mkdir(path.join(shared, "resources"), { recursive: true })
        await Bun.write(path.join(shared, "Vulkara.exe"), "old")
        await Bun.write(path.join(shared, "resources", "app.asar"), "old")

        const exe = await installer.compile(
          item.name.replaceAll(" ", "-"),
          `  !insertmacro customInit
  StrCpy $INSTDIR $sharedInstallDir
  !insertmacro ${item.hook}
  CreateDirectory $INSTDIR
  FileOpen $0 "$INSTDIR\\Vulkara.exe" w
  FileWrite $0 "new"
  FileClose $0
  !insertmacro leaveSharedInstall
  FileOpen $1 "$EXEDIR\\instdir.txt" w
  FileWrite $1 $INSTDIR
  FileClose $1`,
        )

        expect((await installer.run([exe, `/D=${shared}`])).code, item.name).toBe(0)
        expect(await Bun.file(path.join(installer.dir, "instdir.txt")).text(), item.name).toBe(target)
        expect(await Bun.file(path.join(target, "Vulkara.exe")).text(), item.name).toBe("new")
        expect(await Bun.file(shared).exists(), item.name).toBe(false)
      }
    } finally {
      await installer.run(["reg.exe", "delete", `HKCU\\${uninstallKey}`, "/f"])
      await installer.cleanup()
    }
  },
  120_000,
)

windows(
  "leaving the shared directory never removes the current install directory",
  async () => {
    const installer = await harness()

    try {
      const root = path.join(installer.dir, "guard")
      const shared = path.join(root, "@vulkaradesktop")
      await mkdir(path.join(shared, "resources"), { recursive: true })
      await Bun.write(path.join(shared, "Vulkara.exe"), "old")
      await Bun.write(path.join(shared, "resources", "app.asar"), "old")

      const exe = await installer.compile(
        "shared-guard",
        `  !insertmacro customInit
  ; Simulates a path selection that stays on the shared directory.
  StrCpy $INSTDIR $sharedInstallDir
  !insertmacro leaveSharedInstall`,
      )

      expect((await installer.run([exe, `/D=${shared}`])).code).toBe(0)
      expect(await Bun.file(path.join(shared, "Vulkara.exe")).text()).toBe("old")
      expect(await Bun.file(path.join(shared, "resources", "app.asar")).text()).toBe("old")
    } finally {
      await installer.run(["reg.exe", "delete", `HKCU\\${uninstallKey}`, "/f"])
      await installer.cleanup()
    }
  },
  120_000,
)

// Stand-ins for the app are copies of ping.exe: it exits with 0 when it finishes and 1 when terminated.
const runningCases = [
  { name: "a manual install stops the app at once", args: [], pings: 30, exitCode: 1 },
  { name: "an update lets the quitting app exit by itself", args: ["--updated"], pings: 2, exitCode: 0 },
]

windows(
  "stops only the processes that run from the install directory",
  async () => {
    const installer = await harness()
    const ping = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "PING.EXE")

    try {
      const exe = await installer.compile("running", "  !insertmacro customCheckAppRunning")

      for (const item of runningCases) {
        const root = path.join(installer.dir, item.name.replaceAll(" ", "-"))
        const install = path.join(root, "app")
        // Shares the install directory's name as a prefix, so a match without the separator would stop it.
        const sibling = path.join(root, "app-sibling")
        await mkdir(path.join(install, "resources"), { recursive: true })
        await mkdir(sibling, { recursive: true })
        await copyFile(ping, path.join(install, "resources", "standin.exe"))
        await copyFile(ping, path.join(sibling, "standin.exe"))

        const app = Bun.spawn([path.join(install, "resources", "standin.exe"), "-n", String(item.pings), "127.0.0.1"], {
          stdout: "ignore",
        })

        const other = Bun.spawn([path.join(sibling, "standin.exe"), "-n", "30", "127.0.0.1"], { stdout: "ignore" })

        try {
          expect((await installer.run([exe, ...item.args, `/D=${install}`])).code, item.name).toBe(0)
          expect(other.exitCode, item.name).toBeNull()
          expect(await app.exited, item.name).toBe(item.exitCode)
        } finally {
          app.kill()
          other.kill()
          await Promise.all([app.exited, other.exited])
        }
      }
    } finally {
      await installer.cleanup()
    }
  },
  120_000,
)
