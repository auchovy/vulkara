// 安装器宏只能在 Windows 上读取真实注册表与执行 NSIS，但宏本身是一段确定性的逻辑。
// 这里解析 installer.nsh 的实际宏源码，模拟 NSIS 变量（含 NSIS_MAX_STRLEN 截断）、
// LogicLib 条件与 System::Call 使用的内存缓冲区，macOS/Linux 也能验证宏的行为。
export type RegistryValue = { readonly type: "REG_SZ" | "REG_EXPAND_SZ"; readonly data: string }

export type Registry = {
  readonly keys: Set<string>
  readonly values: Map<string, RegistryValue>
}

export type Memory = {
  readonly allocations: Map<number, Uint8Array>
  next: number
}

export type Context = {
  readonly variables: Map<string, string>
  readonly defines: Map<string, string>
  readonly stack: string[]
  readonly memory: Memory
  readonly handles: Map<number, string>
  nextHandle: number
}

export type Runtime = {
  readonly context: Context
  readonly registry: Registry
  readonly files: Set<string>
}

type ConditionTest =
  | { readonly kind: "compare"; readonly left: string; readonly operator: "==" | "!="; readonly right: string }
  | { readonly kind: "exists"; readonly path: string; readonly negate: boolean }

type Condition = ReadonlyArray<{ readonly connector: "and" | "or"; readonly test: ConditionTest }>

type Statement =
  | { readonly kind: "read"; readonly target: string; readonly hive: string; readonly key: string; readonly name: string }
  | { readonly kind: "writeReg"; readonly hive: string; readonly key: string; readonly name: string; readonly value: string }
  | {
      readonly kind: "writeExpand"
      readonly hive: string
      readonly key: string
      readonly name: string
      readonly value: string
    }
  | { readonly kind: "delete"; readonly hive: string; readonly key: string; readonly name: string }
  | { readonly kind: "enumRegValue"; readonly target: string; readonly hive: string; readonly key: string; readonly index: string }
  | { readonly kind: "clearErrors" }
  | {
      readonly kind: "strcpy"
      readonly target: string
      readonly source: string
      readonly length?: string
      readonly offset?: string
    }
  | { readonly kind: "strlen"; readonly target: string; readonly source: string }
  | { readonly kind: "intop"; readonly target: string; readonly left: string; readonly operator: string; readonly right: string }
  | { readonly kind: "pop"; readonly target: string }
  | { readonly kind: "alloc"; readonly size: string }
  | { readonly kind: "free"; readonly address: string }
  | { readonly kind: "systemCall"; readonly call: string }
  | {
      readonly kind: "condition"
      readonly branches: Array<{ readonly condition: Condition; readonly body: Statement[] }>
      readonly elseBody: Statement[]
    }
  | { readonly kind: "loop"; readonly body: Statement[] }
  | { readonly kind: "exitLoop" }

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

function parseCondition(text: string, invert: boolean): ConditionTest {
  const exists = text.startsWith("${FileExists}")

  if (exists) {
    return { kind: "exists", path: text.slice("${FileExists}".length).trim(), negate: invert }
  }

  const match = text.match(/^(\S+)\s*(==|!=)\s*(.+)$/)

  if (!match) throw new Error(`unsupported NSIS condition: ${text}`)

  const operator = (match[2] === "==") !== invert ? "==" : "!="

  return { kind: "compare", left: match[1], operator, right: match[3].trim() }
}

function systemCallText(line: string) {
  const rest = line.slice("System::Call".length).trim()
  const quote = rest[0]

  if (quote !== "'" && quote !== '"' && quote !== "`") return rest

  if (!rest.endsWith(quote)) throw new Error(`unterminated System::Call: ${line}`)

  return rest.slice(1, -1)
}

