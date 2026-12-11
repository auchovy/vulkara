import type { Context } from "@vulkara/vix/gui"
import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import arena from "../arena/tank-arena.html" with { type: "text" }
import { TankArena } from "../src/rpc.js"

// Bun 的全局类型把 .html 声明成 HTMLBundle；构建脚本用 `type: "text"` 把它换成页面源码字符串，
// 所以按运行时实际类型收窄一次，下面的 srcdoc 才是对的。
const ARENA = arena as unknown as string

type PageProps = {
  readonly ctx: Context
}

/** 窗口侧直接连本机服务端：`ServerRef.client` 就是这个地址的完整客户端。 */
function makeClient(ctx: Context) {
  return ctx.servers.get("sidecar")?.client.rpc(TankArena.Definition)
}

type Api = NonNullable<ReturnType<typeof makeClient>>

type Entry =
  | { readonly kind: "character"; readonly character: TankArena.Character }
  | { readonly kind: "job"; readonly job: TankArena.Job }

type JobEntry = Extract<Entry, { kind: "job" }>

type Translate = (key: string, params?: Record<string, string | number>) => string

/**
 * 一级导航页：上面是工具条和角色条，下面是游戏本身。
 *
 * 游戏跑在 `srcdoc` 的沙箱 iframe 里，名单通过 `postMessage` 送进去。名单只在待开始阶段同步，
 * 开赛后不再改 iframe，免得 `applyRoster` 把正在进行的比赛清掉。
 */
