import { createRenderEffect } from "solid-js"

/** The three font roles the interface uses. Each has one CSS variable and one built-in stack beside it. */
export type FontRole = "ui" | "code" | "terminal"

export type FontChoice = Partial<Record<FontRole, string>>

const roleVariables: Record<FontRole, { variable: string; fallback: string }> = {
  ui: { variable: "--font-family-sans", fallback: "--font-family-sans-default" },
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
 * `packages/ui/src/styles/tokens/theme.css`; this component only puts the family the user picked in front of them, so changing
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
      const { variable, fallback } = roleVariables[role]

      if (list === "" || list === "system-ui") root.style.removeProperty(variable)
      else root.style.setProperty(variable, stack(list, baseFamily(fallback)))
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

  const base = baseFamily(roleVariables[role].fallback)

  if (list === "" || list === "system-ui") return base

  return stack(list, base)
}

/** The role's built-in stack, as declared once in `theme.css`. */
export function baseFamily(variable: string) {
  if (typeof document === "undefined") return ""
  const inline = document.documentElement.style.getPropertyValue(variable).trim()

  return inline || getComputedStyle(document.documentElement).getPropertyValue(variable).trim()
}

function stack(list: string, base: string) {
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
