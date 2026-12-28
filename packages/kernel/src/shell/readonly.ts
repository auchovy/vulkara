export * as ShellReadonly from "./readonly.js"

import { ShellScan } from "./scan.js"
import { ShellSelect } from "./select.js"

// PMT ISSUE [261227]: 探索守卫已改为基于进展与预算，只读判定仅保留为命令元数据。
// PMT ISSUE [261225]: judge whether a shell command only observes state so the exploration guard can count it.
const READONLY_COMMANDS = new Set([
  "[",
  "basename",
  "cat",
  "cd",
  "chdir",
  "cmp",
  "column",
  "comm",
  "cut",
  "df",
  "diff",
  "dirname",
  "du",
  "echo",
  "false",
  "file",
  "find",
  "git",
  "grep",
  "head",
  "jq",
  "ls",
  "nl",
  "popd",
  "printf",
  "pwd",
  "pushd",
  "realpath",
  "readlink",
  "rev",
  "rg",
  "sort",
  "stat",
  "tac",
  "tail",
  "test",
  "true",
  "uniq",
  "wc",
  "which",
  "compare-object",
  "convertfrom-csv",
  "convertfrom-json",
  "convertto-csv",
  "convertto-json",
  "format-list",
  "format-table",
  "format-wide",
  "get-childitem",
  "get-command",
  "get-content",
  "get-date",
  "get-filehash",
  "get-help",
  "get-item",
  "get-itemproperty",
  "get-itempropertyvalue",
  "get-location",
  "get-member",
  "get-process",
  "get-service",
  "get-unique",
  "get-variable",
  "group-object",
  "join-path",
  "measure-object",
  "out-string",
  "resolve-path",
  "select-object",
  "select-string",
  "set-location",
  "sort-object",
  "split-path",
  "test-path",
  "where-object",
  "write-host",
  "write-output",
])

const POWERSHELL_ALIASES: Record<string, string> = {
  "?": "where-object",
  cat: "get-content",
  cd: "set-location",
  chdir: "set-location",
  compare: "compare-object",
  diff: "compare-object",
  dir: "get-childitem",
  echo: "write-output",
  fl: "format-list",
  ft: "format-table",
  fw: "format-wide",
  gc: "get-content",
  gci: "get-childitem",
  gcm: "get-command",
  gi: "get-item",
  gl: "get-location",
  gm: "get-member",
  gp: "get-itemproperty",
  gps: "get-process",
  group: "group-object",
  gsv: "get-service",
  gu: "get-unique",
  gv: "get-variable",
  ls: "get-childitem",
  measure: "measure-object",
  pwd: "get-location",
  select: "select-object",
  sl: "set-location",
  sls: "select-string",
  sort: "sort-object",
  type: "get-content",
  where: "where-object",
  write: "write-output",
}

const GIT_READONLY_SUBCOMMANDS = new Set([
  "blame",
  "cat-file",
  "check-attr",
  "check-ignore",
  "count-objects",
  "describe",
  "diff",
  "diff-files",
  "diff-index",
  "diff-tree",
  "for-each-ref",
  "grep",
  "log",
  "ls-files",
  "ls-tree",
  "merge-base",
  "name-rev",
  "range-diff",
  "rev-list",
  "rev-parse",
  "show",
  "show-ref",
  "shortlog",
  "status",
  "verify-commit",
  "verify-tag",
  "whatchanged",
])

const FIND_WRITE_RE = /^-(?:exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)(?:$|=)/

const nameOf = (raw: string) => raw.replace(/^.*[\\/]/, "").replace(/\.exe$/i, "").toLowerCase()

const resolveName = (raw: string, powershell: boolean) => {
  const name = nameOf(raw)
  return powershell ? (POWERSHELL_ALIASES[name] ?? name) : name
}

const gitReadOnly = (args: readonly string[]) => {
  if (
    args.some(
      (word) =>
        word === "-c" || word.startsWith("-c") || word.startsWith("--config-env") || word.startsWith("--output"),
    )
  )
    return false
  let index = 0
  while (index < args.length && args[index].startsWith("-")) {
    const word = args[index]
    index += word === "-C" || word === "--git-dir" || word === "--work-tree" || word === "--namespace" ? 2 : 1
  }
  const subcommand = args[index]
  if (subcommand === undefined || !GIT_READONLY_SUBCOMMANDS.has(subcommand)) return false
  // PMT ISSUE [261225]: --open-files-in-pager and cat-file --filters run external programs, so reject them too.
  return !args
    .slice(index + 1)
    .some(
      (word) =>
        /^--(?:output|ext-diff|textconv|filters|open-files-in-pager)(?:=|$)/.test(word) || /^-O/.test(word),
    )
}

const isReadOnlyCommand = (words: readonly string[], powershell: boolean) => {
  const name = resolveName(words[0] ?? "", powershell)
  if (!READONLY_COMMANDS.has(name)) return false
  const args = words.slice(1)
  switch (name) {
    case "find":
      return !args.some((word) => FIND_WRITE_RE.test(word))
    case "git":
      return gitReadOnly(args)
    case "rg":
      return !args.some((word) => word.startsWith("--pre"))
    case "sort":
      // PMT ISSUE [261225]: GNU long-option abbreviations (--out=FILE) also select --output, so reject any --o prefix.
      return !args.some(
        (word) =>
          word.startsWith("--o") || (!word.startsWith("--") && word.startsWith("-") && word.includes("o")),
      )
    case "uniq": {
      const separator = args.indexOf("--")
      const head = separator === -1 ? args : args.slice(0, separator)
      const tail = separator === -1 ? [] : args.slice(separator + 1)
      return head.filter((word) => !word.startsWith("-")).length + tail.length <= 1
    }
    default:
      return true
  }
}

// PMT ISSUE [261225]: unquoted redirects, variables, command substitutions, and script blocks can hide writes.
const hasShellSyntax = (command: string, powershell: boolean) => {
  let quote: "'" | '"' | undefined
  for (let index = 0; index < command.length; index++) {
    const char = command[index]
    if (quote === "'") {
      if (char === "'") quote = undefined
      continue
    }
    if (quote === '"') {
      if (char === "\\" || (powershell && char === "`")) {
        index++
        continue
      }
      if (char === '"') {
        quote = undefined
        continue
      }
      if (char === "$" || (!powershell && char === "`")) return true
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      continue
    }
    if (char === "\\" || (powershell && char === "`")) {
      index++
      continue
    }
    if (char === "$" || char === "`" || char === ">" || char === "{" || char === "}") return true
    if (char === "&") {
      if (command[index + 1] === "&") index++
      else return true
      continue
    }
    if (char === "<" && command[index + 1] === "(") return true
    if (powershell && char === "-" && command.startsWith("--%", index)) return true
  }
  return false
}

// PMT ISSUE [261225]: any uncertainty returns false; a missed read-only step costs less than a false warning.
export function check(command: string, shell: string): boolean {
  const powershell = ShellSelect.ps(shell)
  const name = ShellSelect.name(shell)
  const scanned = powershell
    ? ShellScan.scanPowerShell(command)
    : ShellScan.scan(command, name === "bash" || name === "zsh" ? name : "posix")
  if (scanned.kind === "opaque" || hasShellSyntax(command, powershell)) return false
  return scanned.commands.length > 0 && scanned.commands.every((item) => isReadOnlyCommand(item.words, powershell))
}