export function Page(props: PageProps) {
  const ctx = props.ctx
  const t: Translate = (key, params) => ctx.t(key, params)

  const [snapshot, setSnapshot] = createSignal<TankArena.Snapshot>()
  const [error, setError] = createSignal("")
  const [problems, setProblems] = createSignal<Record<string, string>>({})
  const [ready, setReady] = createSignal(false)
  let frame: HTMLIFrameElement | undefined
  // 信号而不是普通变量：开赛后按钮要换成「重新开始」。
  const [started, setStarted] = createSignal(false)

  const client = () => makeClient(ctx)
  const characters = () => snapshot()?.characters ?? []
  const jobs = () => snapshot()?.jobs ?? []
  const max = () => snapshot()?.max ?? 8
  const full = () => characters().length + jobs().length >= max()
  const canStart = () => characters().length >= 2

  const entries = createMemo<Entry[]>(() =>
    [
      ...characters().map((character) => ({ at: character.createdAt, entry: { kind: "character" as const, character } })),
      ...jobs().map((job) => ({ at: job.startedAt, entry: { kind: "job" as const, job } })),
    ]
      .sort((a, b) => a.at - b.at)
      .map((item) => item.entry),
  )

  createEffect(() => {
    const api = client()
    const abort = new AbortController()
    onCleanup(() => abort.abort())
    if (!api) return
    void listen(api, abort.signal)
  })

  createEffect(() => {
    const list = characters()
    if (!ready() || started()) return
    post({ type: "roster", characters: list.map((character) => ({ name: character.name, color: character.color, source: character.source })) })
  })

  onMount(() => {
    window.addEventListener("message", receive)
    onCleanup(() => window.removeEventListener("message", receive))
  })

  async function listen(api: Api, signal: AbortSignal) {
    while (!signal.aborted) {
      try {
        setSnapshot(await api.snapshot({}, { signal }))
        setError("")
        for await (const event of api.events.subscribe("changed", { signal })) {
          setSnapshot(event.data)
        }
      } catch (cause) {
        if (signal.aborted) return
        setError(describe(cause))
      }
      if (signal.aborted) return
      await sleep(1500, signal)
    }
  }

  function receive(event: MessageEvent) {
    if (event.source !== frame?.contentWindow) return
    const payload = event.data as { source?: string; type?: string; data?: unknown } | undefined
    if (!payload || payload.source !== "tank-arena") return

    if (payload.type === "ready") {
      setReady(true)
      return
    }
    if (payload.type !== "roster") return
    const info = payload.data as { problems?: ReadonlyArray<{ name: string; error: string }> } | undefined
    setProblems(Object.fromEntries((info?.problems ?? []).map((problem) => [problem.name, problem.error])))
  }

  function post(message: Record<string, unknown>) {
    frame?.contentWindow?.postMessage({ source: "tank-arena-host", ...message }, "*")
  }

  function start() {
    if (!canStart()) return
    setStarted(true)
    setProblems({})
    post({ type: "roster", characters: characters().map((character) => ({ name: character.name, color: character.color, source: character.source })) })
    post({ type: "start" })
  }

  function remove(id: string) {
    const api = client()
    if (!api) return
    void api.remove({ id }).catch((cause) => setError(describe(cause)))
  }

  async function removeCharacter(id: string, name: string) {
    const confirmed = await ctx.dialogs.confirm({
      title: t("arena.remove.title", { name }),
      description: t("arena.remove.description"),
      confirm: t("arena.remove.confirm"),
      danger: true,
    })
    if (confirmed) remove(id)
  }

  function retry(id: string) {
    const api = client()
    if (!api) return
    void api.retry({ id }).catch((cause) => setError(describe(cause)))
  }

  /** 角色会话就在本机服务端上；打开它，用户能自己看模型怎么改脚本。 */
  function openSession(sessionID: string) {
    const server = ctx.servers.get("sidecar")
    if (!server) return
    ctx.tabs.open({ server: server.id, id: sessionID }, { focus: true })
  }

  function openCreate() {
    ctx.dialogs.open((dialog) => (
      <CreateDialog
        ctx={ctx}
        api={client}
        max={max()}
        onOpenSession={openSession}
        onDone={() => dialog.close()}
      />
    ))
  }

  /**
   * 退出全屏：走应用自己的返回栈，回到进入竞技场之前的地方。窗口每次都是从首页加载的，
   * 返回栈至少有一项，所以这条路一定退得出去。
   */
  function leave() {
    if (!ctx.commands.run("common.goBack")) ctx.commands.run("destination.home")
  }

  const failedCount = () => Object.keys(problems()).length

  return (
    <div class="arena-page">
      <ctx.ui.WindowBar class="arena-bar">
        <span class="arena-brand">{t("arena.title")}</span>
        <Show when={error()}>
          <span class="arena-problems" role="alert">
            {error()}
          </span>
        </Show>
        <Show when={!error() && failedCount() > 0}>
          <span class="arena-problems">{t("arena.problems", { count: failedCount() })}</span>
        </Show>
        <Show when={snapshot()} fallback={<span class="arena-count">{t("arena.offline")}</span>}>
          <span class="arena-count">{t("arena.roster.count", { count: characters().length, max: max() })}</span>
        </Show>
        <div class="arena-actions">
          <button class="arena-action" type="button" disabled={full()} onClick={openCreate}>
            {t("arena.create")}
          </button>
          <button class="arena-action" data-variant="primary" type="button" disabled={!canStart()} onClick={start}>
            {started() ? t("arena.restart") : t("arena.start")}
          </button>
          <button class="arena-action" type="button" onClick={leave}>
            {t("arena.exit")}
          </button>
        </div>
      </ctx.ui.WindowBar>

      <section class="arena-roster" aria-label={t("arena.roster.count", { count: characters().length, max: max() })}>
        <Show when={entries().length > 0} fallback={<p class="arena-roster-empty">{t("arena.roster.empty")}</p>}>
          <For each={entries()}>
            {(entry) => (
              <Show
                when={entry.kind === "character" ? entry.character : undefined}
                fallback={
                  <JobCard
                    ctx={ctx}
                    t={t}
                    job={(entry as JobEntry).job}
                    max={max()}
                    onRetry={retry}
                    onRemove={remove}
                    onOpen={openSession}
                  />
                }
              >
                {(character) => (
                  <CharacterCard
                    t={t}
                    character={character()}
                    problem={problems()[character().name]}
                    onOpen={() => openSession(character().sessionID)}
                    onRemove={() => removeCharacter(character().id, character().name)}
                  />
                )}
              </Show>
            )}
          </For>
        </Show>
        <Show when={snapshot() !== undefined && !canStart()}>
          <span class="arena-hint">{t("arena.needTwo")}</span>
        </Show>
      </section>

      <div class="arena-stage">
        <iframe
          ref={(element) => {
            frame = element
          }}
          class="arena-frame"
          title={t("arena.title")}
          sandbox="allow-scripts"
          srcdoc={ARENA}
        />
      </div>
    </div>
  )
}

