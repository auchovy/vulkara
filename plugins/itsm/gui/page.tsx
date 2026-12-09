import type { Context, IpcClient } from "@vulkara/vix/gui"
import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import type { Itsm } from "../src/rpc.js"
import { ItsmPage } from "./ipc.js"
import type { PageMemory } from "./memory.js"
import type { Route } from "./route.js"

type PageProps = {
  readonly ctx: Context
  readonly page: IpcClient<typeof ItsmPage.spec>
  /** 插件自己的路由；页面只是它的一个视图，页面重建也改不了「现在在哪」。 */
  readonly route: Route
  /** 重建后还要接着用的那部分页面状态，同样归插件。 */
  readonly memory: PageMemory
}

/** 四张票的色相，按模板顺序循环。真实模板只有一张，所以实际永远是 mint。 */
const HUES = ["mint", "sky", "viol", "embr"] as const

const DAY = 86_400_000

export function Page(props: PageProps) {
  const ui = props.ctx.ui
  const t = (key: string, params?: Record<string, string | number>) => props.ctx.t(key, params)

  const [draft, setDraft] = props.memory.draft
  const [editing, setEditing] = props.memory.editing
  const [history, setHistory] = props.memory.history
  const [detailId, setDetailId] = props.memory.detailId
  const [panel, setPanel] = props.memory.panel
  const [settled, setSettled] = props.memory.settled
  const [form, setForm] = props.memory.form
  const [answerDraft, setAnswerDraft] = props.memory.answerDraft
  const [flowName, setFlowName] = props.memory.flowName
  const [seed, setSeed] = props.memory.seed
  const [armed, setArmed] = props.memory.armed
  const [savedRun, setSavedRun] = props.memory.savedRun
  // 瞬时状态留在组件里：重建后不该还挂着上一次的忙碌或报错。
  const [busy, setBusy] = createSignal(false)
  const [stopping, setStopping] = createSignal(false)
  const [error, setError] = createSignal("")
  const [saving, setSaving] = createSignal(false)
  const [answering, setAnswering] = createSignal(false)
  const [savingFlow, setSavingFlow] = createSignal(false)
  const [flowError, setFlowError] = createSignal("")
  const [deleting, setDeleting] = createSignal(false)
  const [deleteError, setDeleteError] = createSignal<{ id: string; message: string } | null>(null)

  const snapshot = () => props.page.state()
  const templates = () => snapshot()?.templates ?? []
  const profile = () => snapshot()?.profiles?.[0]
  const runs = () => {
    const state = snapshot()
    if (!state) return []
    return state.live ? [state.live, ...state.runs] : state.runs
  }

  const opened = createMemo(() => templates().find((template) => template.id === props.route.openId()) ?? null)
  const flows = () => snapshot()?.flows ?? []

  const usedToday = createMemo(() => {
    const today = new Date().toDateString()
    return new Set(
      runs()
        .filter((run) => new Date(run.startedAt).toDateString() === today)
        .map((run) => run.template),
    ).size
  })

  const canStart = () => draft().trim().length > 0 && profile() !== undefined && !busy()

  /** 正在跑的那次。引擎每发一个事件都会推新快照，进度条跟着走。 */
  const live = () => snapshot()?.live ?? null
  /** 引擎停在缺参数的提问上；有它就弹框，一个问题一个问题地收答案。 */
  const ask = () => live()?.ask ?? null
  const shown = () => live() ?? settled()
  /** 正常跑完、又不是从固化流程发起的，才把「存成固定流程」挂到运行条上。 */
  const saveCandidate = createMemo(() => {
    const run = settled()
    if (!run || live() !== null) return null
    if (run.status !== "done" || run.flow !== undefined || run.id === savedRun()) return null
    return run
  })
  createEffect(() => {
    const run = live()
    if (!run) return
    setSettled(run)
    if (run.id === props.memory.seenRun.id) return
    props.memory.seenRun.id = run.id
    setPanel(null)
  })
  const liveTemplate = createMemo(() => templates().find((item) => item.id === live()?.template))
  const totalSteps = createMemo(() => {
    const run = shown()
    if (!run) return 0
    const template = templates().find((item) => item.id === run.template)
    return template ? stepCount(template) : run.steps.length
  })
  const doneSteps = createMemo(
    () => shown()?.steps.filter((step) => step.status === "done" || step.status === "skipped").length ?? 0,
  )
  const progress = createMemo(() => {
    const total = totalSteps()
    if (total === 0) return 0
    return Math.min(100, Math.round((doneSteps() / total) * 100))
  })
  const currentStep = createMemo(() => live()?.steps.findLast((step) => step.status === "running"))
  const currentStage = createMemo(() => {
    const step = currentStep()
    const template = liveTemplate()
    if (!step || !template) return undefined
    return template.stages.find((stage) => stage.steps.some((item) => item.id === step.id))
  })

  /** 模板里的全量步骤表：跑过的按 id 贴状态，没跑到的就是「等待」。 */
  const plan = createMemo(() => {
    const run = shown()
    if (!run) return []
    const template = templates().find((item) => item.id === run.template)
    if (!template)
      return [{ id: "", name: "", steps: run.steps.map((step) => ({ id: step.id, name: step.name, run: step })) }]
    const seen = new Map(run.steps.map((step) => [step.id, step]))
    return template.stages.map((stage) => ({
      id: stage.id,
      name: stage.name,
      steps: stage.steps.map((step) => ({ id: step.id, name: step.name, run: seen.get(step.id) })),
    }))
  })

  const detailRun = createMemo(() => runs().find((run) => run.id === detailId()) ?? null)

  let planRef: HTMLDivElement | undefined
  // 打开步骤表时直接看到正在做的那一步，长流程不用自己往下找。
  createEffect(() => {
    const step = currentStep()
    if (panel() !== "queue" || !step || !planRef) return
    planRef.querySelector(`[data-step="${step.id}"]`)?.scrollIntoView({ block: "center" })
  })

  onMount(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      // 缺参数必须回答或显式停止，Esc 不替用户做决定；其它面板的 Esc 就是收起。
      if (ask() !== null) return
      if (armed() !== null) {
        setArmed(null)
        return
      }
      if (panel() !== null) {
        setPanel(null)
        return
      }
      if (detailId()) {
        setDetailId(null)
        return
      }
      if (history()) {
        closeDrawer()
        return
      }
      if (props.route.canBack()) back()
    }
    window.addEventListener("keydown", onKey)
    onCleanup(() => window.removeEventListener("keydown", onKey))
  })

  function nameOf(template: string) {
    return templates().find((item) => item.id === template)?.name ?? template
  }

  function stepCount(template: { stages: ReadonlyArray<{ steps: ReadonlyArray<unknown> }> }) {
    return template.stages.reduce((total, stage) => total + stage.steps.length, 0)
  }

  /** 步骤自带的返回：空对象和「成功」这种没有信息量的就不铺开，免得每行都挂一个空抽屉。 */
  function stepDetail(detail: unknown) {
    if (detail === null || detail === undefined) return ""
    if (typeof detail !== "object") return String(detail)
    const text = JSON.stringify(detail, null, 2)
    if (text === "{}" || text === '{\n  "ok": true\n}') return ""
    return text
  }

  function when(iso: string | undefined) {
    if (!iso) return ""
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) return ""
    return date.toLocaleString()
  }

  function lastOf(template: string) {
    return runs().find((run) => run.template === template)
  }

  function daysAgo(iso: string) {
    const then = new Date(iso)
    const now = new Date()
    const a = Date.UTC(then.getFullYear(), then.getMonth(), then.getDate())
    const b = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
    return Math.max(0, Math.round((b - a) / DAY))
  }

  function durationText(ms: number | undefined) {
    if (ms === undefined) return ""
    const total = Math.max(0, Math.round(ms / 1000))
    const minutes = Math.floor(total / 60)
    const seconds = total % 60
    return t("itsm.stub.duration", { minutes, seconds })
  }

  function usedText(template: string) {
    const last = lastOf(template)
    if (!last) return t("itsm.stub.never")
    const days = daysAgo(last.startedAt)
    return days === 0 ? t("itsm.stub.usedToday") : t("itsm.stub.usedDaysAgo", { days })
  }

  function lastText(template: string) {
    const last = lastOf(template)
    if (!last) return t("itsm.stub.noRuns")
    const days = daysAgo(last.startedAt)
    const when = days === 0 ? t("itsm.stub.today") : t("itsm.stub.whenDaysAgo", { days })
    const duration = durationText(last.elapsed)
    return t("itsm.stub.last", { when: duration ? `${when} · ${duration}` : when })
  }

  function openTicket(id: string) {
    setSeed(null)
    props.route.open(id)
  }

  function back() {
    setSeed(null)
    props.route.back()
  }

  /** 固化流程落到它原本的模板上，标题与关键词先填好，发起时带 answers 直接跑。 */
  function openFlow(flow: Itsm.Flow) {
    // 删除确认还举着的时候，点票先撤掉确认，别顺手把票打开。
    if (armed() !== null) {
      setArmed(null)
      return
    }
    setSeed(flow)
    setDraft(flow.title)
    props.route.open(flow.template)
  }

  async function startRun() {
    const template = opened()
    const me = profile()
    const text = draft().trim()
    if (!template || !me || text === "" || busy()) return
    setBusy(true)
    setError("")
    try {
      const saved = seed()
      const reuse = saved && saved.template === template.id ? saved : null
      // 只有按下发起才让模型读一次草稿：固化流程自带参数，不再花这次调用；
      // 读不出来就按原话当标题、关键词留空，交给引擎问人。
      const result = reuse ? null : await parseDraft(text).catch(() => null)
      await props.page.start({
        template: template.id,
        profile: me.id,
        title: reuse?.title ?? (result?.title || text),
        keywords: reuse?.keywords ?? result?.keywords ?? [],
        ...(reuse ? { answers: reuse.answers, flow: reuse.id } : {}),
      })
      setSeed(null)
      props.route.back()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  async function parseDraft(text: string) {
    const { text: reply } = await props.ctx.chat.complete({
      system: PARSE_SYSTEM,
      messages: [{ role: "user", content: text }],
      budget: 900,
    })
    return readParsed(reply)
  }

  async function submitAnswer() {
    const value = answerDraft().trim()
    if (value === "" || answering()) return
    setAnswering(true)
    setError("")
    try {
      await props.page.answer({ value })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setAnswering(false)
    }
  }

  /** 缺参数弹框里的输入框；自定义模态不经过应用弹窗的自动聚焦，自己来。 */
  let answerBox: HTMLDivElement | undefined

  // 换一个问题就把输入框清空并把焦点放进去，别把上一项的答案带进下一项。
  createEffect(() => {
    if (ask() === null) return
    setAnswerDraft("")
    setError("")
    setTimeout(() => answerBox?.querySelector("input")?.focus(), 0)
  })

  // 运行正常跑完后不再自动弹窗：入口变成运行条上的「存成固定流程」，点开才填名字。

  /** 第二下才走到这里：删掉后已跑过的记录不动，卡自己从快照里消失。 */
  async function deleteFlow(flow: Itsm.Flow) {
    if (deleting()) return
    setDeleting(true)
    setDeleteError(null)
    try {
      await props.page.deleteFlow({ id: flow.id })
      // 删的正是当前写着的这张票，就别再拿它去发起。
      if (seed()?.id === flow.id) setSeed(null)
      setArmed(null)
    } catch (cause) {
      setDeleteError({
        id: flow.id,
        message: cause instanceof Error ? cause.message : String(cause),
      })
      setArmed(null)
    } finally {
      setDeleting(false)
    }
  }

  async function saveFlow() {
    const run = saveCandidate()
    if (!run || savingFlow()) return
    setSavingFlow(true)
    setFlowError("")
    try {
      const title = (run.title ?? flowName()).trim() || nameOf(run.template)
      await props.page.saveFlow({
        name: flowName().trim() || title,
        template: run.template,
        profile: run.profile,
        title,
        keywords: run.keywords,
        answers: run.answers,
      })
      setSavedRun(run.id)
      setPanel(null)
    } catch (cause) {
      setFlowError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSavingFlow(false)
    }
  }

  async function stopRun() {
    if (stopping()) return
    setStopping(true)
    setError("")
    try {
      const next = await props.page.stop()
      if (next.live) setSettled(next.live)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setStopping(false)
    }
  }

  function openDetail(id: string) {
    setPanel(null)
    setDetailId(id)
    setHistory(true)
  }

  function closeDrawer() {
    setHistory(false)
    setDetailId(null)
  }

  function openProfile() {
    const me = profile()
    if (!me) return
    setForm({
      name: me.name,
      staffId: me.staffId,
      department: me.department,
      login: me.login,
      keywords: me.keywords.join("、"),
    })
    setError("")
    setEditing(true)
    // 编辑区在页面顶部：不管当前滚到哪儿，都把表单带到眼前。
    setTimeout(() => document.querySelector<HTMLElement>(".itsm-editor")?.scrollIntoView({ block: "start" }), 0)
  }

  async function saveProfile() {
    const me = profile()
    if (!me || saving()) return
    const fields = form()
    setSaving(true)
    setError("")
    try {
      await props.page.saveProfile({
        ...me,
        name: fields.name.trim(),
        staffId: fields.staffId.trim(),
        department: fields.department.trim(),
        login: fields.login.trim(),
        keywords: fields.keywords
          .split(/[、,，]/)
          .map((keyword) => keyword.trim())
          .filter((keyword) => keyword.length > 0),
      })
      setEditing(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaving(false)
    }
  }

  function flowWhen(flow: Itsm.Flow) {
    const days = daysAgo(flow.lastRunAt ?? flow.createdAt)
    return days === 0 ? t("itsm.stub.today") : t("itsm.stub.whenDaysAgo", { days })
  }

  return (
    <div class="itsm-page" data-view={props.route.openId() ? "write" : "stubs"}>
      <div class="itsm-stage" aria-hidden="true">
        <div class="itsm-spot" data-s="1" />
        <div class="itsm-spot" data-s="2" />
        <div class="itsm-spot" data-s="3" />
      </div>

      <ui.WindowBar class="itsm-bar">
        <div class="itsm-bar-lead">
          <Show when={props.route.openId()}>
            <button type="button" class="itsm-back" onClick={back}>
              <svg
                viewBox="0 0 12 12"
                fill="none"
                stroke="currentColor"
                stroke-width="1.5"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="M7 2.5 3.5 6 7 9.5" />
              </svg>
              {t("itsm.common.back")}
            </button>
          </Show>
        </div>

        <div class="itsm-bar-cluster">
          <button
            type="button"
            class="itsm-bar-button"
            data-open={history() ? "" : undefined}
            onClick={() => setHistory(!history())}
          >
            <svg
              viewBox="0 0 12 12"
              fill="none"
              stroke="currentColor"
              stroke-width="1.4"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M6 3.2V6l2 1.2" />
              <path d="M6 1.4a4.6 4.6 0 1 1-3.3 1.4" />
            </svg>
            {t("itsm.history.title")}
            <span class="itsm-bar-count">{runs().length}</span>
          </button>

          <Show when={profile()}>
            {(me) => (
              <div class="itsm-whose">
                <span class="itsm-whose-dot" aria-hidden="true" />
                <span>
                  {me().name} · {me().staffId}
                </span>
                <button type="button" onClick={openProfile}>
                  {t("itsm.form.editMe")}
                </button>
              </div>
            )}
          </Show>
        </div>
      </ui.WindowBar>

      <div class="itsm-scroll" data-scrollable>
        <div class="itsm-app">
          <Show when={snapshot() === undefined}>
            <p class="itsm-notice">{t("itsm.common.loading")}</p>
          </Show>
          <Show when={snapshot()?.error}>
            {(message) => (
              <p class="itsm-notice" data-tone="error">
                {t("itsm.common.connect", { message: message() })}
              </p>
            )}
          </Show>

          <Show when={editing()}>
            <section class="itsm-editor" aria-label={t("itsm.profile.cardTitle")}>
              <header class="itsm-editor-head">
                <h2>{t("itsm.profile.cardTitle")}</h2>
                <span>{t("itsm.profile.cardHint")}</span>
              </header>
              <div class="itsm-editor-grid">
                <label class="itsm-form-field">
                  <span>{t("itsm.profile.name")}</span>
                  <ui.TextInput
                    value={form().name}
                    label={t("itsm.profile.name")}
                    onInput={(value) => setForm({ ...form(), name: value })}
                  />
                </label>
                <label class="itsm-form-field">
                  <span>{t("itsm.profile.staffId")}</span>
                  <ui.TextInput
                    value={form().staffId}
                    label={t("itsm.profile.staffId")}
                    onInput={(value) => setForm({ ...form(), staffId: value })}
                  />
                </label>
                <label class="itsm-form-field">
                  <span>{t("itsm.profile.department")}</span>
                  <ui.TextInput
                    value={form().department}
                    label={t("itsm.profile.department")}
                    onInput={(value) => setForm({ ...form(), department: value })}
                  />
                </label>
                <label class="itsm-form-field">
                  <span>{t("itsm.profile.login")}</span>
                  <ui.TextInput
                    value={form().login}
                    label={t("itsm.profile.login")}
                    onInput={(value) => setForm({ ...form(), login: value })}
                  />
                </label>
                <label class="itsm-form-field">
                  <span>{t("itsm.run.keywords")}</span>
                  <ui.TextInput
                    value={form().keywords}
                    label={t("itsm.run.keywords")}
                    placeholder={t("itsm.profile.listHint")}
                    onInput={(value) => setForm({ ...form(), keywords: value })}
                  />
                </label>
              </div>
              <Show when={error()}>
                <p class="itsm-w-error">{error()}</p>
              </Show>
              <footer class="itsm-editor-foot">
                <button type="button" class="itsm-panel-ghost" onClick={() => setEditing(false)}>
                  {t("itsm.common.cancel")}
                </button>
                <button
                  type="button"
                  class="itsm-primary"
                  disabled={saving()}
                  aria-busy={saving()}
                  onClick={saveProfile}
                >
                  {t("itsm.profile.save")}
                </button>
              </footer>
            </section>
          </Show>

          <div class="itsm-sect">
            <h2>{t("itsm.page.flows")}</h2>
            <span>{t("itsm.page.flowsMeta", { count: templates().length, used: usedToday() })}</span>
          </div>

          <Show when={templates().length > 0} fallback={<p class="itsm-empty">{t("itsm.run.templateEmpty")}</p>}>
            <div class="itsm-stubs">
              <For each={templates()}>
                {(template, index) => {
                  const isOpen = () => props.route.openId() === template.id
                  return (
                    <article
                      class="itsm-stub"
                      data-hue={HUES[index() % HUES.length]}
                      data-open={isOpen() ? "" : undefined}
                      role={isOpen() ? undefined : "button"}
                      tabindex={isOpen() ? undefined : 0}
                      onClick={() => openTicket(template.id)}
                      onKeyDown={(event) => {
                        if (isOpen()) return
                        if (event.key !== "Enter" && event.key !== " ") return
                        event.preventDefault()
                        openTicket(template.id)
                      }}
                    >
                      <div class="itsm-rail">
                        <span class="itsm-rail-no">{`NO.0${index() + 1}`}</span>
                        <span class="itsm-rail-mark">ITSM</span>
                      </div>

                      <div class="itsm-body">
                        <div class="itsm-stub-meta">
                          <span>{usedText(template.id)}</span>
                          <span>
                            {t("itsm.run.meta", { stages: template.stages.length, steps: stepCount(template) })}
                          </span>
                        </div>
                        <h3>{template.name}</h3>
                        <div class="itsm-stub-flow">
                          <For each={template.stages}>
                            {(stage, step) => (
                              <>
                                <Show when={step() > 0}>
                                  <i>→</i>
                                </Show>
                                <span>{stage.name}</span>
                              </>
                            )}
                          </For>
                        </div>
                        <div class="itsm-stub-foot">
                          <span class="itsm-stub-count">{lastText(template.id)}</span>
                          <span class="itsm-stub-go">{t("itsm.stub.open")}</span>
                        </div>
                      </div>

                      <div class="itsm-write" onClick={(event) => event.stopPropagation()}>
                        <div class="itsm-w-left">
                          <div class="itsm-w-label">
                            <svg
                              viewBox="0 0 12 12"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.4"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                            >
                              <path d="M8.2 1.8l2 2L4 10H2V8l6.2-6.2z" />
                            </svg>
                            {t("itsm.write.label")}
                          </div>
                          <textarea
                            class="itsm-input"
                            spellcheck={false}
                            placeholder={t("itsm.write.placeholder")}
                            value={draft()}
                            onInput={(event) => setDraft(event.currentTarget.value)}
                          />
                        </div>

                        <Show when={error()}>
                          <p class="itsm-w-error">{error()}</p>
                        </Show>

                        <div class="itsm-w-foot">
                          <button
                            type="button"
                            class="itsm-primary"
                            disabled={!canStart()}
                            aria-busy={busy()}
                            onClick={startRun}
                          >
                            <svg
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="2.2"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                            >
                              <path d="M5 12.5l4.5 4.5L19 7.5" />
                            </svg>
                            {busy() ? t("itsm.write.reading") : t("itsm.form.start")}
                          </button>
                        </div>
                      </div>
                    </article>
                  )
                }}
              </For>
            </div>
          </Show>

          <Show when={flows().length > 0}>
            <div class="itsm-sect">
              <h2>{t("itsm.flow.mine")}</h2>
              <span>{t("itsm.flow.mineMeta", { count: flows().length })}</span>
            </div>
            <div class="itsm-flows">
              <For each={flows()}>
                {(flow, index) => (
                  <article
                    class="itsm-stub"
                    data-hue={HUES[index() % HUES.length]}
                    data-flow=""
                    role="button"
                    tabindex={0}
                    onClick={() => openFlow(flow)}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" && event.key !== " ") return
                      event.preventDefault()
                      openFlow(flow)
                    }}
                  >
                    <div class="itsm-rail">
                      <span class="itsm-rail-no">{`NO.0${index() + 1}`}</span>
                      <span class="itsm-rail-mark">ITSM</span>
                    </div>
                    <div class="itsm-body">
                      <div class="itsm-stub-meta">
                        <span>
                          {flow.uses === 0 ? t("itsm.flow.unused") : t("itsm.flow.uses", { count: flow.uses })}
                        </span>
                        <span>{flowWhen(flow)}</span>
                      </div>
                      <h3>{flow.name}</h3>
                      <p class="itsm-stub-note">
                        {flow.keywords.length > 0 ? flow.keywords.join("、") : t("itsm.flow.noKeywords")}
                      </p>
                      <div class="itsm-stub-flow">
                        <For each={templates().find((item) => item.id === flow.template)?.stages ?? []}>
                          {(stage, step) => (
                            <>
                              <Show when={step() > 0}>
                                <i>→</i>
                              </Show>
                              <span>{stage.name}</span>
                            </>
                          )}
                        </For>
                      </div>
                      <Show when={deleteError()?.id === flow.id}>
                        <p class="itsm-stub-error" role="alert">
                          {deleteError()!.message}
                        </p>
                      </Show>
                      <div class="itsm-stub-foot">
                        <span class="itsm-stub-count">{nameOf(flow.template)}</span>
                        <span class="itsm-stub-foot-end">
                          <button
                            type="button"
                            class="itsm-flow-del"
                            data-arm={armed() === flow.id ? "" : undefined}
                            disabled={deleting()}
                            aria-label={armed() === flow.id ? t("itsm.flow.deleteArm") : t("itsm.flow.delete")}
                            title={armed() === flow.id ? t("itsm.flow.deleteArm") : t("itsm.flow.delete")}
                            onKeyDown={(event) => event.stopPropagation()}
                            onClick={(event) => {
                              event.stopPropagation()
                              if (armed() !== flow.id) {
                                setDeleteError(null)
                                setArmed(flow.id)
                                return
                              }
                              void deleteFlow(flow)
                            }}
                          >
                            <Show
                              when={armed() === flow.id}
                              fallback={
                                <svg
                                  viewBox="0 0 16 16"
                                  fill="none"
                                  stroke="currentColor"
                                  stroke-width="1.5"
                                  stroke-linecap="round"
                                  stroke-linejoin="round"
                                  aria-hidden="true"
                                >
                                  <path d="M2.5 4.5h11M6 4.5V3.2h4v1.3M4.2 4.5l.6 8.1h6.4l.6-8.1M6.4 7v3.8M9.6 7v3.8" />
                                </svg>
                              }
                            >
                              <svg
                                viewBox="0 0 16 16"
                                fill="none"
                                stroke="currentColor"
                                stroke-width="1.9"
                                stroke-linecap="round"
                                stroke-linejoin="round"
                                aria-hidden="true"
                              >
                                <path d="M3.2 8.4l3.1 3.1 6.5-6.9" />
                              </svg>
                            </Show>
                          </button>
                          <span class="itsm-stub-go">{t("itsm.flow.run")}</span>
                        </span>
                      </div>
                    </div>
                  </article>
                )}
              </For>
            </div>
          </Show>

        </div>
      </div>

      <Show when={history()}>
        <div class="itsm-drawer-scrim" onClick={closeDrawer} />
        <aside class="itsm-drawer" role="dialog" aria-modal="true" aria-label={t("itsm.history.title")}>
          <header class="itsm-drawer-head">
            <div class="itsm-drawer-heading">
              <Show when={detailRun()}>
                <button type="button" class="itsm-drawer-back" onClick={() => setDetailId(null)}>
                  <svg
                    viewBox="0 0 12 12"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <path d="M7 2.5 3.5 6 7 9.5" />
                  </svg>
                  {t("itsm.history.title")}
                </button>
              </Show>
              <span class="itsm-drawer-title">
                {detailRun() ? (detailRun()!.title ?? nameOf(detailRun()!.template)) : t("itsm.history.title")}
              </span>
            </div>
            <button type="button" class="itsm-drawer-close" onClick={closeDrawer}>
              <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
                <path d="M3 3l6 6M9 3l-6 6" />
              </svg>
            </button>
          </header>

          <div class="itsm-drawer-body" data-scrollable>
            <Show
              when={detailRun()}
              fallback={
                <Show when={runs().length > 0} fallback={<p class="itsm-empty">{t("itsm.history.empty")}</p>}>
                  <For each={runs()}>
                    {(run) => (
                      <button type="button" class="itsm-ledger-row" onClick={() => setDetailId(run.id)}>
                        <span class="itsm-ledger-dot" data-status={run.status} aria-hidden="true" />
                        <span class="itsm-ledger-main">
                          <span class="itsm-ledger-title">{run.title ?? nameOf(run.template)}</span>
                          <span class="itsm-ledger-meta">
                            {run.order ? `${t("itsm.history.order", { order: run.order })} · ` : ""}
                            {nameOf(run.template)}
                            {run.elapsed ? ` · ${durationText(run.elapsed)}` : ""}
                          </span>
                        </span>
                        <span class="itsm-ledger-chip" data-status={run.status}>
                          {t(`itsm.ledger.${run.status}`)}
                        </span>
                      </button>
                    )}
                  </For>
                </Show>
              }
            >
              {(run) => (
                <div class="itsm-detail">
                  <dl class="itsm-detail-meta">
                    <Show when={run().order}>
                      {(order) => (
                        <div>
                          <dt>{t("itsm.runinfo.order")}</dt>
                          <dd>{order()}</dd>
                        </div>
                      )}
                    </Show>
                    <div>
                      <dt>{t("itsm.runinfo.template")}</dt>
                      <dd>{nameOf(run().template)}</dd>
                    </div>
                    <div>
                      <dt>{t("itsm.runinfo.started")}</dt>
                      <dd>{when(run().startedAt)}</dd>
                    </div>
                    <Show when={run().elapsed !== undefined}>
                      <div>
                        <dt>{t("itsm.runinfo.elapsed")}</dt>
                        <dd>{durationText(run().elapsed)}</dd>
                      </div>
                    </Show>
                    <Show when={run().via}>
                      {(via) => (
                        <div>
                          <dt>{t("itsm.runinfo.via")}</dt>
                          <dd>{via()}</dd>
                        </div>
                      )}
                    </Show>
                  </dl>

                  <Show when={run().error}>
                    {(message) => (
                      <div class="itsm-detail-note" data-tone="error">
                        <b>{t("itsm.runinfo.failed")}</b>
                        <p>{message()}</p>
                      </div>
                    )}
                  </Show>

                  <Show when={run().needs}>
                    {(needs) => (
                      <div class="itsm-detail-note" data-tone="warn">
                        <b>{t("itsm.runinfo.needs")}</b>
                        <span>
                          {needs().step} · {needs().code}
                        </span>
                        <p>{needs().message}</p>
                      </div>
                    )}
                  </Show>

                  <Show when={run().steps.length > 0} fallback={<p class="itsm-empty">{t("itsm.runinfo.noSteps")}</p>}>
                    <div class="itsm-detail-steps">
                      <For each={run().steps}>
                        {(step) => (
                          <div class="itsm-plan-step" data-status={step.status}>
                            <span class="itsm-plan-mark" aria-hidden="true" />
                            <span class="itsm-plan-name">{step.name}</span>
                            <span class="itsm-plan-ms">
                              {step.ms ? t("itsm.run.seconds", { seconds: (step.ms / 1000).toFixed(1) }) : ""}
                            </span>
                            <Show when={stepDetail(step.detail)}>
                              {(text) => (
                                <details class="itsm-detail-json">
                                  <summary>{t("itsm.runinfo.page")}</summary>
                                  <pre>{text()}</pre>
                                </details>
                              )}
                            </Show>
                          </div>
                        )}
                      </For>
                    </div>
                  </Show>
                </div>
              )}
            </Show>
          </div>
        </aside>
      </Show>

      {/* 运行状态浮在工作区下沿：绝对定位、不参与排版，正文不会被它挤走。点它在上方弹出步骤表。 */}
      <Show when={shown()}>
        {(run) => (
          <>
            {/* 运行条上方同一块位置轮流放：缺参数 > 存流程 > 步骤表。没有遮罩，也不盖住整页。 */}
            <Show when={ask()}>
              {(question) => (
                <section class="itsm-panel" role="dialog" aria-label={question().label}>
                  <header class="itsm-panel-head">
                    <span class="itsm-panel-title">{question().label}</span>
                    <span class="itsm-panel-meta">{t("itsm.ask.paused")}</span>
                  </header>
                  <div class="itsm-panel-body itsm-panel-form">
                    <p class="itsm-panel-text">
                      {t(question().kind === "keywords" ? "itsm.ask.keywords" : "itsm.ask.text")}
                    </p>
                    <div ref={answerBox}>
                      <ui.TextInput
                        value={answerDraft()}
                        label={question().label}
                        placeholder={question().placeholder ?? t("itsm.ask.placeholder")}
                        autofocus
                        size="large"
                        onInput={setAnswerDraft}
                        onSubmit={submitAnswer}
                      />
                    </div>
                    <Show when={question().kind === "keywords"}>
                      <span class="itsm-panel-hint">{t("itsm.ask.keywordsHint")}</span>
                    </Show>
                    <Show when={error()}>
                      <p class="itsm-w-error">{error()}</p>
                    </Show>
                  </div>
                  <footer class="itsm-panel-foot">
                    <button
                      type="button"
                      class="itsm-panel-ghost"
                      disabled={stopping()}
                      aria-busy={stopping()}
                      onClick={stopRun}
                    >
                      {t("itsm.ask.cancel")}
                    </button>
                    <button
                      type="button"
                      class="itsm-primary"
                      disabled={answerDraft().trim() === "" || answering()}
                      aria-busy={answering()}
                      onClick={submitAnswer}
                    >
                      {t("itsm.ask.submit")}
                    </button>
                  </footer>
                </section>
              )}
            </Show>

            <Show when={ask() === null && panel() === "save" && saveCandidate()}>
              {(run) => (
                <section class="itsm-panel" role="dialog" aria-label={t("itsm.flow.saveTitle")}>
                  <header class="itsm-panel-head">
                    <span class="itsm-panel-title">{t("itsm.flow.saveTitle")}</span>
                    <span class="itsm-panel-meta">{run().title ?? nameOf(run().template)}</span>
                  </header>
                  <div class="itsm-panel-body itsm-panel-form">
                    <p class="itsm-panel-text">{t("itsm.flow.saveHint")}</p>
                    <ui.TextInput
                      value={flowName()}
                      label={t("itsm.flow.name")}
                      placeholder={run().title ?? nameOf(run().template)}
                      autofocus
                      size="large"
                      onInput={setFlowName}
                      onSubmit={saveFlow}
                    />
                    <Show when={flowError()}>
                      <p class="itsm-w-error">{flowError()}</p>
                    </Show>
                  </div>
                  <footer class="itsm-panel-foot">
                    <button type="button" class="itsm-panel-ghost" onClick={() => setPanel(null)}>
                      {t("itsm.flow.saveLater")}
                    </button>
                    <button
                      type="button"
                      class="itsm-primary"
                      disabled={savingFlow()}
                      aria-busy={savingFlow()}
                      onClick={saveFlow}
                    >
                      {t("itsm.flow.save")}
                    </button>
                  </footer>
                </section>
              )}
            </Show>

            <Show when={ask() === null && panel() === "queue"}>
              <div class="itsm-panel-scrim" onClick={() => setPanel(null)} />
              <div class="itsm-panel" role="dialog" aria-label={t("itsm.live.steps")}>
                <header class="itsm-panel-head">
                  <span class="itsm-panel-title">{run().title ?? nameOf(run().template)}</span>
                  <span class="itsm-panel-meta">
                    {t("itsm.live.progress", { done: doneSteps(), total: totalSteps() })}
                  </span>
                </header>

                <div class="itsm-panel-body" data-scrollable ref={planRef}>
                  <For each={plan()}>
                    {(stage) => (
                      <div class="itsm-plan-stage">
                        <Show when={stage.name}>
                          <div class="itsm-plan-stage-name">{stage.name}</div>
                        </Show>
                        <For each={stage.steps}>
                          {(step) => (
                            <div class="itsm-plan-step" data-status={step.run?.status ?? "pending"} data-step={step.id}>
                              <span class="itsm-plan-mark" aria-hidden="true" />
                              <span class="itsm-plan-name">{step.name}</span>
                              <span class="itsm-plan-ms">
                                {step.run?.ms
                                  ? t("itsm.run.seconds", { seconds: (step.run.ms / 1000).toFixed(1) })
                                  : ""}
                              </span>
                            </div>
                          )}
                        </For>
                      </div>
                    )}
                  </For>
                </div>

                <footer class="itsm-panel-foot">
                  <button
                    type="button"
                    class="itsm-panel-link"
                    onClick={() => {
                      setPanel(null)
                      openDetail(run().id)
                    }}
                  >
                    {t("itsm.live.detail")}
                  </button>
                </footer>
              </div>
            </Show>

            <section class="itsm-dock" data-status={run().status} data-open={ask() || panel() ? "" : undefined}>
              <button
                type="button"
                class="itsm-dock-open"
                aria-expanded={ask() === null && panel() === "queue"}
                onClick={() => {
                  if (ask()) return
                  setPanel(panel() === "queue" ? null : "queue")
                }}
              >
                <span
                  class="itsm-dock-ring"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={totalSteps()}
                  aria-valuenow={doneSteps()}
                  aria-label={t("itsm.live.progress", { done: doneSteps(), total: totalSteps() })}
                  style={`--itsm-deg:${progress() * 3.6}deg`}
                />
                <span class="itsm-dock-text">
                  <span class="itsm-dock-title">{run().title ?? nameOf(run().template)}</span>
                  <span class="itsm-dock-count">
                    {t("itsm.live.progress", { done: doneSteps(), total: totalSteps() })}
                  </span>
                </span>
              </button>

              <span class="itsm-dock-now" aria-live="polite">
                {run().status === "cancelled"
                  ? t("itsm.live.stopped")
                  : (currentStage()?.name ?? t(`itsm.ledger.${run().status}`))}
                <Show when={currentStep() && run().status !== "cancelled"}>
                  <em>{currentStep()!.name}</em>
                </Show>
              </span>

              <Show
                when={live()}
                fallback={
                  <span class="itsm-dock-actions">
                    <Show when={saveCandidate()}>
                      {(save) => (
                        <button
                          type="button"
                          class="itsm-dock-save"
                          data-on={panel() === "save" ? "" : undefined}
                          aria-expanded={panel() === "save"}
                          onClick={() => {
                            setFlowName(save().title ?? "")
                            setFlowError("")
                            setPanel(panel() === "save" ? null : "save")
                          }}
                        >
                          {t("itsm.flow.saveAction")}
                        </button>
                      )}
                    </Show>
                    <button
                      type="button"
                      class="itsm-stop"
                      onClick={() => {
                        setPanel(null)
                        setSettled(null)
                      }}
                    >
                      <svg
                        viewBox="0 0 12 12"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.6"
                        stroke-linecap="round"
                        aria-hidden="true"
                      >
                        <path d="M3 3l6 6M9 3l-6 6" />
                      </svg>
                      {t("itsm.common.close")}
                    </button>
                  </span>
                }
              >
                <button
                  type="button"
                  class="itsm-stop"
                  disabled={stopping() || live()?.status !== "running"}
                  aria-busy={stopping()}
                  onClick={stopRun}
                >
                  <svg viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                    <rect x="3.2" y="3.2" width="5.6" height="5.6" rx="1.3" />
                  </svg>
                  {stopping() || live()?.status !== "running" ? t("itsm.live.stopping") : t("itsm.live.stop")}
                </button>
              </Show>
            </section>
          </>
        )}
      </Show>

    </div>
  )
}

/** 解析草稿的系统提示词：只抽取、不补全，输出一行 JSON。 */
const PARSE_SYSTEM = [
  "你是 IT 工单信息抽取器。只输出一个 JSON 对象，不要代码块、不要解释。",
  'JSON 结构：{"title": string, "keywords": string[]}。',
  "title 是工单标题，动词开头、不超过 30 个汉字，例如「为张三开通堡垒机系统管理账号」。",
  "keywords 是用户在草稿里明确提到的、要关联的堡垒机资源关键词（系统名、网段、主机名、业务名）；",
  "只从草稿原文取词，不要猜测、不要补全；草稿没提资源就返回空数组。",
].join("\n")

function readParsed(reply: string) {
  const start = reply.indexOf("{")
  const end = reply.lastIndexOf("}")
  if (start < 0 || end <= start) throw new Error("no json")
  const data = JSON.parse(reply.slice(start, end + 1)) as Record<string, unknown>
  const title = typeof data.title === "string" ? data.title.trim() : ""
  const keywords = Array.isArray(data.keywords)
    ? data.keywords
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter((item) => item !== "")
    : []
  if (title === "" && keywords.length === 0) throw new Error("empty")
  return { title, keywords }
}
