import { expect, test } from "bun:test"
import path from "node:path"
import { nsisPathCases } from "./nsis-path-cases"

// PATH 宏只能在 Windows 上读取真实注册表，但宏本身是一段确定性的字符串逻辑。
// 这里解析 installer.nsh 的实际宏源码，在测试里执行同一份语句，macOS/Linux 也能验证追加与移除。
type RegistryValue = { readonly type: "REG_SZ" | "REG_EXPAND_SZ"; readonly data: string }

type Condition = { readonly left: string; readonly operator: "==" | "!="; readonly right: string }

type Statement =
  | { readonly kind: "read"; readonly target: string; readonly hive: string; readonly key: string; readonly name: string }
  | {
      readonly kind: "writeExpand"
      readonly hive: string
      readonly key: string
      readonly name: string
      readonly value: string
    }
  | { readonly kind: "delete"; readonly hive: string; readonly key: string; readonly name: string }
  | {
      readonly kind: "strcpy"
      readonly target: string
      readonly source: string
      readonly length?: string
      readonly offset?: string
    }
  | {
      readonly kind: "condition"
      readonly branches: Array<{ readonly condition: Condition; readonly body: Statement[] }>
      readonly elseBody: Statement[]
    }
  | { readonly kind: "loop"; readonly body: Statement[] }
  | { readonly kind: "exitLoop" }

type Context = {
  readonly variables: Map<string, string>
  readonly defines: Map<string, string>
}

function directive(line: string) {
  const match = line.match(/^\$\{(\w+)\}\s*(.*)$/)

  return match ? { name: match[1], rest: match[2] } : undefined
}

function tokenize(line: string) {
  const tokens: string[] = []
  let current = ""
  let quote = false

  for (const char of line) {
    if (char === '"') {
      quote = !quote
      current += char
    } else if (/\s/.test(char) && !quote) {
      if (current) tokens.push(current)

      current = ""
    } else {
      current += char
    }
  }

  if (current) tokens.push(current)

  return tokens
}

function parseCondition(text: string, invert: boolean): Condition {
  const match = text.match(/^(\S+)\s*(==|!=)\s*(.+)$/)

  if (!match) throw new Error(`unsupported NSIS condition: ${text}`)

  const operator = (match[2] === "==") !== invert ? "==" : "!="

  return { left: match[1], operator, right: match[3].trim() }
}

function parseStatement(line: string): Statement {
  const tokens = tokenize(line)

  if (tokens[0] === "ReadRegStr") {
    return { kind: "read", target: tokens[1]!, hive: tokens[2]!, key: tokens[3]!, name: tokens[4]! }
  }

  if (tokens[0] === "WriteRegExpandStr") {
    return { kind: "writeExpand", hive: tokens[1]!, key: tokens[2]!, name: tokens[3]!, value: tokens[4]! }
  }

  if (tokens[0] === "DeleteRegValue") {
    return { kind: "delete", hive: tokens[1]!, key: tokens[2]!, name: tokens[3]! }
  }

  if (tokens[0] === "StrCpy") {
    const target = tokens[1]!
    const source = tokens[2]!
    const length = tokens[3]
    const offset = tokens[4]

    if (length === undefined) return { kind: "strcpy", target, source }

    if (offset === undefined) return { kind: "strcpy", target, source, length }

    return { kind: "strcpy", target, source, length, offset }
  }

  throw new Error(`unsupported NSIS statement: ${line}`)
}

function parseBlock(lines: string[], start: number, stops: ReadonlySet<string>) {
  const nodes: Statement[] = []
  let index = start

  while (index < lines.length) {
    const line = lines[index]!
    const head = directive(line)

    if (head && stops.has(head.name)) return { nodes, next: index, stop: head.name }

    if (head?.name === "If" || head?.name === "IfNot") {
      const branches: Array<{ condition: Condition; body: Statement[] }> = []
      let condition = parseCondition(head.rest, head.name === "IfNot")
      let parsed = parseBlock(lines, index + 1, new Set(["ElseIf", "Else", "EndIf"]))
      branches.push({ condition, body: parsed.nodes })

      while (parsed.stop === "ElseIf") {
        const nextHead = directive(lines[parsed.next]!)

        if (nextHead?.name !== "ElseIf") throw new Error("malformed ElseIf")

        condition = parseCondition(nextHead.rest, false)
        parsed = parseBlock(lines, parsed.next + 1, new Set(["ElseIf", "Else", "EndIf"]))
        branches.push({ condition, body: parsed.nodes })
      }

      const elseBody: Statement[] = []

      if (parsed.stop === "Else") {
        const elseParsed = parseBlock(lines, parsed.next + 1, new Set(["EndIf"]))
        elseBody.push(...elseParsed.nodes)
        parsed = elseParsed
      }

      if (parsed.stop !== "EndIf") throw new Error("unterminated If")

      nodes.push({ kind: "condition", branches, elseBody })
      index = parsed.next + 1
      continue
    }

    if (head?.name === "Do") {
      const parsed = parseBlock(lines, index + 1, new Set(["Loop"]))

      if (parsed.stop !== "Loop") throw new Error("unterminated Do")

      nodes.push({ kind: "loop", body: parsed.nodes })
      index = parsed.next + 1
      continue
    }

    if (head?.name === "ExitDo") {
      nodes.push({ kind: "exitLoop" })
      index++
      continue
    }

    if (head) throw new Error(`unsupported NSIS directive: ${head.name}`)

    nodes.push(parseStatement(line))
    index++
  }

  return { nodes, next: index, stop: undefined }
}