function CharacterCard(props: {
  readonly t: Translate
  readonly character: TankArena.Character
  readonly problem: string | undefined
  readonly onOpen: () => void
  readonly onRemove: () => void
}) {
  return (
    <div class="arena-card" data-state={props.problem ? "failed" : "ready"}>
      <span class="arena-card-dot" style={{ background: props.character.color }} />
      <div class="arena-card-text">
        <span class="arena-card-name" title={props.character.name}>
          {props.character.name}
        </span>
        <span class="arena-card-meta" title={props.problem ?? props.character.modelLabel}>
          {props.problem ? props.t("arena.game.problem", { detail: props.problem }) : props.character.modelLabel}
        </span>
      </div>
      <button class="arena-card-x" type="button" aria-label={props.t("arena.openSession")} onClick={props.onOpen}>
        ↗
      </button>
      <button class="arena-card-x" type="button" aria-label={props.t("arena.remove")} onClick={props.onRemove}>
        ×
      </button>
    </div>
  )
}

function JobCard(props: {
  readonly ctx: Context
  readonly t: Translate
  readonly job: TankArena.Job
  readonly max: number
  readonly onRetry: (id: string) => void
  readonly onRemove: (id: string) => void
  readonly onOpen: (sessionID: string) => void
}) {
  const failed = () => props.job.state === "failed"
  const status = () => {
    if (failed()) return failureText(props.t, props.job.failure ?? { kind: "unknown" }, props.max)
    return props.t("arena.job.running")
  }

  return (
    <div class="arena-card" data-state={failed() ? "failed" : "job"}>
      <span class="arena-card-spinner">
        <Show when={!failed()}>
          <props.ctx.ui.Loader size="small" />
        </Show>
        <Show when={failed()}>×</Show>
      </span>
      <div class="arena-card-text">
        <span class="arena-card-name" title={props.job.name}>
          {props.job.name}
        </span>
        <span class="arena-card-meta" title={status()}>
          {status()}
        </span>
      </div>
      <Show when={failed()}>
        <button
          class="arena-card-x"
          type="button"
          aria-label={props.t("arena.retry")}
          onClick={() => props.onRetry(props.job.id)}
        >
          ↻
        </button>
      </Show>
      <button
        class="arena-card-x"
        type="button"
        aria-label={props.t("arena.openSession")}
        onClick={() => props.onOpen(props.job.sessionID)}
      >
        ↗
      </button>
      <button
        class="arena-card-x"
        type="button"
        aria-label={props.t("arena.remove")}
        onClick={() => props.onRemove(props.job.id)}
      >
        ×
      </button>
    </div>
  )
}

