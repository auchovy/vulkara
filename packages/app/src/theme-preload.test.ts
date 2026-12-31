import { beforeEach, describe, expect, test } from "bun:test"

const src = await Bun.file(new URL("../public/vulkara-theme-preload.js", import.meta.url)).text()

const run = () => Function(src)()

const setSystemDark = (matches: boolean) =>
  Object.defineProperty(window, "matchMedia", {
    // SAFETY: the preload only reads `matches` from the result of matchMedia.
    value: () => ({ matches }) as MediaQueryList,
    configurable: true,
  })

beforeEach(() => {
  document.head.innerHTML = ""
  document.documentElement.removeAttribute("data-theme")
  document.documentElement.removeAttribute("data-color-scheme")
  document.documentElement.style.removeProperty("background-color")
  localStorage.clear()
  setSystemDark(false)
})

describe("theme preload", () => {
  test.each([
    { stored: undefined, systemDark: false, scheme: "light" },
    { stored: undefined, systemDark: true, scheme: "light" },
    { stored: "dark", systemDark: false, scheme: "dark" },
    { stored: "light", systemDark: true, scheme: "light" },
    { stored: "system", systemDark: true, scheme: "dark" },
  ])(
    "selects Vulkara in $scheme for stored scheme $stored (system dark: $systemDark)",
    ({ stored, systemDark, scheme }) => {
      setSystemDark(systemDark)

      if (stored) localStorage.setItem("vulkara-color-scheme", stored)
      run()

      // PMT [261231]: 默认主题改为 vulkara-v2。
      // PMT [261231]: 默认主题改回 vulkara。
      expect(document.documentElement.dataset.theme).toBe("vulkara")
      expect(document.documentElement.dataset.colorScheme).toBe(scheme)
      expect(document.documentElement.style.backgroundColor).toBe("")
    },
  )

  // PMT [261231]: 主题可配置切换：读取已存的主题 id，未知名回退默认 vulkara-v2。
  // PMT [261231]: 默认主题改回 vulkara，未知名回退 vulkara。
  test("uses a stored theme id and falls back to the default for unknown ids", () => {
    localStorage.setItem("vulkara-theme-id", "vulkara")
    run()

    expect(document.documentElement.dataset.theme).toBe("vulkara")

    localStorage.setItem("vulkara-theme-id", "nightowl")
    run()

    expect(document.documentElement.dataset.theme).toBe("vulkara")
    expect(document.getElementById("vulkara-theme-preload")).toBeNull()
  })
})
