import { expect, test } from "bun:test"
import path from "node:path"
import { execute, macroNodes, type Registry, type Runtime } from "./nsis-simulator"

const environmentKey = "Software\\VulkaraInstallerTest\\Environment"

const channelsKey = "Software\\VulkaraInstallerTest\\Channels"

const dev = {
  id: "changhong.vulkara.desktop.dev",
  dir: "C:\\Users\\tester\\AppData\\Local\\Programs\\changhong.vulkara.desktop.dev",
}

const prod = {
  id: "changhong.vulkara.desktop",
  dir: "C:\\Users\\tester\\AppData\\Local\\Programs\\changhong.vulkara.desktop",
}

const resource = (dir: string, name: string) => `${dir}\\resources\\${name}`

const sdk = (dir: string) => `${dir}\\resources\\sdk`

// 共享环境变量只能指向一个安装；卸载某个 channel 时，只有当前 channel 仍是目标才需要交接或删除。
const cases = [
  {
    name: "uninstalling the last channel removes its environment",
    current: dev,
    channels: { [dev.id]: dev.dir },
    files: [resource(dev.dir, "vulkara-cli.exe"), `${sdk(dev.dir)}\\sdk.json`],
    env: { dirRoot: dev.dir, sdkRoot: sdk(dev.dir) },
    expectedEnv: {},
    expectedChannels: {},
  },
  {
    name: "hands the directory and SDK to another installed channel",
    current: dev,
    channels: { [dev.id]: dev.dir, [prod.id]: prod.dir },
    files: [resource(prod.dir, "vulkara-cli.exe"), `${sdk(prod.dir)}\\sdk.json`],
    env: { dirRoot: dev.dir, sdkRoot: sdk(dev.dir) },
    expectedEnv: { dirRoot: prod.dir, sdkRoot: sdk(prod.dir) },
    expectedChannels: { [prod.id]: prod.dir },
  },
  {
    name: "leaves another channel's environment untouched",
    current: dev,
    channels: { [dev.id]: dev.dir, [prod.id]: prod.dir },
    files: [resource(prod.dir, "vulkara-cli.exe"), `${sdk(prod.dir)}\\sdk.json`],
    env: { dirRoot: prod.dir, sdkRoot: sdk(prod.dir) },
    expectedEnv: { dirRoot: prod.dir, sdkRoot: sdk(prod.dir) },
    expectedChannels: { [prod.id]: prod.dir },
  },
  {
    name: "keeps the directory handoff when the other channel has no SDK",
    current: dev,
    channels: { [dev.id]: dev.dir, [prod.id]: prod.dir },
    files: [resource(prod.dir, "vulkara-cli.exe")],
    env: { dirRoot: dev.dir, sdkRoot: sdk(dev.dir) },
    expectedEnv: { dirRoot: prod.dir },
    expectedChannels: { [prod.id]: prod.dir },
  },
  {
    name: "does not hand off to a channel whose CLI is gone",
    current: dev,
    channels: { [dev.id]: dev.dir, [prod.id]: prod.dir },
    files: [resource(dev.dir, "vulkara-cli.exe")],
    env: { dirRoot: dev.dir, sdkRoot: sdk(dev.dir) },
    expectedEnv: {},
    expectedChannels: { [prod.id]: prod.dir },
  },
  {
    name: "leaves a custom SDK path alone",
    current: dev,
    channels: { [dev.id]: dev.dir, [prod.id]: prod.dir },
    files: [resource(prod.dir, "vulkara-cli.exe"), `${sdk(prod.dir)}\\sdk.json`],
    env: { dirRoot: dev.dir, sdkRoot: "D:\\Custom\\sdk" },
    expectedEnv: { dirRoot: prod.dir, sdkRoot: "D:\\Custom\\sdk" },
    expectedChannels: { [prod.id]: prod.dir },
  },
  {
    name: "does nothing when the environment points somewhere else",
    current: dev,
    channels: { [dev.id]: dev.dir },
    files: [],
    env: { dirRoot: "D:\\Other" },
    expectedEnv: { dirRoot: "D:\\Other" },
    expectedChannels: {},
  },
] as const

test("NSIS uninstall hands shared environment to another channel or removes it", async () => {
  const source = await Bun.file(path.join(import.meta.dirname, "..", "resources", "windows", "installer.nsh")).text()
  const unregister = macroNodes(source, "vulkaraUnregisterEnvironment")

  for (const item of cases) {
    const registry: Registry = { keys: new Set(), values: new Map() }
    const environmentPath = `HKCU\\${environmentKey}`
    const channelsPath = `HKCU\\${channelsKey}`

    registry.keys.add(environmentPath)
    registry.keys.add(channelsPath)

    for (const [id, dir] of Object.entries(item.channels)) {
      registry.values.set(`${channelsPath}\\${id}`, { type: "REG_SZ", data: dir })
    }

    if (item.env.dirRoot !== undefined) {
      registry.values.set(`${environmentPath}\\VULKARA_DIR_ROOT`, { type: "REG_SZ", data: item.env.dirRoot })
    }

    if (item.env.sdkRoot !== undefined) {
      registry.values.set(`${environmentPath}\\VULKARA_SDK_ROOT`, { type: "REG_SZ", data: item.env.sdkRoot })
    }

    const runtime: Runtime = {
      registry,
      files: new Set(item.files.map((file) => file.toLowerCase())),
      context: {
        variables: new Map([["INSTDIR", item.current.dir]]),
        defines: new Map([
          ["VULKARA_ENV_REGISTRY_KEY", environmentKey],
          ["VULKARA_CHANNELS_REGISTRY_KEY", channelsKey],
          ["APP_ID", item.current.id],
          ["NSIS_MAX_STRLEN", "1024"],
        ]),
        stack: [],
        memory: { allocations: new Map(), next: 0x100000 },
        handles: new Map(),
        nextHandle: 1,
      },
    }

    execute(unregister, runtime)

    expect(registry.values.get(`${environmentPath}\\VULKARA_DIR_ROOT`)?.data, item.name).toBe(item.expectedEnv.dirRoot)
    expect(registry.values.get(`${environmentPath}\\VULKARA_SDK_ROOT`)?.data, item.name).toBe(item.expectedEnv.sdkRoot)

    const channels = [...registry.values]
      .flatMap(([key, value]) =>
        key.startsWith(`${channelsPath}\\`) ? [`${key.slice(channelsPath.length + 1)}=${value.data}`] : [],
      )
      .sort()

    const expectedChannels = Object.entries(item.expectedChannels)
      .map(([id, dir]) => `${id}=${dir}`)
      .sort()

    expect(channels, item.name).toEqual(expectedChannels)
  }
})