function CreateDialog(props: {
  readonly ctx: Context
  readonly api: () => Api | undefined
  readonly max: number
  readonly onOpenSession: (sessionID: string) => void
  readonly onDone: () => void
}) {
  const ctx = props.ctx
  const t: Translate = (key, params) => ctx.t(key, params)

  const [name, setName] = createSignal("")
  const [query, setQuery] = createSignal("")
  const [models, setModels] = createSignal<readonly TankArena.ModelChoice[]>([])
  const [selected, setSelected] = createSignal<TankArena.ModelChoice>()
  const [loading, setLoading] = createSignal(true)
  const [loadError, setLoadError] = createSignal("")
  const [sending, setSending] = createSignal(false)
  const [failure, setFailure] = createSignal<TankArena.Failure>()

  const LIMIT = 80

  const matches = createMemo(() => {
    const needle = query().trim().toLowerCase()
    return needle ? models().filter((model) => model.name.toLowerCase().includes(needle)) : models()
  })
  const visible = () => matches().slice(0, LIMIT)

  const isSelected = (model: TankArena.ModelChoice) =>
    selected()?.providerID === model.providerID && selected()?.modelID === model.modelID

  onMount(() => {
    const api = props.api()
    if (!api) {
      setLoading(false)
      setLoadError(t("arena.offline"))
      return
    }
    void api
      .models({})
      .then((list) => {
        setModels(list)
        setSelected(list[0])
        setLoading(false)
      })
      .catch(() => {
        setLoading(false)
        setLoadError(t("arena.dialog.loadFailed"))
      })
  })

  async function submit() {
    const model = selected()
    const api = props.api()
    if (!model || !api || sending()) return
    setSending(true)
    setFailure(undefined)
    try {
      const result = await api.create({ name: name().trim(), providerID: model.providerID, modelID: model.modelID })
      if (result.failure) {
        setFailure(result.failure)
        setSending(false)
        return
      }
      if (result.sessionID) props.onOpenSession(result.sessionID)
      props.onDone()
    } catch (cause) {
      setFailure({ kind: "unknown", detail: describe(cause) })
      setSending(false)
    }
  }

  return (
    <ctx.ui.Dialog
      title={t("arena.dialog.title")}
      description={t("arena.dialog.description")}
      size="large"
      footer={
        <>
          <ctx.ui.Button variant="ghost" onClick={props.onDone}>
            {t("arena.dialog.cancel")}
          </ctx.ui.Button>
          <ctx.ui.Button variant="contrast" disabled={!selected() || sending()} busy={sending()} onClick={() => void submit()}>
            {sending() ? t("arena.dialog.sending") : t("arena.dialog.submit")}
          </ctx.ui.Button>
        </>
      }
    >
      <div class="arena-form">
        <div class="arena-field">
          <span class="arena-label">{t("arena.dialog.name")}</span>
          <ctx.ui.TextInput
            value={name()}
            onInput={setName}
            label={t("arena.dialog.name")}
            placeholder={selected()?.name ?? ""}
            size="large"
            autofocus
            onSubmit={() => void submit()}
          />
          <span class="arena-field-hint">{t("arena.dialog.nameHint")}</span>
        </div>

        <div class="arena-field">
          <span class="arena-label">{t("arena.dialog.model")}</span>
          <ctx.ui.TextInput
            value={query()}
            onInput={setQuery}
            label={t("arena.dialog.search")}
            placeholder={t("arena.dialog.search")}
            type="search"
          />
          <Show when={!loading()} fallback={<div class="arena-note">{t("arena.dialog.loading")}</div>}>
            <Show when={!loadError()} fallback={<div class="arena-error" role="alert">{loadError()}</div>}>
              <Show when={models().length > 0} fallback={<div class="arena-note">{t("arena.dialog.empty")}</div>}>
                <div class="arena-models" role="listbox" aria-label={t("arena.dialog.model")}>
                  <For each={visible()}>
                    {(model) => (
                      <button
                        type="button"
                        class="arena-model"
                        role="option"
                        aria-selected={isSelected(model)}
                        onClick={() => setSelected(model)}
                      >
                        <span class="arena-model-provider">{providerOf(model.name)}</span>
                        <span class="arena-model-name">{modelOf(model.name)}</span>
                        <span class="arena-model-check">
                          <Show when={isSelected(model)}>
                            <ctx.ui.Icon name="check" size="small" />
                          </Show>
                        </span>
                      </button>
                    )}
                  </For>
                </div>
                <Show when={matches().length > LIMIT}>
                  <span class="arena-field-hint">{t("arena.dialog.more", { count: LIMIT })}</span>
                </Show>
              </Show>
            </Show>
          </Show>
        </div>

        <Show when={failure()}>{(value) => <div class="arena-error" role="alert">{failureText(t, value(), props.max)}</div>}</Show>
      </div>
    </ctx.ui.Dialog>
  )
}

/** 名单里的模型是「提供商/模型」，显示时拆成两段，按第一个斜杠切。 */
function providerOf(label: string) {
  const index = label.indexOf("/")
  return index < 0 ? "" : label.slice(0, index)
}

function modelOf(label: string) {
  const index = label.indexOf("/")
  return index < 0 ? label : label.slice(index + 1)
}

function failureText(t: Translate, failure: TankArena.Failure, max: number) {
  switch (failure.kind) {
    case "duplicate":
      return t("arena.failure.duplicate", { name: failure.detail ?? "" })
    case "full":
      return t("arena.failure.full", { max })
    case "model":
      return t("arena.failure.model")
    default:
      return t(`arena.failure.${failure.kind}`, { detail: failure.detail ?? "" })
  }
}

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true },
    )
  })
}

function describe(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause)
}
