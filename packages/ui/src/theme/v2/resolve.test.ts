import { describe, expect, test } from "bun:test"
import { contrastRatio } from "../color"
import type { DesktopTheme, HexColor, ResolvedV2Theme } from "../types"
import { resolveThemeVariantV2 } from "./resolve"

const css = (
  await Bun.file(new URL("../../styles/tokens/theme.css", import.meta.url)).text()
).replace(/\/\*[\s\S]*?\*\//g, "")

function tokensIn(selector: string): ResolvedV2Theme {
  const start = css.indexOf(`${selector} {`)

  if (start === -1) throw new Error(`Missing ${selector} block in theme.css`)

  let depth = 0
  let end = start

  for (let i = css.indexOf("{", start); i < css.length; i++) {
    if (css[i] === "{") depth++
    else if (css[i] === "}" && --depth === 0) {
      end = i
      break
    }
  }

  return Object.fromEntries(
    [...css.slice(start, end).matchAll(/--(v2-[\w-]+)\s*:\s*([^;]+);/g)].map((match) => [
      match[1]!,
      match[2]!.replace(/\s+/g, " ").trim(),
    ]),
  )
}

const root = tokensIn(":root")

const oc2: Record<"light" | "dark", ResolvedV2Theme> = {
  light: root,
  dark: { ...root, ...tokensIn('[data-color-scheme="dark"]') },
}

// A bundled theme with only a palette exercises the generated ramps custom themes fall back to.
const custom: DesktopTheme = await Bun.file(new URL("../themes/amoled.json", import.meta.url)).json()

const fallback = (mode: "light" | "dark") =>
  resolveThemeVariantV2({ ...custom[mode], v2Overrides: undefined }, mode === "dark")

describe("icon emphasis", () => {
  test.each(["light", "dark"] as const)("OC-2 %s icons increase in contrast from faint to base", (mode) => {
    expectIconEmphasis(oc2[mode])
  })

  test.each([false, true])("custom theme fallbacks preserve icon emphasis (dark: %s)", (dark) => {
    expectIconEmphasis(fallback(dark ? "dark" : "light"))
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
  ] as const)(
    "$mode matches Figma in OC-2 and custom-theme fallbacks without changing buttons",
    ({ mode, input, button }) => {
      for (const tokens of [oc2[mode], fallback(mode)]) {
        expect(tokens["v2-elevation-input"]).toBe(input)
        expect(tokens["v2-elevation-button-neutral"]).toBe(button)
      }
    },
  )
})

function expectIconEmphasis(tokens: ResolvedV2Theme) {
  // SAFETY: these resolved background/icon color tokens are hex colors or references to other hex color tokens.
  const resolve = (value: string): HexColor =>
    value.startsWith("var(--") ? resolve(tokens[value.slice(6, -1)]) : (value as HexColor)

  const background = resolve(tokens["v2-background-bg-base"])
  const contrast = (role: string) => contrastRatio(resolve(tokens[`v2-icon-icon-${role}`]), background)
  expect(contrast("faint")).toBeLessThan(contrast("muted"))
  expect(contrast("muted")).toBeLessThan(contrast("base"))
}
