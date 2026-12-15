import { expect, test } from "bun:test"
import path from "node:path"
import { nsisPathCases } from "./nsis-path-cases"
import { execute, macroNodes, type Registry, type Runtime } from "./nsis-simulator"

test("NSIS PATH macros preserve entries, variables and REG_EXPAND_SZ on any platform", async () => {
  const source = await Bun.file(path.join(import.meta.dirname, "..", "resources", "windows", "installer.nsh")).text()
  const add = macroNodes(source, "vulkaraAddPath")
  const remove = macroNodes(source, "vulkaraRemovePath")
  const install = "C:\\Users\\tester\\AppData\\Local\\Programs\\Vulkara"
  const environmentKey = "Software\\VulkaraInstallerTest\\Environment"
  const pathKey = `HKCU\\${environmentKey}\\Path`

  const baseDefines = new Map([
    ["VULKARA_ENV_REGISTRY_KEY", environmentKey],
    ["NSIS_MAX_STRLEN", "1024"],
  ])

  const runtimeFor = (dir: string, initial: string | undefined, type: "REG_SZ" | "REG_EXPAND_SZ" | undefined): Runtime => {
    const registry: Registry = { keys: new Set(), values: new Map() }

    if (initial !== undefined) {
      registry.keys.add(`HKCU\\${environmentKey}`)
      registry.values.set(pathKey, { type: type ?? "REG_SZ", data: initial })
    }

    return {
      registry,
      files: new Set(),
      context: {
        variables: new Map(),
        defines: new Map(baseDefines).set("DIR", dir),
        stack: [],
        memory: { allocations: new Map(), next: 0x100000 },
        handles: new Map(),
        nextHandle: 1,
      },
    }
  }

  const cases = nsisPathCases(install)

  expect(cases.some((item) => item.initial !== undefined && item.initial.length > 1024)).toBe(true)
  expect(cases.some((item) => item.after.length > 1024)).toBe(true)

  for (const item of cases) {
    const runtime = runtimeFor(install, item.initial, item.type)

    execute(add, runtime)
    expect(runtime.registry.values.get(pathKey), item.name).toEqual({ type: "REG_EXPAND_SZ", data: item.after })

    execute(add, runtime)
    expect(runtime.registry.values.get(pathKey), item.name).toEqual({ type: "REG_EXPAND_SZ", data: item.after })

    execute(remove, runtime)
    expect(runtime.registry.values.get(pathKey), item.name).toEqual(
      item.removed === undefined ? undefined : { type: "REG_EXPAND_SZ", data: item.removed },
    )
  }
})