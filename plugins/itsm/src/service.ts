/**
 * 服务端的唯一入口：读档案与模板、跑一次填报、把结果推给页面与工具。
 * 引擎必须在这里跑（bun:sqlite 读验证码、本机 Chrome），页面只读快照。
 */
import { join } from "node:path"
import { entries, ensureConfig, readYaml, writeYaml } from "./config.js"
import { run, splitKeywords } from "./engine.js"
import { list as listFlows, remove as removeFlowFile, save as saveFlowFile, type FlowRecord } from "./flows.js"
import { apply, create, describe, list, save, type RunRecord } from "./runs.js"
import type { Ask, FlowInput, Profile, Snapshot, StartInput, Template } from "./rpc.js"

export interface Service {
  snapshot(): Promise<Snapshot>
  start(input: StartInput): Promise<RunRecord>
  /** 用户按下停止：当前步骤跑完后引擎不再进入下一步；停在等用户填时直接结束这一问。 */
  stop(): Promise<Snapshot>
  /** 用户在缺参数弹框里填好一项，引擎从原地继续。 */
  answer(value: string): Promise<Snapshot>
  /** 把一次运行里填过的参数存成固化流程。 */
  saveFlow(input: FlowInput): Promise<Snapshot>
  /** 删掉一个固化流程；已经跑过的运行记录保留。 */
  deleteFlow(id: string): Promise<Snapshot>
  saveProfile(input: Profile): Promise<Snapshot>
  /** 等一次运行结束；工具用它把整次结果一次性交回模型。 */
  wait(id: string): Promise<RunRecord>
}

