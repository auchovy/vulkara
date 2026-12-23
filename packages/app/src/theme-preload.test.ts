import { beforeEach, describe, expect, test } from "bun:test"

const src = await Bun.file(new URL("../public/oc-theme-preload.js", import.meta.url)).text()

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
    "selects the default theme in $scheme for stored scheme $stored (system dark: $systemDark)",
    ({ stored, systemDark, scheme }) => {
      setSystemDark(systemDark)

      if (stored) localStorage.setItem("vulkara-color-scheme", stored)
      run()

      expect(document.documentElement.dataset.theme).toBe("oc-2")
      expect(document.documentElement.dataset.colorScheme).toBe(scheme)
      expect(document.documentElement.style.backgroundColor).toBe("")
    },
  )

  test.each([
    { scheme: undefined, key: "vulkara-theme-css-light", css: "--background-base:#fff;", expected: "light" },
    { scheme: "dark", key: "vulkara-theme-css-dark", css: "--background-base:#010203;", expected: "dark" },
  ])("restores the cached $expected css of a custom theme", ({ scheme, key, css, expected }) => {
    localStorage.setItem("vulkara-theme-id", "nightowl")

    if (scheme) localStorage.setItem("vulkara-color-scheme", scheme)
    localStorage.setItem(key, css)
    run()

    expect(document.documentElement.dataset.theme).toBe("nightowl")
    expect(document.documentElement.dataset.colorScheme).toBe(expected)
    expect(document.getElementById("oc-theme-preload")?.textContent).toContain(css)
  })
})
