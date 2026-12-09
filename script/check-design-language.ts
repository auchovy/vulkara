#!/usr/bin/env bun
// Guards docs/design-language.md. Every rule here is a repeated mistake that was
// already cleaned up once by hand; the check exists so it does not come back.
//
// Usage:
//   bun script/check-design-language.ts            check the whole client
//   bun script/check-design-language.ts --changed  check files this branch touched
//
// Every rule is `error`: the repository is clean for all of them.
import { $ } from "bun"
import { relative } from "node:path"

type Severity = "error" | "warn"
type Finding = { file: string; line: number; rule: string; message: string }
type Rule = {
  id: string
  severity: Severity
  scope: "css" | "tsx"
  test: (line: string) => string | undefined
}

const root = (await $`git rev-parse --show-toplevel`.text()).trim()
process.chdir(root)

// Layout spacing is the 4px grid. 1px and 2px stay because hairlines and icon
// nudges are real; 0.5px rounds through `Number` as 0 and is allowed below.
const onGrid = (value: number) =>
  value === 0 || value === 1 || value === 2 || value === 6 || value === 10 || value % 4 === 0
const FONT_SIZE = new Set(["11", "12", "13", "14", "15", "16", "18", "20", "24", "30"])
const LINE_HEIGHT = new Set(["14", "16", "18", "20", "22", "24", "28"])
// Local stacking inside one component is relative to its own context, so small
// literals are fine. Everything that has to beat another component reads a layer.
const LOCAL_Z = new Set(["-1", "0", "1", "2", "3"])

// A plain circle is `--radius-pill`; only the glow orb reads as a percentage.
const RADIUS_OK = ["packages/ui/src/feedback/glow-orb/glow-orb.css"]
const TONE_OK = ["packages/ui/src/styles/patterns/semantic-tone.css"]

// Decorative colour is the only sanctioned use of the raw palette: category
// tones, the quote highlight, the glow orb, and the token files themselves.
const PALETTE_OK = [
  "packages/ui/src/styles/theme.css",
  "packages/ui/src/styles/tokens/",
  "packages/app/src/knowledge/knowledge.css",
  "packages/app/src/session/composer/session-status.css",
  "packages/session-ui/src/components/quote-highlight.css",
  "packages/ui/src/feedback/glow-orb/glow-orb.css",
]

const rules: Rule[] = [
  {
    id: "radius-literal",
    severity: "error",
    scope: "css",
    test: (line) => {
      const match = /border-radius:\s*([^;]+);/.exec(line)
      if (!match) return
      const value = match[1].trim()
      if (value.startsWith("var(") || value === "inherit" || value.startsWith("calc(")) return
      // Shorthands like `0 4px 4px 0` are fine as long as every radius is a token step.
      const parts = value.split(/\s+/)
      const literal = parts.filter((part) => part !== "0" && !part.startsWith("var("))
      if (literal.length === 0) return
      const steps = new Set(["4", "6", "8", "12", "24", "999"])
      const bad = literal.filter((part) => !steps.has(part.replace("px", "")))
      if (bad.length === 0) return
      return `border-radius must use var(--radius-*), got ${value}`
    },
  },
  {
    id: "font-size-literal",
    severity: "error",
    scope: "css",
    test: (line) => {
      const match = /font-size:\s*([0-9.]+)px/.exec(line)
      if (!match) return
      const value = match[1]
      if (FONT_SIZE.has(value)) return
      return `font-size ${value}px is off the type scale (${[...FONT_SIZE].join("/")})`
    },
  },
  {
    id: "line-height-literal",
    severity: "error",
    scope: "css",
    test: (line) => {
      const match = /line-height:\s*([0-9.]+)px/.exec(line)
      if (!match) return
      const value = match[1]
      if (LINE_HEIGHT.has(value)) return
      return `line-height ${value}px is off the scale (${[...LINE_HEIGHT].join("/")})`
    },
  },
  {
    id: "spacing-literal",
    severity: "error",
    scope: "css",
    test: (line) => {
      const match = /^(?:padding|margin|gap)(?:-[a-z]+)?:\s*(.+);/.exec(line.trim())
      if (!match) return
      const values = match[1].match(/(?<![\w.-])([0-9]+)px/g)
      if (!values) return
      const bad = values.map((value) => Number(value.replace("px", ""))).filter((value) => !onGrid(value))
      if (bad.length === 0) return
      return `spacing ${[...new Set(bad)].map((value) => `${value}px`).join(", ")} is off the 4px scale`
    },
  },
  {
    id: "tone-per-value",
    severity: "error",
    scope: "css",
    test: (line) => {
      // A component reads `[data-tone]` and the `--tone-*` roles; only the pattern
      // file names a tone value, so the set is defined exactly once.
      const match = /\[data-tone="(?:critical|danger|warning|success|info)"\]/.exec(line)
      if (!match) return
      return "read [data-tone] and var(--tone-*), do not name a tone value in a component"
    },
  },
  {
    id: "palette-direct",
    severity: "error",
    scope: "css",
    test: (line) => {
      const match = /var\(--v2-(red|amber|green|blue|yellow|cyan)-[0-9]+\).*/.exec(line)
      if (!match) return
      return `use a semantic token, not var(--v2-${match[1]}-*)`
    },
  },
  {
    id: "z-index-literal",
    severity: "error",
    scope: "css",
    test: (line) => {
      const match = /z-index:\s*(-?[0-9]+);/.exec(line)
      if (!match) return
      if (LOCAL_Z.has(match[1])) return
      return `z-index ${match[1]} should be var(--layer-*)`
    },
  },
  {
    id: "tailwind-typography",
    severity: "error",
    scope: "tsx",
    test: (line) => {
      const match = /\b(?:text|leading)-\[([0-9.]+)px\]/.exec(line)
      if (!match) return
      const value = match[1]
      if (match[0].startsWith("leading") ? LINE_HEIGHT.has(value) : FONT_SIZE.has(value)) return
      return `${match[0]} bypasses the type scale`
    },
  },
]