export function createService(input: { data: string; emit: (snapshot: Snapshot) => void }): Service {
  const pending = new Map<string, Promise<RunRecord>>()
  let history: RunRecord[] = []
  let flows: FlowRecord[] = []
  let loaded = false
  let live: RunRecord | null = null
  let abort: AbortController | null = null
  /** 引擎正停在这一次提问上，等 answer() 或 stop() 结束它。 */
  let ask: { request: Ask; resolve: (value: string | undefined) => void } | null = null
  let catalog: { templates: Template[]; profiles: Profile[] } | null = null

  /** 运行记录与固化流程只在第一次读盘，之后跟着事件走，不用每步都扫目录。 */
  async function ready() {
    if (loaded) return
    history = await list(input.data)
    flows = await listFlows(input.data)
    loaded = true
  }

  async function catalogNow() {
    if (catalog) return catalog
    const dir = await ensureConfig(input.data)
    const [templates, profiles] = await Promise.all([entries(join(dir, "templates")), entries(join(dir, "profiles"))])
    catalog = {
      templates: templates.map((entry) => summarizeTemplate(entry.id, entry.value)),
      profiles: profiles.map((entry) => summarizeProfile(entry.id, entry.value)),
    }
    return catalog
  }

  async function snapshot(): Promise<Snapshot> {
    await ready()
    const { templates, profiles } = await catalogNow()
    return {
      time: Date.now(),
      templates,
      profiles,
      runs: structuredClone(history.slice(0, 20)),
      flows: structuredClone(flows),
      live: live === null ? null : structuredClone(live),
    }
  }

  async function publish() {
    input.emit(await snapshot())
  }

  async function start(payload: StartInput): Promise<RunRecord> {
    if (live !== null) throw new Error("已经有一次填报在跑，等它结束再开始。")
    const dir = await ensureConfig(input.data)
    const template = await readYaml(join(dir, "templates", `${payload.template}.yaml`))
    const profile = await readYaml(join(dir, "profiles", `${payload.profile}.yaml`))
    const keywords = payload.keywords.map((keyword) => keyword.trim()).filter((keyword) => keyword.length > 0)
    // 关键词为空时不给 resources：模板里的 ask 才会兜住，否则空条件会把整张表全选。
    const request: Record<string, unknown> = {
      title: payload.title,
      ...(keywords.length === 0
        ? {}
        : {
            resources: {
              matchLogic: typeof profile.resources?.matchLogic === "string" ? profile.resources.matchLogic : "or",
              match: keywords.map((keyword) => ({ column: "资源名称", op: "包含", keyword })),
            },
          }),
    }

    const record = create({
      template: payload.template,
      profile: payload.profile,
      title: payload.title,
      keywords,
      ...(payload.flow === undefined ? {} : { flow: payload.flow }),
    })
    const controller = new AbortController()
    abort = controller
    live = record
    if (payload.flow !== undefined) await touchFlow(payload.flow)
    await save(input.data, record)
    await publish()

    const nameOf = labels(template)
    const saved = new Map((payload.answers ?? []).map((answer) => [answer.step, answer.value]))
    const done = execute(record, template, profile, request, nameOf, controller.signal, {
      saved,
      ask: (question) => askHuman(record, question),
    })
    pending.set(record.id, done)
    void done.then(
      () => pending.delete(record.id),
      () => pending.delete(record.id),
    )
    return record
  }

  /** 从固化流程发起时累计一次使用；流程被删了也不影响运行。 */
  async function touchFlow(id: string) {
    const flow = flows.find((item) => item.id === id)
    if (!flow) return
    flow.uses += 1
    flow.lastRunAt = new Date().toISOString()
    await saveFlowFile(input.data, flow)
  }

  async function execute(
    record: RunRecord,
    template: Record<string, any>,
    profile: Record<string, any>,
    request: Record<string, any>,
    nameOf: (id: string) => string,
    signal: AbortSignal,
    options: {
      saved: Map<string, string>
      ask: (question: Ask) => Promise<string | undefined>
    },
  ) {
    try {
      await run({
        template,
        profile,
        request,
        signal,
        answers: options.saved,
        ask: options.ask,
        emit: (event) => {
          apply(record, event, nameOf)
          void publish()
        },
      })
    } catch (error) {
      record.status = "failed"
      record.error = error instanceof Error ? error.message : String(error)
    } finally {
      // 运行没走到提问就结束了（例如页面关掉后又被停）：把悬着的提问放掉，别让引擎等人。
      ask?.resolve(undefined)
      ask = null
      if (record.status === "running" || record.status === "needs_input") {
        record.status = signal.aborted ? "cancelled" : "failed"
        if (!signal.aborted) record.error ??= "运行没有正常结束"
      }
      record.finishedAt ??= new Date().toISOString()
      if (abort?.signal === signal) abort = null
      live = null
      history = [record, ...history]
      await save(input.data, record)
      await publish()
    }
    return record
  }

  /** 引擎停在一个步骤上等这一项：把问题放进快照，页面弹出输入框。 */
  function askHuman(record: RunRecord, request: Ask) {
    return new Promise<string | undefined>((resolve) => {
      ask = { request, resolve }
      record.ask = request
      record.status = "needs_input"
      void save(input.data, record).then(() => publish())
    })
  }

  async function stop(): Promise<Snapshot> {
    if (live === null) return snapshot()
    // 先放掉悬着的提问，引擎拿到 undefined 就会按「已停止」退出。
    const waiting = ask
    if (waiting) {
      ask = null
      // optionalKey 不接受「键在但值是 undefined」：必须删掉这个键，快照才过 schema。
      delete live.ask
      waiting.resolve(undefined)
    }
    // 先落一个终态，页面立刻能看到「已停止」；引擎在下一个步骤边界退出，不会覆盖这个状态。
    if (live.status === "running" || live.status === "needs_input") {
      live.status = "cancelled"
      live.finishedAt = new Date().toISOString()
      await save(input.data, live)
    }
    abort?.abort()
    await publish()
    return snapshot()
  }

  async function answer(value: string): Promise<Snapshot> {
    const waiting = ask
    const record = live
    if (waiting === null || record === null) throw new Error("现在没有等你填的内容。")
    const text = value.trim()
    if (text === "") throw new Error("先填内容，再继续。")
    ask = null
    delete record.ask
    record.status = "running"
    record.answers = [
      ...record.answers,
      { step: waiting.request.step, name: waiting.request.name, kind: waiting.request.kind, value: text },
    ]
    // 资源关键词就是这次真正去筛选的那几个，固化流程和运行记录都读它。
    if (waiting.request.kind === "keywords") record.keywords = splitKeywords(text)
    await save(input.data, record)
    await publish()
    waiting.resolve(text)
    return snapshot()
  }

  async function saveFlow(value: FlowInput): Promise<Snapshot> {
    const now = new Date().toISOString()
    const existing = value.id === undefined ? undefined : flows.find((flow) => flow.id === value.id)
    const flow: FlowRecord = {
      id: existing?.id ?? `flow-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: value.name.trim() || value.title.trim(),
      template: value.template,
      profile: value.profile,
      title: value.title.trim(),
      keywords: value.keywords.map((keyword) => keyword.trim()).filter((keyword) => keyword.length > 0),
      answers: value.answers.map((answer) => ({
        step: answer.step,
        name: answer.name,
        kind: answer.kind,
        value: answer.value,
      })),
      createdAt: existing?.createdAt ?? now,
      // optionalKey 不接受「键在但值是 undefined」，没跑过就别写这个键。
      ...(existing?.lastRunAt === undefined ? {} : { lastRunAt: existing.lastRunAt }),
      uses: existing?.uses ?? 0,
    }
    await saveFlowFile(input.data, flow)
    flows = [flow, ...flows.filter((item) => item.id !== flow.id)]
    await publish()
    return snapshot()
  }

  async function deleteFlow(id: string): Promise<Snapshot> {
    // 只按内存里的 id 删，不拿客户端传来的字符串直接拼路径。
    const existing = flows.find((flow) => flow.id === id)
    if (existing === undefined) return snapshot()
    await removeFlowFile(input.data, existing.id)
    flows = flows.filter((flow) => flow.id !== existing.id)
    await publish()
    return snapshot()
  }

  async function saveProfile(value: Profile): Promise<Snapshot> {
    const dir = await ensureConfig(input.data)
    const path = join(dir, "profiles", `${value.id}.yaml`)
    const profile = await readYaml(path)
    profile.person = { ...profile.person, name: value.name, staffId: value.staffId, department: value.department }
    profile.login = { ...profile.login, account: value.login }
    profile.defaults = { ...profile.defaults, ...value.defaults }
    profile.resources = {
      ...profile.resources,
      matchLogic: profile.resources?.matchLogic ?? "or",
      match: value.keywords.map((keyword) => ({ column: "资源名称", op: "包含", keyword })),
    }
    profile.supplement = {
      ...profile.supplement,
      account: { ...profile.supplement?.account, ignore: value.ignore, prefer: value.prefer },
    }
    // 整份重写会丢掉原文件里的注释，所以至少留下一条说明，免得下次打开时以为文件坏了。
    await writeYaml(path, profile, [
      "这份个人档案由「ITSM 工单」页面保存，整份重写，原有的手写注释不会保留。",
      "要改档案，尽量在页面的「编辑档案」里改。",
    ])
    catalog = null
    const next = await snapshot()
    input.emit(next)
    return next
  }

  async function wait(id: string) {
    const done = pending.get(id)
    if (done) return done
    await ready()
    const finished = history.find((record) => record.id === id)
    if (finished) return finished
    throw new Error(`没有这次运行：${id}`)
  }

  return { snapshot, start, stop, answer, saveFlow, deleteFlow, saveProfile, wait }
}

/** 模板步骤的中文名；页面与运行记录都用它，不把 id 直接给人看。 */
function labels(template: Record<string, any>) {
  const map = new Map<string, string>()
  for (const stage of (template.stages ?? []) as Array<Record<string, any>>) {
    for (const step of (stage.steps ?? []) as Array<Record<string, any>>) {
      map.set(String(step.id), String(step.name ?? step.id))
    }
  }
  return (id: string) => map.get(id) ?? id
}

function summarizeTemplate(id: string, value: Record<string, any>): Template {
  return {
    id,
    name: String(value.name ?? id),
    version: Number(value.version ?? 1),
    stages: ((value.stages ?? []) as Array<Record<string, any>>).map((stage) => ({
      id: String(stage.id ?? ""),
      name: String(stage.name ?? stage.id ?? ""),
      steps: ((stage.steps ?? []) as Array<Record<string, any>>).map((step) => ({
        id: String(step.id),
        name: String(step.name ?? step.id),
      })),
    })),
  }
}

function summarizeProfile(id: string, value: Record<string, any>): Profile {
  const person = value.person ?? {}
  const defaults = value.defaults ?? {}
  return {
    id,
    name: String(person.name ?? ""),
    staffId: String(person.staffId ?? ""),
    department: String(person.department ?? ""),
    login: String(value.login?.account ?? ""),
    defaults: {
      projectType: String(defaults.projectType ?? ""),
      downtime: String(defaults.downtime ?? ""),
      scope: String(defaults.scope ?? ""),
      businessTypes: strings(defaults.businessTypes),
      reason: String(defaults.reason ?? ""),
      supervisor: String(defaults.supervisor ?? ""),
    },
    keywords: strings(((value.resources?.match ?? []) as Array<Record<string, any>>).map((item) => item.keyword)),
    ignore: strings(value.supplement?.account?.ignore),
    prefer: strings(value.supplement?.account?.prefer),
  }
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []
}

export { describe }
