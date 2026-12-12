import { createRenderEffect } from "solid-js"

/** The three font roles the interface uses. Each has one CSS variable and one built-in stack beside it. */
export type FontRole = "ui" | "code" | "terminal"

export type FontChoice = Partial<Record<FontRole, string>>

const roleVariables: Record<FontRole, { variable: string; fallback: string; cjk?: string }> = {
  // A chosen UI family normally has no CJK glyphs, so the role names the sans faces that keep Chinese out of the
  // serif default stack below.
  ui: {
    variable: "--font-family-sans",
    fallback: "--font-family-sans-default",
    cjk: "--font-family-sans-cjk",
  },
  code: { variable: "--font-family-mono", fallback: "--font-family-mono-default" },
  terminal: { variable: "--font-family-terminal", fallback: "--font-family-terminal-default" },
}

// SAFETY: the record is keyed by FontRole, so its own keys are exactly the roles.
const roles = Object.keys(roleVariables) as FontRole[]

/** CSS Fonts generic and system family keywords, which must stay unquoted. */
const genericFamilies = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
  "emoji",
  "math",
  "fangsong",
  "-apple-system",
  "blinkmacsystemfont",
])

/**
 * The one place the interface's fonts are applied. The role stacks themselves are declared once, in
 * `packages/ui/src/styles/theme.css`; this component only puts the family the user picked in front of them, so changing
 * a default face or its order never needs a second copy in TypeScript.
 *
 * A role with no stored choice clears its variable, which lets the stylesheet's own fallback stand.
 */
export function Font(props: FontChoice) {
  createRenderEffect(() => {
    if (typeof document === "undefined") return
    const root = document.documentElement

    for (const role of roles) {
      const list = normalizeFontFamily(props[role] ?? "")
      const { variable } = roleVariables[role]

      if (list === "" || list === "system-ui") root.style.removeProperty(variable)
      else root.style.setProperty(variable, chosenStack(role, list))
    }
  })

  return null
}

/**
 * The font list a surface should draw with: the stored choice in front of the role's built-in stack. Use this only
 * where a canvas or widget needs resolved names (the terminal); CSS surfaces read `var(--font-family-*)`.
 */
export function resolvedFontFamily(role: FontRole, font: string | undefined) {
  const list = normalizeFontFamily(font ?? "")

  if (typeof document === "undefined") return list

  if (list === "" || list === "system-ui") return baseFamily(roleVariables[role].fallback)

  return chosenStack(role, list)
}

/**
 * A chosen family in front of the role's stack. A UI family normally carries Latin glyphs only, so the role's sans CJK
 * faces sit between the two: Chinese follows the choice instead of the stack's serif default.
 */
function chosenStack(role: FontRole, list: string) {
  const { fallback, cjk } = roleVariables[role]
  const base = baseFamily(fallback)
  const companion = cjk ? baseFamily(cjk) : ""

  if (companion === "") return stack(list, base)

  return stack(list, base === "" ? companion : `${companion}, ${base}`)
}

/** The role's built-in stack, as declared once in `theme.css`. */
export function baseFamily(variable: string) {
  if (typeof document === "undefined") return ""
  const inline = document.documentElement.style.getPropertyValue(variable).trim()

  return inline || getComputedStyle(document.documentElement).getPropertyValue(variable).trim()
}

function stack(list: string, base: string) {
  if (list === "" || list === "system-ui") return base

  return base === "" ? list : `${list}, ${base}`
}

/**
 * Normalize user input into a CSS font-family list. Names are comma separated; quotes, backslashes, angle
 * brackets, and control characters are dropped, and every non-generic name is double-quoted, so the result is
 * always a valid list safe to embed in inline CSS. Normalizing a result returns it unchanged.
 */
export function normalizeFontFamily(value: string) {
  return value
    .split(",")
    .map((name) => name.replace(/["'\\<>\u0000-\u001f\u007f]/gu, "").replace(/\s+/gu, " ").trim())
    .filter((name) => name !== "")
    .map((name) => (genericFamilies.has(name.toLowerCase()) ? name : `"${name}"`))
    .join(", ")
}