function parseStatement(line: string): Statement {
  if (line.startsWith("System::Call")) return { kind: "systemCall", call: systemCallText(line) }

  const tokens = tokenize(line)

  if (tokens[0] === "ReadRegStr") {
    return { kind: "read", target: tokens[1]!, hive: tokens[2]!, key: tokens[3]!, name: tokens[4]! }
  }

  if (tokens[0] === "WriteRegStr") {
    return { kind: "writeReg", hive: tokens[1]!, key: tokens[2]!, name: tokens[3]!, value: tokens[4]! }
  }

  if (tokens[0] === "WriteRegExpandStr") {
    return { kind: "writeExpand", hive: tokens[1]!, key: tokens[2]!, name: tokens[3]!, value: tokens[4]! }
  }

  if (tokens[0] === "DeleteRegValue") {
    return { kind: "delete", hive: tokens[1]!, key: tokens[2]!, name: tokens[3]! }
  }

  if (tokens[0] === "EnumRegValue") {
    return { kind: "enumRegValue", target: tokens[1]!, hive: tokens[2]!, key: tokens[3]!, index: tokens[4]! }
  }

  if (tokens[0] === "ClearErrors") return { kind: "clearErrors" }

  if (tokens[0] === "StrLen") {
    return { kind: "strlen", target: tokens[1]!, source: tokens[2]! }
  }

  if (tokens[0] === "IntOp") {
    return { kind: "intop", target: tokens[1]!, left: tokens[2]!, operator: tokens[3]!, right: tokens[4]! }
  }

  if (tokens[0] === "Pop") return { kind: "pop", target: tokens[1]! }

  if (tokens[0] === "System::Alloc") return { kind: "alloc", size: tokens[1]! }

  if (tokens[0] === "System::Free") return { kind: "free", address: tokens[1]! }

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

function parseConditionChain(lines: string[], index: number, text: string, invert: boolean) {
  const condition: Array<{ connector: "and" | "or"; test: ConditionTest }> = [
    { connector: "and", test: parseCondition(text, invert) },
  ]

  let cursor = index + 1

  while (cursor < lines.length) {
    const head = directive(lines[cursor]!)

    if (
      head?.name !== "OrIf" &&
      head?.name !== "OrIfNot" &&
      head?.name !== "AndIf" &&
      head?.name !== "AndIfNot"
    )
      break

    condition.push({
      connector: head.name.startsWith("Or") ? "or" : "and",
      test: parseCondition(head.rest, head.name.endsWith("Not")),
    })
    cursor++
  }

  return { condition, next: cursor }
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
      let chain = parseConditionChain(lines, index, head.rest, head.name === "IfNot")
      let parsed = parseBlock(lines, chain.next, new Set(["ElseIf", "ElseIfNot", "Else", "EndIf"]))
      branches.push({ condition: chain.condition, body: parsed.nodes })

      while (parsed.stop === "ElseIf" || parsed.stop === "ElseIfNot") {
        const nextHead = directive(lines[parsed.next]!)

        if (nextHead?.name !== "ElseIf" && nextHead?.name !== "ElseIfNot") throw new Error("malformed ElseIf")

        chain = parseConditionChain(lines, parsed.next, nextHead.rest, nextHead.name === "ElseIfNot")
        parsed = parseBlock(lines, chain.next, new Set(["ElseIf", "ElseIfNot", "Else", "EndIf"]))
        branches.push({ condition: chain.condition, body: parsed.nodes })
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

export function macroNodes(source: string, name: string) {
  const match = source.match(new RegExp(`!macro\\s+${name}(?:\\s+\\w+)?\\s*\\n([\\s\\S]*?)!macroend`))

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

function maxStringLength(context: Context) {
  return Number(context.defines.get("NSIS_MAX_STRLEN") ?? "1024") - 1
}

function variableName(target: string) {
  return target.replace(/^\$/, "")
}

function setVariable(context: Context, target: string, value: string) {
  // 真实 NSIS 的字符串变量最多保存 NSIS_MAX_STRLEN-1 个字符，超出部分会被截断。
  context.variables.set(variableName(target), value.slice(0, maxStringLength(context)))
}

// System::Call 的寄存器写法：r0-r9 对应 $0-$9，R0-R9（及 r10-r19）对应 $R0-$R9。
function systemRegister(name: string) {
  const lower = name.match(/^r(\d+)$/)

  if (lower) {
    const index = Number(lower[1])

    if (index < 10) return String(index)

    if (index < 20) return `R${index - 10}`
  }

  if (/^R[0-9]$/.test(name)) return name

  throw new Error(`unsupported System register: ${name}`)
}

function numberFrom(token: string, context: Context) {
  const value = Number(expand(token, context).trim())

  if (!Number.isFinite(value)) throw new Error(`not a number: ${token}`)

  return Math.trunc(value)
}

function addAllocation(memory: Memory, bytes: Uint8Array) {
  const address = memory.next

  memory.next += Math.max(bytes.length, 1) + 16
  memory.allocations.set(address, bytes)

  return address
}

function allocate(context: Context, size: number) {
  if (!Number.isInteger(size) || size < 0) throw new Error(`invalid allocation size: ${size}`)

  return addAllocation(context.memory, new Uint8Array(size))
}

function allocationAt(memory: Memory, address: number, length: number) {
  for (const [base, bytes] of memory.allocations) {
    if (address >= base && address + length <= base + bytes.length) {
      return { bytes, offset: address - base }
    }
  }

  throw new Error(`memory access out of bounds: ${address} (+${length})`)
}

function readBytes(memory: Memory, address: number, length: number) {
  const { bytes, offset } = allocationAt(memory, address, length)

  return bytes.slice(offset, offset + length)
}

function writeBytes(memory: Memory, address: number, data: Uint8Array) {
  const { bytes, offset } = allocationAt(memory, address, data.length)

  bytes.set(data, offset)
}

function readU16(memory: Memory, address: number) {
  const bytes = readBytes(memory, address, 2)

  return bytes[0]! | (bytes[1]! << 8)
}

function writeU16(memory: Memory, address: number, value: number) {
  writeBytes(memory, address, new Uint8Array([value & 0xff, (value >>> 8) & 0xff]))
}

function readU32(memory: Memory, address: number) {
  const bytes = readBytes(memory, address, 4)

  return (bytes[0]! | (bytes[1]! << 8) | (bytes[2]! << 16) | (bytes[3]! << 24)) >>> 0
}

function writeU32(memory: Memory, address: number, value: number) {
  writeBytes(memory, address, new Uint8Array([value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff]))
}

function readUtf16(memory: Memory, address: number) {
  let value = ""
  let cursor = address
  let found = false

  while (true) {
    if (!found) {
      for (const [base, bytes] of memory.allocations) {
        if (address >= base && address < base + bytes.length) {
          found = true
          break
        }
      }

      if (!found) throw new Error(`string pointer out of bounds: ${address}`)
    }

    const char = readU16(memory, cursor)

    if (char === 0) return value

    value += String.fromCharCode(char)
    cursor += 2
  }
}

function writeUtf16(memory: Memory, address: number, value: string) {
  const bytes = new Uint8Array((value.length + 1) * 2)

  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)

    bytes[index * 2] = code & 0xff
    bytes[index * 2 + 1] = (code >>> 8) & 0xff
  }

  writeBytes(memory, address, bytes)
}

function decodeUtf16(bytes: Uint8Array) {
  let value = ""

  for (let index = 0; index < bytes.length; index += 2) {
    value += String.fromCharCode(bytes[index]! | (bytes[index + 1]! << 8))
  }

  return value
}

function registryKey(hive: string, key: string, name: string, context: Context) {
  return `${expand(hive, context)}\\${expand(key, context)}\\${expand(name, context)}`
}

function registryPath(hive: string, key: string, context: Context) {
  return `${expand(hive, context)}\\${expand(key, context)}`
}

function compare(left: string, right: string) {
  return left.toLowerCase() === right.toLowerCase()
}

type SystemParam = {
  readonly type: string
  readonly pointer: boolean
  readonly source: string | undefined
  readonly destination: string | undefined
}

type BoundParam =
  | { readonly kind: "string"; readonly value: string }
  | { readonly kind: "value"; readonly value: number }
  | { readonly kind: "pointer"; readonly valueType: string; readonly address: number; readonly destination: string | undefined }

function splitSystemArgs(text: string) {
  const args: string[] = []
  let current = ""
  let quote: string | undefined

  for (const char of text) {
    if (quote !== undefined) {
      current += char

      if (char === quote) quote = undefined

      continue
    }

    if (char === '"' || char === "'" || char === "`") {
      quote = char
      current += char
    } else if (char === ",") {
      args.push(current.trim())
      current = ""
    } else {
      current += char
    }
  }

  if (current.trim()) args.push(current.trim())

  return args
}

function parseSystemParam(text: string): SystemParam {
  let rest = text.trim()
  const pointer = rest.startsWith("*")

  if (pointer) rest = rest.slice(1)

  const type = rest[0]

  if (!type) throw new Error(`empty System param: ${text}`)

  rest = rest.slice(1).trimStart()

  let source: string | undefined

  if (rest.startsWith(".")) {
    rest = rest.slice(1)
  } else if (rest.startsWith('"') || rest.startsWith("'") || rest.startsWith("`")) {
    const quote = rest[0]!
    const end = rest.indexOf(quote, 1)

    if (end < 0) throw new Error(`unterminated System string: ${text}`)

    source = rest.slice(0, end + 1)
    rest = rest.slice(end + 1)
  } else if (rest.length > 0) {
    const match = rest.match(/^(\S+)(.*)$/)

    source = match![1]
    rest = match![2]
  }

  const destination = rest.trim() || undefined

  return { type, pointer, source, destination }
}

function parseSystemCall(text: string) {
  const open = text.indexOf("(")

  if (open < 0) {
    const match = text.match(/^([\w:]+)(?:\s+(.*))?$/)

    if (!match) throw new Error(`malformed System::Call: ${text}`)

    return { name: match[1]!.toLowerCase(), params: [], returnParam: undefined }
  }

  let depth = 0
  let quote: string | undefined
  let close = -1

  for (let index = open; index < text.length; index++) {
    const char = text[index]!

    if (quote !== undefined) {
      if (char === quote) quote = undefined

      continue
    }

    if (char === '"' || char === "'" || char === "`") {
      quote = char
    } else if (char === "(") {
      depth++
    } else if (char === ")") {
      depth--

      if (depth === 0) {
        close = index
        break
      }
    }
  }

  if (close < 0) throw new Error(`unterminated System::Call: ${text}`)

  const name = text.slice(0, open).trim().toLowerCase()
  const params = splitSystemArgs(text.slice(open + 1, close)).map(parseSystemParam)
  const tail = text.slice(close + 1).trim()
  const returnParam = tail ? parseSystemParam(tail) : undefined

  return { name, params, returnParam }
}

function sourceValue(param: SystemParam, context: Context) {
  const source = param.source

  if (source === undefined) return undefined

  if (source.startsWith('"') || source.startsWith("'") || source.startsWith("`")) return source.slice(1, -1)

  if (/^r\d+$|^R\d$/.test(source)) return context.variables.get(systemRegister(source)) ?? "0"

  return source
}

function bindParams(params: SystemParam[], context: Context) {
  return params.map((param): BoundParam => {
    if (param.pointer) {
      const address = allocate(context, 4)
      const source = sourceValue(param, context)

      if (source !== undefined) writeU32(context.memory, address, Number(source))

      return { kind: "pointer", valueType: param.type, address, destination: param.destination }
    }

    if (param.type === "w" || param.type === "t") {
      return { kind: "string", value: sourceValue(param, context) ?? "" }
    }

    const source = sourceValue(param, context)

    return { kind: "value", value: source === undefined ? 0 : Number(source) }
  })
}

function finishParams(bound: BoundParam[], context: Context) {
  for (const param of bound) {
    if (param.kind !== "pointer") continue

    const value = readU32(context.memory, param.address)

    if (param.destination !== undefined) {
      const name = systemRegister(param.destination)
      setVariable(context, `$${name}`, String(value))
    }

    context.memory.allocations.delete(param.address)
  }
}

function valueParam(param: BoundParam | undefined) {
  if (param?.kind !== "value") throw new Error("expected System value parameter")

  return param.value
}

function stringParam(param: BoundParam | undefined) {
  if (param?.kind !== "string") throw new Error("expected System string parameter")

  return param.value
}

function pointerAddress(param: BoundParam | undefined) {
  if (param?.kind !== "pointer") throw new Error("expected System pointer parameter")

  return param.address
}

function registryHive(value: number) {
  if (value === 0x80000001) return "HKCU"

  if (value === 0x80000002) return "HKLM"

  return undefined
}

function paramRegistryPath(params: BoundParam[]) {
  const hive = registryHive(valueParam(params[0]))

  if (hive === undefined) throw new Error(`unsupported registry hive: ${valueParam(params[0])}`)

  return { hive, key: stringParam(params[1]) }
}

function invokeSystem(name: string, params: BoundParam[], context: Context, registry: Registry): number | string | undefined {
  const memory = context.memory

  if (name === "advapi32::regcreatekeyexw") {
    const { hive, key } = paramRegistryPath(params)
    const path = `${hive}\\${key}`
    const handle = context.nextHandle++

    registry.keys.add(path)
    context.handles.set(handle, path)
    writeU32(memory, pointerAddress(params[7]), handle)
    writeU32(memory, pointerAddress(params[8]), 1)

    return 0
  }

  if (name === "advapi32::regopenkeyexw") {
    const { hive, key } = paramRegistryPath(params)
    const path = `${hive}\\${key}`

    if (!registry.keys.has(path)) return 2

    const handle = context.nextHandle++

    context.handles.set(handle, path)
    writeU32(memory, pointerAddress(params[4]), handle)

    return 0
  }

  if (name === "advapi32::regqueryvalueexw") {
    const handle = valueParam(params[0])
    const key = context.handles.get(handle)

    if (key === undefined) return 6

    const value = registry.values.get(`${key}\\${stringParam(params[1])}`)
    const typeAddress = pointerAddress(params[3])
    const dataAddress = valueParam(params[4])
    const sizeAddress = pointerAddress(params[5])

    if (value === undefined) return 2

    const required = (value.data.length + 1) * 2

    writeU32(memory, typeAddress, value.type === "REG_EXPAND_SZ" ? 2 : 1)

    if (dataAddress === 0) {
      writeU32(memory, sizeAddress, required)

      return 0
    }

    if (readU32(memory, sizeAddress) < required) {
      writeU32(memory, sizeAddress, required)

      return 234
    }

    writeUtf16(memory, dataAddress, value.data)
    writeU32(memory, sizeAddress, required)

    return 0
  }

  if (name === "advapi32::regsetvalueexw") {
    const handle = valueParam(params[0])
    const key = context.handles.get(handle)

    if (key === undefined) return 6

    const dataAddress = valueParam(params[4])
    const size = valueParam(params[5])
    const raw = readBytes(memory, dataAddress, size)

    if (size < 2 || size % 2 !== 0 || raw[size - 2] !== 0 || raw[size - 1] !== 0) {
      throw new Error(`invalid registry string data: size=${size}`)
    }

    const data = decodeUtf16(raw.subarray(0, size - 2))

    if (size !== (data.length + 1) * 2) throw new Error(`registry string size mismatch: ${size}`)

    const type = valueParam(params[3])

    if (type !== 1 && type !== 2) throw new Error(`unsupported registry type: ${type}`)

    registry.keys.add(key)
    registry.values.set(`${key}\\${stringParam(params[1])}`, {
      type: type === 2 ? "REG_EXPAND_SZ" : "REG_SZ",
      data,
    })

    return 0
  }

  if (name === "advapi32::regclosekey") {
    context.handles.delete(valueParam(params[0]))

    return 0
  }

  if (name === "kernel32::lstrlenw") {
    return readUtf16(memory, valueParam(params[0])).length
  }

  if (name === "kernel32::lstrcpyw" || name === "kernel32::lstrcatw") {
    const destination = valueParam(params[0])
    const source = params[1]!

    const value =
      source?.kind === "string"
        ? source.value
        : readUtf16(memory, source?.kind === "pointer" ? source.address : (source?.value ?? 0))

    const text = name === "kernel32::lstrcpyw" ? value : readUtf16(memory, destination) + value

    writeUtf16(memory, destination, text)

    return destination
  }

  if (name === "shlwapi::strstriw") {
    const start = valueParam(params[0])
    const needle = stringParam(params[1])
    const text = readUtf16(memory, start)
    const index = text.toLowerCase().indexOf(needle.toLowerCase())

    return index < 0 ? 0 : start + index * 2
  }

  if (name === "kernel32::comparestringordinal") {
    const firstAddress = valueParam(params[0])
    const firstLength = valueParam(params[1])
    const second = stringParam(params[2])
    const secondLength = valueParam(params[3])
    const ignoreCase = valueParam(params[4])
    const first = decodeUtf16(readBytes(memory, firstAddress, firstLength * 2))
    const left = ignoreCase ? first.toLowerCase() : first
    const right = ignoreCase ? second.slice(0, secondLength).toLowerCase() : second.slice(0, secondLength)

    return left === right ? 2 : left < right ? 1 : 3
  }

  if (name === "kernel32::rtlmovememory") {
    const destination = valueParam(params[0])
    const source = valueParam(params[1])
    const length = valueParam(params[2])

    writeBytes(memory, destination, readBytes(memory, source, length))

    return undefined
  }

  throw new Error(`unsupported System::Call: ${name}`)
}

function executeSystemCall(raw: string, context: Context, registry: Registry) {
  const call = expand(raw, context)
  const struct = call.match(/^\*(\d+)\(\s*([hi])\s+(-?\d+)\s*\)$/)

  if (struct) {
    const address = Number(struct[1])
    const value = Number(struct[3])

    if (struct[2] === "h") writeU16(context.memory, address, value)
    else writeU32(context.memory, address, value)

    return
  }

  const { name, params, returnParam } = parseSystemCall(call)
  const bound = bindParams(params, context)
  const result = invokeSystem(name, bound, context, registry)

  finishParams(bound, context)

  if (returnParam?.destination !== undefined) {
    const name = systemRegister(returnParam.destination)
    setVariable(context, `$${name}`, String(result ?? 0))
  }

  if (returnParam?.pointer) throw new Error(`unsupported pointer return in System::Call: ${raw}`)
}

function evaluateTest(test: ConditionTest, runtime: Runtime) {
  if (test.kind === "exists") {
    const exists = runtime.files.has(expand(test.path, runtime.context).toLowerCase())

    return test.negate ? !exists : exists
  }

  const equal = compare(expand(test.left, runtime.context), expand(test.right, runtime.context))

  return test.operator === "==" ? equal : !equal
}

function evaluateCondition(condition: Condition, runtime: Runtime) {
  let result = evaluateTest(condition[0]!.test, runtime)

  for (const clause of condition.slice(1)) {
    if ((clause.connector === "and" && !result) || (clause.connector === "or" && result)) continue

    const next = evaluateTest(clause.test, runtime)

    result = clause.connector === "and" ? result && next : result || next
  }

  return result
}

function registryValueNames(registry: Registry, keyPath: string) {
  const prefix = `${keyPath}\\`

  return [...registry.values.keys()].flatMap((key) => {
    if (!key.startsWith(prefix)) return []

    const name = key.slice(prefix.length)

    return name.includes("\\") ? [] : [name]
  })
}

function applyOperator(operator: string, left: number, right: number) {
  if (operator === "+") return left + right

  if (operator === "-") return left - right

  if (operator === "*") return left * right

  if (operator === "/") return Math.trunc(left / right)

  if (operator === "%") return left % right

  throw new Error(`unsupported IntOp operator: ${operator}`)
}

export function execute(nodes: Statement[], runtime: Runtime, loopGuard = { count: 0 }): boolean {
  const context = runtime.context

  for (const node of nodes) {
    if (node.kind === "exitLoop") return true

    if (node.kind === "loop") {
      while (true) {
        loopGuard.count++

        if (loopGuard.count > 10_000) throw new Error("NSIS loop did not terminate")

        if (execute(node.body, runtime, loopGuard)) break
      }

      continue
    }

    if (node.kind === "condition") {
      const branch = node.branches.find((item) => evaluateCondition(item.condition, runtime))

      if (execute(branch?.body ?? node.elseBody, runtime, loopGuard)) return true

      continue
    }

    if (node.kind === "read") {
      const value = runtime.registry.values.get(registryKey(node.hive, node.key, node.name, context))?.data ?? ""

      setVariable(context, node.target, value)
      continue
    }

    if (node.kind === "writeReg" || node.kind === "writeExpand") {
      const keyPath = registryPath(node.hive, node.key, context)

      runtime.registry.keys.add(keyPath)
      runtime.registry.values.set(`${keyPath}\\${expand(node.name, context)}`, {
        type: node.kind === "writeReg" ? "REG_SZ" : "REG_EXPAND_SZ",
        data: expand(node.value, context),
      })
      continue
    }

    if (node.kind === "delete") {
      runtime.registry.values.delete(registryKey(node.hive, node.key, node.name, context))
      continue
    }

    if (node.kind === "enumRegValue") {
      const names = registryValueNames(runtime.registry, registryPath(node.hive, node.key, context))

      setVariable(context, node.target, names[numberFrom(node.index, context)] ?? "")
      continue
    }

    if (node.kind === "clearErrors") continue

    if (node.kind === "strlen") {
      setVariable(context, node.target, String(expand(node.source, context).length))
      continue
    }

    if (node.kind === "intop") {
      const result = applyOperator(node.operator, numberFrom(node.left, context), numberFrom(node.right, context))

      setVariable(context, node.target, String(result))
      continue
    }

    if (node.kind === "pop") {
      setVariable(context, node.target, context.stack.pop() ?? "")
      continue
    }

    if (node.kind === "alloc") {
      const address = allocate(context, numberFrom(node.size, context))

      context.stack.push(String(address))
      continue
    }

    if (node.kind === "free") {
      const address = numberFrom(node.address, context)

      if (!context.memory.allocations.delete(address)) throw new Error(`freeing unknown address: ${address}`)

      continue
    }

    if (node.kind === "systemCall") {
      executeSystemCall(node.call, context, runtime.registry)
      continue
    }

    const source = expand(node.source, context)
    const length = node.length === undefined ? undefined : numberFrom(node.length, context)
    const offset = node.offset === undefined ? undefined : numberFrom(node.offset, context)
    let value = source

    if (length !== undefined) {
      const start = offset === undefined ? 0 : offset < 0 ? source.length + offset : offset
      value = source.slice(Math.max(0, start), Math.max(0, start) + Math.max(0, length))
    }

    setVariable(context, node.target, value)
  }

  return false
}

