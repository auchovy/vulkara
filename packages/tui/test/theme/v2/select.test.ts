import { expect, test } from "bun:test"
import { selectTheme, selectThemeMode, supportsThemeMode, themeModes } from "@vulkara/theme/tui"
import { getVulkaraTheme } from "../../../src/theme"

test("selects complete light and dark themes independently", () => {
  const light = selectTheme(getVulkaraTheme(), "light")
  const dark = selectTheme(getVulkaraTheme(), "dark")
  expect(selectTheme(getVulkaraTheme())).toEqual(light)
  expect(light.hue).toEqual(getVulkaraTheme().light.hue)
  expect(dark.text).toEqual(getVulkaraTheme().base.text)
  expect(dark.hue).toEqual(getVulkaraTheme().dark.hue)
  expect(selectThemeMode(getVulkaraTheme(), "dark")).toEqual({ theme: dark, mode: "dark" })
})

test("selects the available mode when the requested mode is missing", () => {
  const lightOnly = { base: getVulkaraTheme().base, light: getVulkaraTheme().light } as const
  const darkOnly = { base: getVulkaraTheme().base, dark: getVulkaraTheme().dark } as const

  expect(themeModes(lightOnly)).toEqual(["light"])
  expect(themeModes(darkOnly)).toEqual(["dark"])
  expect(supportsThemeMode(lightOnly, "light")).toBeTrue()
  expect(supportsThemeMode(lightOnly, "dark")).toBeFalse()
  expect(selectThemeMode(lightOnly, "dark")).toEqual({ theme: selectTheme(getVulkaraTheme(), "light"), mode: "light" })
  expect(selectThemeMode(darkOnly, "light")).toEqual({ theme: selectTheme(getVulkaraTheme(), "dark"), mode: "dark" })
})