function macroNodes(source: string, name: string) {
  const match = source.match(new RegExp(`!macro\\s+${name}\\s+\\w+\\s*\\n([\\s\\S]*?)!macroend`))

  if (!match) throw new Error(`missing NSIS macro: ${name}`)

  const lines = match[1]!
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith(";"))

  return parseBlock(lines, 0, new Set()).nodes
}

function expand(token: string, context: Context) {
  const raw = token.startsWith('"') && token.endsWith('"') ? token.slice(1, -1) : token

  return raw.replace(/\$\{(\w+)\}|\$([A-Za-z0-9_]+)/g, (_, define: string | undefined, variable: string | undefined) => {
    if (define !== undefined) {
      const value = context.defines.get(define)

      if (value === undefined) throw new Error(`unknown NSIS define: \${${define}}`)

      return value
    }

    return context.variables.get(variable!) ?? ""
  })
}

function registryKey(hive: string, key: string, name: string, context: Context) {
  return `${expand(hive, context)}\\${expand(key, context)}\\${expand(name, context)}`
}

function compare(left: string, right: string) {
  return left.toLowerCase() === right.toLowerCase()
}

function execute(
  nodes: Statement[],
  context: Context,
  registry: Map<string, RegistryValue>,
  loopGuard = { count: 0 },
): boolean {
  for (const node of nodes) {
    if (node.kind === "exitLoop") return true

    if (node.kind === "loop") {
      while (true) {
        loopGuard.count++

        if (loopGuard.count > 10_000) throw new Error("NSIS loop did not terminate")

        if (execute(node.body, context, registry, loopGuard)) break
      }

      continue
    }

    if (node.kind === "condition") {
      const branch = node.branches.find((item) => {
        const equal = compare(expand(item.condition.left, context), expand(item.condition.right, context))

        return item.condition.operator === "==" ? equal : !equal
      })

      if (execute(branch?.body ?? node.elseBody, context, registry, loopGuard)) return true

      continue
    }

    if (node.kind === "read") {
      const value = registry.get(registryKey(node.hive, node.key, node.name, context))?.data ?? ""

      context.variables.set(node.target.replace(/^\$/, ""), value)
      continue
    }

    if (node.kind === "writeExpand") {
      const key = registryKey(node.hive, node.key, node.name, context)
      registry.set(key, { type: "REG_EXPAND_SZ", data: expand(node.value, context) })

      continue
    }

    if (node.kind === "delete") {
      registry.delete(registryKey(node.hive, node.key, node.name, context))
      continue
    }

    const source = expand(node.source, context)
    const length = node.length === undefined ? undefined : Number(expand(node.length, context))
    const offset = node.offset === undefined ? undefined : Number(expand(node.offset, context))
    let value = source

    if (length !== undefined) {
      const start = offset === undefined ? 0 : offset < 0 ? source.length + offset : offset
      value = source.slice(Math.max(0, start), Math.max(0, start) + Math.max(0, length))
    }

    context.variables.set(node.target.replace(/^\$/, ""), value)
  }

  return false
}

test("NSIS PATH macros preserve entries, variables and REG_EXPAND_SZ on any platform", async () => {
  const source = await Bun.file(path.join(import.meta.dirname, "..", "resources", "windows", "installer.nsh")).text()
  const add = macroNodes(source, "vulkaraAddPath")
  const remove = macroNodes(source, "vulkaraRemovePath")
  const install = "C:\\Users\\tester\\AppData\\Local\\Programs\\Vulkara"

  const baseDefines = new Map([
    ["VULKARA_ENV_REGISTRY_KEY", "Software\\VulkaraInstallerTest\\Environment"],
    ["NSIS_MAX_STRLEN", "1024"],
  ])

  const contextFor = (dir: string): Context => ({
    variables: new Map(),
    defines: new Map(baseDefines).set("DIR", dir),
  })

  for (const item of nsisPathCases(install)) {
    const registry = new Map<string, RegistryValue>()
    const key = `HKCU\\Software\\VulkaraInstallerTest\\Environment\\Path`

    if (item.initial !== undefined) registry.set(key, { type: item.type ?? "REG_SZ", data: item.initial })

    execute(add, contextFor(install), registry)
    expect(registry.get(key), item.name).toEqual({ type: "REG_EXPAND_SZ", data: item.after })

    execute(add, contextFor(install), registry)
    expect(registry.get(key), item.name).toEqual({ type: "REG_EXPAND_SZ", data: item.after })

    execute(remove, contextFor(install), registry)
    expect(registry.get(key), item.name).toEqual(
      item.removed === undefined ? undefined : { type: "REG_EXPAND_SZ", data: item.removed },
    )
  }
})
