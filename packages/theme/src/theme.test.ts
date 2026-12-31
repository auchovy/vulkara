import { describe, expect, test } from "bun:test"

// PMT [261231]: 公共色板/结构在 base.css，主题颜色在 themes/vulkara.css，测试合并两者。
const css = (
  await Promise.all(
    ["./styles/base.css", "./styles/themes/vulkara.css"].map(async (path) =>
      Bun.file(new URL(path, import.meta.url)).text(),
    ),
  ).then((parts) => parts.join("\n"))
).replace(/\/\*[\s\S]*?\*\//g, "")

function tokensIn(selector: string): Record<string, string> {
  const tokens: Record<string, string> = {}
  let from = 0

  while (from < css.length) {
    const start = css.indexOf(`${selector} {`, from)

    if (start === -1) break
    from = start + 1

    let depth = 0
    let end = start

    for (let i = css.indexOf("{", start); i < css.length; i++) {
      if (css[i] === "{") depth++
      else if (css[i] === "}" && --depth === 0) {
        end = i
        break
      }
    }

    for (const match of css.slice(start, end).matchAll(/--(v2-[\w-]+)\s*:\s*([^;]+);/g)) {
      tokens[match[1]!] = match[2]!.replace(/\s+/g, " ").trim()
    }
  }

  return tokens
}

const root = tokensIn(":root")

const vulkara: Record<"light" | "dark", Record<string, string>> = {
  light: root,
  dark: { ...root, ...tokensIn('[data-color-scheme="dark"]') },
}

describe("icon emphasis", () => {
  test.each(["light", "dark"] as const)("Vulkara %s icons increase in contrast from faint to base", (mode) => {
    expectIconEmphasis(vulkara[mode])
  })
})

describe("input elevation", () => {
  test.each([
    {
      mode: "light",
      input:
        "0px 1px 1.5px 0px var(--v2-alpha-dark-10), 0px 0px 0px 0.5px var(--v2-alpha-dark-14), 0px 0px 0px 0px var(--v2-alpha-dark-0)",
      button:
        "0px 1px 1.5px 0px var(--v2-alpha-dark-10), 0px 0px 0px 0.5px var(--v2-alpha-dark-14), 0px 0px 0px 0px var(--v2-alpha-dark-0)",
    },
    {
      mode: "dark",
      input:
        "0px 1px 2px 0px var(--v2-alpha-dark-0), 0px 0px 0px 0.5px var(--v2-alpha-light-16), 0px -0.5px 0px 0px var(--v2-alpha-light-6)",
      button:
        "0px 1px 2px 0px var(--v2-alpha-dark-40), 0px 0px 0px 0.5px var(--v2-alpha-light-20), 0px -0.5px 0px 0px var(--v2-alpha-light-10)",
    },
  ] as const)("$mode matches Figma without changing buttons", ({ mode, input, button }) => {
    expect(vulkara[mode]["v2-elevation-input"]).toBe(input)
    expect(vulkara[mode]["v2-elevation-button-neutral"]).toBe(button)
  })
})

function expectIconEmphasis(tokens: Record<string, string>) {
  // SAFETY: these resolved background/icon color tokens are hex colors or references to other hex color tokens.
  const resolve = (value: string): string =>
    value.startsWith("var(--") ? resolve(tokens[value.slice(6, -1)]!) : value

  const background = resolve(tokens["v2-background-bg-base"]!)
  const contrast = (role: string) => contrastRatio(resolve(tokens[`v2-icon-icon-${role}`]!), background)
  expect(contrast("faint")).toBeLessThan(contrast("muted"))
  expect(contrast("muted")).toBeLessThan(contrast("base"))
}

function contrastRatio(foreground: string, background: string) {
  const linear = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)

  const luminance = (hex: string) => {
    const num = parseInt(hex.replace("#", ""), 16)
    const r = linear(((num >> 16) & 255) / 255)
    const g = linear(((num >> 8) & 255) / 255)
    const b = linear((num & 255) / 255)

    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }

  const fg = luminance(foreground)
  const bg = luminance(background)

  return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)
}
