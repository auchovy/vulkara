import type { ExperimentalConfigUpdateInput } from "@vulkara/client/promise"

export type McpServerConfig = Exclude<NonNullable<ExperimentalConfigUpdateInput["mcp"]>[string], null | undefined>
export type LspServerConfig = Exclude<NonNullable<ExperimentalConfigUpdateInput["lsp"]>[string], null | undefined>

/** One add-extension form's fields. Fields a kind does not use stay untouched in the draft. */
export type ExtensionDraft = {
  readonly name: string
  readonly type: "local" | "remote"
  readonly command: string
  readonly url: string
  readonly extensions: string
}

export const emptyDraft = (): ExtensionDraft => ({
  name: "",
  type: "local",
  command: "",
  url: "",
  extensions: "",
})

const NAME_PATTERN = /^[a-zA-Z0-9_-]+$/

export type ExtensionFieldError =
  | "settings.extensions.form.name.required"
  | "settings.extensions.form.name.invalid"
  | "settings.extensions.form.name.taken"
  | "settings.extensions.form.command.required"
  | "settings.extensions.form.command.url"
  | "settings.extensions.form.url.required"
  | "settings.extensions.form.url.invalid"

export function nameError(draft: ExtensionDraft, taken: readonly string[]): ExtensionFieldError | undefined {
  const value = draft.name.trim()

  if (!value) return "settings.extensions.form.name.required"

  if (!NAME_PATTERN.test(value)) return "settings.extensions.form.name.invalid"

  if (taken.includes(value)) return "settings.extensions.form.name.taken"

  return undefined
}

export function commandError(draft: ExtensionDraft): ExtensionFieldError | undefined {
  return parseCommand(draft.command).at(0)?.trim() ? undefined : "settings.extensions.form.command.required"
}

/** A URL is a remote endpoint; catching it here keeps it from being spawned as an executable name. */
export function mcpCommandError(draft: ExtensionDraft): ExtensionFieldError | undefined {
  const executable = parseCommand(draft.command).at(0)?.trim()

  if (!executable) return "settings.extensions.form.command.required"

  const protocol = URL.canParse(executable) ? new URL(executable).protocol : undefined

  return protocol === "http:" || protocol === "https:" ? "settings.extensions.form.command.url" : undefined
}

export function urlError(draft: ExtensionDraft): ExtensionFieldError | undefined {
  const value = draft.url.trim()

  if (!value) return "settings.extensions.form.url.required"

  if (!URL.canParse(value)) return "settings.extensions.form.url.invalid"

  const protocol = new URL(value).protocol

  return protocol === "http:" || protocol === "https:" ? undefined : "settings.extensions.form.url.invalid"
}

/**
 * Splits a command line into argv. Quotes group arguments; a backslash only escapes whitespace, quotes, or itself, so
 * Windows paths like `C:\Program Files` survive intact outside quotes. The server configuration stores the command as
 * an argument list, not as a shell string.
 */
export function parseCommand(input: string) {
  const tokens: string[] = []
  let token = ""
  let started = false
  let quote: "'" | '"' | undefined

  const push = () => {
    if (!started) return
    tokens.push(token)
    token = ""
    started = false
  }

  for (let index = 0; index < input.length; index++) {
    const char = input[index]

    if (char === undefined) continue

    if (quote === "'") {
      started = true

      if (char === "'") quote = undefined
      else token += char

      continue
    }

    if (char === "\\") {
      const next = input[index + 1]
      const escapable = quote === '"' ? next === '"' || next === "\\" : next !== undefined && /[\s"'\\]/.test(next)

      if (escapable && next !== undefined) {
        token += next
        started = true
        index++
        continue
      }

      token += char
      started = true
      continue
    }

    if (quote === '"') {
      started = true

      if (char === '"') quote = undefined
      else token += char

      continue
    }

    if (char === "'" || char === '"') {
      quote = char
      started = true
      continue
    }

    if (char === " " || char === "\t" || char === "\n" || char === "\r") {
      push()
      continue
    }

    token += char
    started = true
  }

  push()

  return tokens
}

/** Normalizes comma- or space-separated extensions to the leading-dot form the config stores. */
export function parseExtensions(input: string) {
  const extensions = input
    .split(/[\s,]+/)
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value) => {
      const extension = value.startsWith("*.") ? value.slice(1) : value

      return extension.startsWith(".") ? extension : `.${extension}`
    })

  return extensions.length > 0 ? [...new Set(extensions)] : undefined
}

/** Renders argv back into the command line the form edits. */
const quoteArgument = (value: string) =>
  value === "" || /[\s"'\\]/.test(value)
    ? `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
    : value

const commandLine = (command: readonly string[]) => command.map(quoteArgument).join(" ")

export function mcpDraft(name: string, config: McpServerConfig): ExtensionDraft {
  if (config.type === "remote") return { ...emptyDraft(), name, type: "remote", url: config.url }

  return { ...emptyDraft(), name, type: "local", command: commandLine(config.command) }
}

export function lspDraft(name: string, config?: LspServerConfig): ExtensionDraft {
  return {
    ...emptyDraft(),
    name,
    command: config ? commandLine(config.command) : "",
    extensions: (config?.extensions ?? []).join(", "),
  }
}

const SHARED_MCP_FIELDS = ["disabled", "codemode", "timeout", "protocol", "pool"] as const

const pick = <T extends object, K extends keyof T>(value: T, keys: readonly K[]) =>
  Object.fromEntries(keys.flatMap((key) => (value[key] === undefined ? [] : [[key, value[key]]]))) as Pick<T, K>

export function mcpConfig(draft: ExtensionDraft, existing?: McpServerConfig): McpServerConfig {
  if (draft.type === "remote") {
    const preserved =
      existing === undefined ? undefined : existing.type === "remote" ? existing : pick(existing, SHARED_MCP_FIELDS)

    return { ...preserved, type: "remote", url: draft.url.trim() }
  }

  const preserved =
    existing === undefined ? undefined : existing.type === "local" ? existing : pick(existing, SHARED_MCP_FIELDS)

  return { ...preserved, type: "local", command: parseCommand(draft.command) }
}

export function lspConfig(draft: ExtensionDraft, existing?: LspServerConfig): LspServerConfig {
  // Dropping the old extensions lets clearing the field remove them instead of keeping the stale list.
  const rest = { ...existing }
  delete rest.extensions
  const command = parseCommand(draft.command)
  const extensions = parseExtensions(draft.extensions)

  if (extensions === undefined) return { ...rest, command }

  return { ...rest, command, extensions }
}