const changed = process.argv.includes("--changed")
const files = changed ? await changedFiles() : await trackedFiles()
const findings: Finding[] = []

for (const file of files) {
  const scope = file.endsWith(".css") ? "css" : "tsx"
  const source = await Bun.file(file).text()
  const lines = source.split("\n")

  lines.forEach((line, index) => {
    for (const rule of rules) {
      if (rule.scope !== scope) continue
      if (rule.id === "palette-direct" && PALETTE_OK.some((allowed) => file.startsWith(allowed))) continue
      if (rule.id === "radius-literal" && RADIUS_OK.some((allowed) => file.startsWith(allowed))) continue
      if (rule.id === "tone-per-value" && TONE_OK.some((allowed) => file.startsWith(allowed))) continue
      const message = rule.test(line)
      if (message) findings.push({ file, line: index + 1, rule: rule.id, message })
    }
  })
}

const errors = findings.filter((finding) => rules.find((rule) => rule.id === finding.rule)?.severity === "error")
const warnings = findings.filter((finding) => rules.find((rule) => rule.id === finding.rule)?.severity === "warn")

for (const finding of [...errors, ...warnings]) {
  const severity = errors.includes(finding) ? "error" : "warn"
  console.log(`${finding.file}:${finding.line}  ${severity}  ${finding.rule}  ${finding.message}`)
}

const scope = changed ? "changed files" : `${files.length} source files`
console.log(`design: ${errors.length} error(s), ${warnings.length} warning(s) across ${scope}`)
process.exit(errors.length > 0 ? 1 : 0)

async function trackedFiles() {
  const output = await $`git ls-files --cached --others --exclude-standard`.text()
  return output
    .split("\n")
    .filter((file) => isClientSource(file))
}

async function changedFiles() {
  const base = await resolveBase()
  const tracked = (await $`git diff --name-only -M100% --diff-filter=ACM ${base}`.text()).split("\n")
  const untracked = (await $`git ls-files --others --exclude-standard`.text()).split("\n")
  return [...new Set([...tracked, ...untracked])].filter((file) => isClientSource(file))
}

function isClientSource(file: string) {
  if (!/\.(css|tsx)$/.test(file)) return false
  if (file.endsWith(".stories.tsx")) return false
  if (file.startsWith("packages/web/")) return false
  return ["packages/ui/", "packages/app/", "packages/session-ui/", "packages/gui-plugins/", "packages/desktop/"].some(
    (prefix) => file.startsWith(prefix),
  )
}

async function resolveBase() {
  if (process.argv.includes("--changed")) {
    const explicit = process.argv.find((argument) => argument.startsWith("--base="))
    if (explicit) return (await $`git rev-parse ${explicit.slice("--base=".length)}`.text()).trim()
  }
  const refs = ["origin/master", "master"]
  const found = await Promise.all(
    refs.map(async (ref) => (await $`git rev-parse --verify --quiet ${ref}`.nothrow().quiet()).exitCode === 0),
  )
  const ref = refs.find((_, index) => found[index])
  if (!ref) throw new Error("design: no base ref found; pass --base=<ref>")
  return (await $`git merge-base HEAD ${ref}`.text()).trim()
}
