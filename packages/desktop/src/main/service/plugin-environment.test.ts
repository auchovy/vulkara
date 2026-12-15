import { expect, test } from "bun:test"
import path from "node:path"
import { pluginEnvironment } from "./plugin-environment"

test("plugin environment uses this install's resources regardless of other channels", () => {
  const resources = path.join(path.sep, "opt", "vulkara-dev", "resources")

  expect(pluginEnvironment({ resources, exists: (file) => file === path.join(resources, "sdk", "sdk.json") })).toEqual({
    VULKARA_DIR_ROOT: path.dirname(resources),
    VULKARA_SDK_ROOT: path.join(resources, "sdk"),
  })
})

test("plugin environment omits the SDK when this install has none", () => {
  const resources = path.join(path.sep, "Applications", "Vulkara.app", "Contents", "Resources")

  expect(pluginEnvironment({ resources, exists: () => false })).toEqual({
    VULKARA_DIR_ROOT: path.join(path.sep, "Applications", "Vulkara.app", "Contents"),
  })
})
