import { SettingsPage, Style } from "@vulkara/vix/gui"
import type { Context } from "@vulkara/vix/gui"
import { For, Show, createSignal } from "solid-js"
import { Status, useHytim } from "../shared/components.js"
import type { Hytim } from "../shared/components.js"
import type { HytimState } from "../shared/contract.js"
import { text } from "../shared/i18n.js"
import { css } from "../shared/styles.js"

const ROLES = ["it-ops", "tech-support", "engineering", "management", "business", "other"] as const
const SCENES = ["troubleshoot", "task-intake", "duty-alerts", "ticket-close", "meeting", "no-miss"] as const
const SCOPES = ["off", "whitelist", "all"] as const

type Scene = (typeof SCENES)[number]

/**
 * 设置页：一个页面、六组。数据全部来自主进程推送的 state，写操作走 Ipc 并即时生效。
 */
export function registerSettings(ctx: Context) {
  ctx.add(Style, css)
  ctx.add(SettingsPage, {
    id: "hytim",
    get title() {
      return text(ctx, "hytim.settings.title")
    },
    icon: "speech-bubble",
    entries: [
      { id: "hytim-account", title: text(ctx, "hytim.account.identity"), keywords: "账号 登录 bridge 连接" },
      { id: "hytim-bridge", title: text(ctx, "hytim.account.bridge"), keywords: "bridge 消息 连接" },
      { id: "hytim-role", title: text(ctx, "hytim.role.title"), keywords: "角色 场景" },
      { id: "hytim-autopilot", title: text(ctx, "hytim.capability.autopilot"), keywords: "自动回复 白名单" },
      { id: "hytim-cost", title: text(ctx, "hytim.section.cost"), keywords: "间隔 批量 模型 成本" },
      { id: "hytim-knowledge", title: text(ctx, "hytim.section.knowledge"), keywords: "知识库 目录 mcp" },
      { id: "hytim-style", title: text(ctx, "hytim.section.style"), keywords: "风格 说话" },
      { id: "hytim-privacy", title: text(ctx, "hytim.section.privacy"), keywords: "数据 密码 清空" },
    ],
    render: () => <Settings ctx={ctx} />,
  })
}

function Settings(props: { ctx: Context }) {
  const hytim = useHytim(props.ctx)

  return (
    <props.ctx.ui.SettingsLayout title={text(props.ctx, "hytim.settings.title")} description={text(props.ctx, "hytim.settings.description")}>
      <Show when={hytim.error()}>{(message) => <div class="hytim-error">{message()}</div>}</Show>
      <Show
        when={hytim.state()?.profile !== undefined && hytim.state()?.profile !== null}
        fallback={<props.ctx.ui.SettingsSection>{hytim.state() === undefined ? <LoadingRow hytim={hytim} /> : <ErrorRow hytim={hytim} />}</props.ctx.ui.SettingsSection>}
      >
        <AccountSection hytim={hytim} />
        <BehaviorSection hytim={hytim} />
        <CostSection hytim={hytim} />
        <KnowledgeSection hytim={hytim} />
        <StyleSection hytim={hytim} />
        <PrivacySection hytim={hytim} />
      </Show>
    </props.ctx.ui.SettingsLayout>
  )
}

function LoadingRow(props: { hytim: Hytim }) {
  return (
    <props.hytim.ctx.ui.SettingsRow title={text(props.hytim.ctx, "hytim.settings.state.loading")}>
      <props.hytim.ctx.ui.Loader size="small" />
    </props.hytim.ctx.ui.SettingsRow>
  )
}

function ErrorRow(props: { hytim: Hytim }) {
  return (
    <props.hytim.ctx.ui.SettingsRow
      title={text(props.hytim.ctx, "hytim.settings.state.error", { message: props.hytim.error() ?? props.hytim.state()?.error ?? "" })}
    >
      <props.hytim.ctx.ui.Button variant="neutral" onClick={() => void props.hytim.run("refresh", () => props.hytim.client.refresh())}>
        {text(props.hytim.ctx, "hytim.common.retry")}
      </props.hytim.ctx.ui.Button>
    </props.hytim.ctx.ui.SettingsRow>
  )
}

function snapshotOf(hytim: Hytim): HytimState | undefined {
  return hytim.state()
}

function AccountSection(props: { hytim: Hytim }) {
  const hytim = props.hytim
  const ui = hytim.ctx.ui
  const [pathDraft, setPathDraft] = createSignal<string | undefined>()
  const bridge = () => snapshotOf(hytim)?.bridge
  const login = () => snapshotOf(hytim)?.account
  const logins = () => snapshotOf(hytim)?.logins ?? []
  const bridgeState = () => bridge()?.state ?? "stopped"
  const running = () => bridgeState() === "ready"
  const moving = () => bridgeState() === "connecting" || bridgeState() === "restarting"

  const bridgeLabel = () => {
    const state = bridgeState()
    if (state === "ready") return text(hytim.ctx, "hytim.account.bridge.ready")
    if (state === "connecting") return text(hytim.ctx, "hytim.account.bridge.connecting")
    if (state === "restarting") return text(hytim.ctx, "hytim.account.bridge.restarting")
    if (state === "failed") return text(hytim.ctx, "hytim.account.bridge.failed")
    return text(hytim.ctx, "hytim.account.bridge.stopped")
  }

  return (
    <ui.SettingsSection title={text(hytim.ctx, "hytim.section.account")}>
      <ui.SettingsRow
        id="hytim-account"
        title={login()?.displayName ?? text(hytim.ctx, "hytim.account.identity.unbound")}
        description={login() === null ? text(hytim.ctx, "hytim.account.identity.description") : `${login()?.account ?? ""} · ${departmentOf(hytim)}`}
      >
        <Show
          when={logins().length > 1}
          fallback={<span class="hytim-inline-note">{login()?.compId ?? ""}</span>}
        >
          <ui.Select
            label={text(hytim.ctx, "hytim.account.pick")}
            value={login()?.account}
            options={logins().map((item) => ({ value: item.account, label: `${item.displayName} · ${item.account}` }))}
            onChange={(account) => void hytim.run("account", () => hytim.client.selectAccount({ account }))}
          />
        </Show>
      </ui.SettingsRow>

      <ui.SettingsRow id="hytim-bridge" title={text(hytim.ctx, "hytim.account.bridge")} description={text(hytim.ctx, "hytim.account.bridge.description")}>
        <div style={{ display: "flex", "align-items": "center", gap: "calc(var(--spacing) * 2)" }}>
          <Status state={bridgeState()} label={bridgeLabel()} />
          <ui.Button
            size="small"
            variant={running() ? "neutral" : "contrast"}
            busy={moving() || hytim.busy() === "bridge"}
            onClick={() => void hytim.run("bridge", () => hytim.client.bridge({ action: running() ? "stop" : "start" }))}
          >
            {running()
              ? text(hytim.ctx, "hytim.account.bridge.stop")
              : bridgeState() === "failed"
                ? text(hytim.ctx, "hytim.account.bridge.reconnect")
                : text(hytim.ctx, "hytim.account.bridge.start")}
          </ui.Button>
        </div>
      </ui.SettingsRow>

      <Show when={bridge()?.lastError}>
        {(error) => <ui.SettingsRow title={text(hytim.ctx, "hytim.account.bridge.error")} description={error()} />}
      </Show>

      <ui.SettingsRow title={text(hytim.ctx, "hytim.account.bridge.path")} description={text(hytim.ctx, "hytim.account.bridge.path.description")}>
        <ui.TextInput
          label={text(hytim.ctx, "hytim.account.bridge.path")}
          placeholder={text(hytim.ctx, "hytim.account.bridge.path.placeholder")}
          value={pathDraft() ?? snapshotOf(hytim)?.bridgePath ?? ""}
          onInput={setPathDraft}
          onSubmit={(value) => {
            setPathDraft(undefined)
            void hytim.run("bridge-path", () => hytim.client.setLocation({ bridgePath: value.trim() }))
          }}
        />
      </ui.SettingsRow>

      <ui.SettingsRow title={text(hytim.ctx, "hytim.account.root")} description={text(hytim.ctx, "hytim.account.root.description")}>
        <span class="hytim-inline-note">{snapshotOf(hytim)?.chfileRoot ?? ""}</span>
      </ui.SettingsRow>
    </ui.SettingsSection>
  )
}

function departmentOf(hytim: Hytim) {
  const department = snapshotOf(hytim)?.department ?? ""
  return department.length > 0 ? department : text(hytim.ctx, "hytim.account.department.unknown")
}

function CapabilityRow(props: {
  hytim: Hytim
  title: string
  description: string
  checked: boolean
  onChange: (enabled: boolean) => void
}) {
  const ui = props.hytim.ctx.ui
  return (
    <ui.SettingsRow title={props.title} description={props.description}>
      <ui.Switch label={props.title} hideLabel checked={props.checked} onChange={props.onChange} />
    </ui.SettingsRow>
  )
}

function BehaviorSection(props: { hytim: Hytim }) {
  const hytim = props.hytim
  const ui = hytim.ctx.ui
  const profile = () => snapshotOf(hytim)?.profile
  const [peopleQuery, setPeopleQuery] = createSignal("")
  const [people, setPeople] = createSignal<readonly { account: string; name: string; department: string; remark: string }[]>([])
  const [searching, setSearching] = createSignal(false)
  const scope = () => profile()?.capabilities.autopilot.scope ?? "off"
  const whitelist = () => profile()?.capabilities.autopilot.whitelist ?? []

  const search = async () => {
    setSearching(true)
    const result = await hytim.run("people", () => hytim.client.people({ query: peopleQuery(), limit: 12 }))
    setSearching(false)
    if (result !== undefined) setPeople(result)
  }

  const addPerson = (account: string) => {
    if (whitelist().includes(account)) return
    void hytim.patch({ capabilities: { autopilot: { whitelist: [...whitelist(), account] } } })
  }

  const removePerson = (account: string) => {
    void hytim.patch({ capabilities: { autopilot: { whitelist: whitelist().filter((item) => item !== account) } } })
  }

  return (
    <ui.SettingsSection title={text(hytim.ctx, "hytim.section.behavior")}>
      <ui.SettingsRow id="hytim-role" title={text(hytim.ctx, "hytim.role.title")} description={text(hytim.ctx, "hytim.role.description")}>
        <ui.Select
          label={text(hytim.ctx, "hytim.role.title")}
          value={profile()?.role}
          options={ROLES.map((role) => ({ value: role, label: text(hytim.ctx, `hytim.role.${role}`) }))}
          onChange={(role) => void hytim.patch({ role })}
        />
      </ui.SettingsRow>

      <For each={SCENES}>
        {(scene) => (
          <ui.SettingsRow title={text(hytim.ctx, `hytim.scene.${scene}`)} description={text(hytim.ctx, `hytim.scene.${scene}.description`)}>
            <ui.Switch
              label={text(hytim.ctx, `hytim.scene.${scene}`)}
              hideLabel
              checked={profile()?.scenes.includes(scene) === true}
              onChange={(checked) => void hytim.patch({ scenes: toggleScene(profile()?.scenes ?? [], scene, checked) })}
            />
          </ui.SettingsRow>
        )}
      </For>

      <ui.SettingsRow
        title={text(hytim.ctx, "hytim.capability.digest")}
        description={text(hytim.ctx, "hytim.capability.digest.description")}
      >
        <ui.Switch
          label={text(hytim.ctx, "hytim.capability.digest")}
          hideLabel
          checked={profile()?.capabilities.digest.enabled === true}
          onChange={(enabled) => void hytim.patch({ capabilities: { digest: { enabled } } })}
        />
      </ui.SettingsRow>

      <CapabilityRow
        hytim={hytim}
        title={text(hytim.ctx, "hytim.capability.tasks")}
        description={text(hytim.ctx, "hytim.capability.tasks.description")}
        checked={profile()?.capabilities.tasks.enabled === true}
        onChange={(enabled) => void hytim.patch({ capabilities: { tasks: { enabled } } })}
      />
      <CapabilityRow
        hytim={hytim}
        title={text(hytim.ctx, "hytim.capability.reminders")}
        description={text(hytim.ctx, "hytim.capability.reminders.description")}
        checked={profile()?.capabilities.reminders.enabled === true}
        onChange={(enabled) => void hytim.patch({ capabilities: { reminders: { enabled } } })}
      />
      <CapabilityRow
        hytim={hytim}
        title={text(hytim.ctx, "hytim.capability.knowledge")}
        description={text(hytim.ctx, "hytim.capability.knowledge.description")}
        checked={profile()?.capabilities.knowledge.enabled === true}
        onChange={(enabled) => void hytim.patch({ capabilities: { knowledge: { enabled } } })}
      />
      <CapabilityRow
        hytim={hytim}
        title={text(hytim.ctx, "hytim.capability.drafts")}
        description={text(hytim.ctx, "hytim.capability.drafts.description")}
        checked={profile()?.capabilities.drafts.enabled === true}
        onChange={(enabled) => void hytim.patch({ capabilities: { drafts: { enabled } } })}
      />
      <CapabilityRow
        hytim={hytim}
        title={text(hytim.ctx, "hytim.capability.style")}
        description={text(hytim.ctx, "hytim.capability.style.description")}
        checked={profile()?.capabilities.style.enabled === true}
        onChange={(enabled) => void hytim.patch({ capabilities: { style: { enabled } } })}
      />

      <ui.SettingsRow
        id="hytim-autopilot"
        title={text(hytim.ctx, "hytim.capability.autopilot")}
        description={text(hytim.ctx, "hytim.capability.autopilot.description")}
      >
        <ui.Switch
          label={text(hytim.ctx, "hytim.capability.autopilot")}
          hideLabel
          checked={profile()?.capabilities.autopilot.enabled === true}
          onChange={(enabled) => void hytim.patch({ capabilities: { autopilot: { enabled } } })}
        />
      </ui.SettingsRow>

      <ui.SettingsRow title={text(hytim.ctx, "hytim.autopilot.scope")} description={text(hytim.ctx, "hytim.autopilot.scope.description")}>
        <ui.Select
          label={text(hytim.ctx, "hytim.autopilot.scope")}
          value={scope()}
          options={SCOPES.map((value) => ({ value, label: text(hytim.ctx, `hytim.autopilot.${value}`) }))}
          onChange={(value) =>
            void hytim.patch({ capabilities: { autopilot: { scope: value, enabled: value !== "off" } } })
          }
        />
      </ui.SettingsRow>

      <Show when={(profile()?.capabilities.autopilot.enabled ?? false) && scope() !== "off"}>
        <ui.SettingsRow title={text(hytim.ctx, "hytim.autopilot.whitelist.title")} description={text(hytim.ctx, "hytim.autopilot.whitelist.description")}>
          <div style={{ display: "flex", "align-items": "center", gap: "calc(var(--spacing) * 2)" }}>
            <ui.TextInput
              label={text(hytim.ctx, "hytim.autopilot.whitelist.search")}
              placeholder={text(hytim.ctx, "hytim.autopilot.whitelist.search")}
              value={peopleQuery()}
              onInput={setPeopleQuery}
              onSubmit={() => void search()}
            />
            <ui.Button size="small" busy={searching()} onClick={() => void search()}>
              {text(hytim.ctx, "hytim.autopilot.whitelist.search")}
            </ui.Button>
          </div>
        </ui.SettingsRow>

        <Show when={people().length > 0}>
          <For each={people()}>
            {(person) => (
              <ui.SettingsRow
                title={person.name}
                description={[person.account, person.department, person.remark].filter(Boolean).join(" · ")}
              >
                <ui.Button
                  size="small"
                  variant="ghost"
                  disabled={whitelist().includes(person.account)}
                  onClick={() => addPerson(person.account)}
                >
                  {text(hytim.ctx, "hytim.autopilot.whitelist.add")}
                </ui.Button>
              </ui.SettingsRow>
            )}
          </For>
        </Show>

        <Show
          when={whitelist().length > 0}
          fallback={<ui.SettingsRow title={text(hytim.ctx, "hytim.autopilot.whitelist.empty")} />}
        >
          <For each={whitelist()}>
            {(account) => (
              <ui.SettingsRow title={account}>
                <ui.Button size="small" variant="ghost-muted" onClick={() => removePerson(account)}>
                  {text(hytim.ctx, "hytim.autopilot.whitelist.remove")}
                </ui.Button>
              </ui.SettingsRow>
            )}
          </For>
        </Show>
      </Show>
    </ui.SettingsSection>
  )
}

function CostSection(props: { hytim: Hytim }) {
  const hytim = props.hytim
  const ui = hytim.ctx.ui
  const profile = () => snapshotOf(hytim)?.profile
  const [interval, setInterval] = createSignal<string | undefined>()
  const [batch, setBatch] = createSignal<string | undefined>()
  const [model, setModel] = createSignal<string | undefined>()
  const intervalValue = () => profile()?.cost.analysisIntervalMinutes ?? 30
  const batchValue = () => profile()?.cost.batchSize ?? 50
  const runs = () => Math.max(1, Math.round((24 * 60) / intervalValue()))
  const total = () => runs() * batchValue()

  return (
    <ui.SettingsSection title={text(hytim.ctx, "hytim.section.cost")}>
      <ui.SettingsRow id="hytim-cost" title={text(hytim.ctx, "hytim.cost.interval")} description={text(hytim.ctx, "hytim.cost.interval.description")}>
        <ui.TextInput
          label={text(hytim.ctx, "hytim.cost.interval")}
          value={interval() ?? String(intervalValue())}
          onInput={setInterval}
          onSubmit={(value) => {
            setInterval(undefined)
            const parsed = Number.parseInt(value, 10)
            if (Number.isFinite(parsed)) void hytim.patch({ cost: { analysisIntervalMinutes: clamp(parsed, 1, 1440) } })
          }}
        />
      </ui.SettingsRow>

      <ui.SettingsRow title={text(hytim.ctx, "hytim.cost.batch")} description={text(hytim.ctx, "hytim.cost.batch.description")}>
        <ui.TextInput
          label={text(hytim.ctx, "hytim.cost.batch")}
          value={batch() ?? String(batchValue())}
          onInput={setBatch}
          onSubmit={(value) => {
            setBatch(undefined)
            const parsed = Number.parseInt(value, 10)
            if (Number.isFinite(parsed)) void hytim.patch({ cost: { batchSize: clamp(parsed, 5, 500) } })
          }}
        />
      </ui.SettingsRow>

      <ui.SettingsRow title={text(hytim.ctx, "hytim.cost.model")} description={text(hytim.ctx, "hytim.cost.model.description")}>
        <ui.TextInput
          label={text(hytim.ctx, "hytim.cost.model")}
          placeholder={text(hytim.ctx, "hytim.cost.model.placeholder")}
          value={model() ?? profile()?.cost.model ?? ""}
          onInput={setModel}
          onSubmit={(value) => {
            setModel(undefined)
            void hytim.patch({ cost: { model: value.trim() } })
          }}
        />
      </ui.SettingsRow>

      <ui.SettingsRow
        title={text(hytim.ctx, "hytim.cost.estimate")}
        description={text(hytim.ctx, "hytim.cost.estimate.description", { runs: runs(), batch: batchValue(), total: total() })}
      />

      <ui.SettingsRow
        title={text(hytim.ctx, "hytim.cost.model.usage")}
        description={text(hytim.ctx, "hytim.cost.model.usage.description")}
      />
    </ui.SettingsSection>
  )
}

function KnowledgeSection(props: { hytim: Hytim }) {
  const hytim = props.hytim
  const ui = hytim.ctx.ui
  const profile = () => snapshotOf(hytim)?.profile
  const paths = () => profile()?.knowledge.paths ?? []
  const tools = () => profile()?.knowledge.mcpTools ?? []
  const knowledge = () => snapshotOf(hytim)?.knowledge

  const addPath = async () => {
    const picked = (await hytim.ctx.desktop?.pick({ directory: true, title: text(hytim.ctx, "hytim.knowledge.paths.add") }))?.[0]
    const value = picked?.trim() ?? ""
    if (value.length === 0 || paths().includes(value)) return
    void hytim.patch({ knowledge: { paths: [...paths(), value] } })
  }

  const addTool = async () => {
    const value = (
      await hytim.ctx.dialogs.prompt({
        title: text(hytim.ctx, "hytim.knowledge.mcp.add"),
        placeholder: text(hytim.ctx, "hytim.knowledge.mcp.placeholder"),
      })
    )?.trim()
    if (value === undefined || value.length === 0 || tools().includes(value)) return
    void hytim.patch({ knowledge: { mcpTools: [...tools(), value] } })
  }

  return (
    <ui.SettingsSection title={text(hytim.ctx, "hytim.section.knowledge")}>
      <ui.SettingsRow id="hytim-knowledge" title={text(hytim.ctx, "hytim.knowledge.builtin")} description={text(hytim.ctx, "hytim.knowledge.builtin.description")}>
        <ui.Switch
          label={text(hytim.ctx, "hytim.knowledge.builtin")}
          hideLabel
          checked={profile()?.knowledge.builtin === true}
          onChange={(builtin) => void hytim.patch({ knowledge: { builtin } })}
        />
      </ui.SettingsRow>

      <ui.SettingsRow
        title={text(hytim.ctx, "hytim.knowledge.paths")}
        description={text(hytim.ctx, "hytim.knowledge.paths.description")}
      >
        <ui.Button size="small" onClick={() => void addPath()}>
          {text(hytim.ctx, "hytim.knowledge.paths.add")}
        </ui.Button>
      </ui.SettingsRow>

      <Show when={paths().length === 0}>
        <ui.SettingsRow title={text(hytim.ctx, "hytim.knowledge.paths.empty")} />
      </Show>

      <For each={paths()}>
        {(path) => (
          <ui.SettingsRow title={path}>
            <ui.Button
              size="small"
              variant="ghost-muted"
              onClick={() => void hytim.patch({ knowledge: { paths: paths().filter((item) => item !== path) } })}
            >
              {text(hytim.ctx, "hytim.knowledge.remove")}
            </ui.Button>
          </ui.SettingsRow>
        )}
      </For>

      <ui.SettingsRow title={text(hytim.ctx, "hytim.knowledge.mcp")} description={text(hytim.ctx, "hytim.knowledge.mcp.description")}>
        <ui.Button size="small" onClick={() => void addTool()}>
          {text(hytim.ctx, "hytim.knowledge.mcp.add")}
        </ui.Button>
      </ui.SettingsRow>

      <Show when={tools().length === 0}>
        <ui.SettingsRow title={text(hytim.ctx, "hytim.knowledge.mcp.empty")} />
      </Show>

      <For each={tools()}>
        {(tool) => (
          <ui.SettingsRow title={tool}>
            <ui.Button
              size="small"
              variant="ghost-muted"
              onClick={() => void hytim.patch({ knowledge: { mcpTools: tools().filter((item) => item !== tool) } })}
            >
              {text(hytim.ctx, "hytim.knowledge.remove")}
            </ui.Button>
          </ui.SettingsRow>
        )}
      </For>

      <ui.SettingsRow
        title={text(hytim.ctx, "hytim.knowledge.count")}
        description={
          (knowledge()?.entries ?? 0) === 0
            ? text(hytim.ctx, "hytim.knowledge.count.none")
            : text(hytim.ctx, "hytim.knowledge.count.description", { time: formatTime(hytim, knowledge()?.updatedAt ?? "") })
        }
      >
        <span class="hytim-inline-note">{knowledge()?.entries ?? 0}</span>
      </ui.SettingsRow>
    </ui.SettingsSection>
  )
}

function StyleSection(props: { hytim: Hytim }) {
  const hytim = props.hytim
  const ui = hytim.ctx.ui
  const style = () => snapshotOf(hytim)?.style
  const summary = () => style()?.summary ?? ""
  const [refreshed, setRefreshed] = createSignal(false)

  return (
    <ui.SettingsSection title={text(hytim.ctx, "hytim.section.style")}>
      <ui.SettingsRow
        id="hytim-style"
        title={text(hytim.ctx, "hytim.style.summary")}
        description={
          <div class="hytim-summary">
            <span>{summary().length > 0 ? summary() : text(hytim.ctx, "hytim.style.empty")}</span>
            <Show when={refreshed()}>
              <span class="hytim-inline-note">{text(hytim.ctx, "hytim.style.refreshed")}</span>
            </Show>
          </div>
        }
      >
        <ui.Button
          size="small"
          busy={hytim.busy() === "restyle"}
          onClick={() => {
            setRefreshed(false)
            void hytim.run("restyle", () => hytim.client.restyle()).then((result) => {
              if (result !== undefined) setRefreshed(true)
            })
          }}
        >
          {text(hytim.ctx, "hytim.style.refresh")}
        </ui.Button>
      </ui.SettingsRow>

      <ui.SettingsRow
        title={text(hytim.ctx, "hytim.style.updated")}
        description={text(hytim.ctx, "hytim.style.summary.description")}
      >
        <span class="hytim-inline-note">{formatTime(hytim, style()?.updatedAt ?? "")}</span>
      </ui.SettingsRow>
    </ui.SettingsSection>
  )
}

function PrivacySection(props: { hytim: Hytim }) {
  const hytim = props.hytim
  const ui = hytim.ctx.ui

  const clear = async () => {
    const confirmed = await hytim.ctx.dialogs.confirm({
      title: text(hytim.ctx, "hytim.privacy.clear"),
      description: text(hytim.ctx, "hytim.privacy.clear.confirm"),
      confirm: text(hytim.ctx, "hytim.privacy.clear"),
      cancel: text(hytim.ctx, "hytim.privacy.clear.cancel"),
      danger: true,
    })
    if (!confirmed) return
    await hytim.run("clear", () => hytim.client.clearLearning())
  }

  return (
    <ui.SettingsSection title={text(hytim.ctx, "hytim.section.privacy")}>
      <ui.SettingsRow id="hytim-privacy" title={text(hytim.ctx, "hytim.privacy.dataDir")} description={text(hytim.ctx, "hytim.privacy.dataDir.description")}>
        <div style={{ display: "flex", "align-items": "center", gap: "calc(var(--spacing) * 2)" }}>
          <span class="hytim-inline-note">{snapshotOf(hytim)?.dataDir ?? ""}</span>
          <ui.Button
            size="small"
            variant="ghost"
            disabled={(snapshotOf(hytim)?.dataDir ?? "").length === 0}
            onClick={() => {
              const path = snapshotOf(hytim)?.dataDir ?? ""
              if (path.length > 0) void hytim.ctx.desktop?.reveal(path)
            }}
          >
            {text(hytim.ctx, "hytim.privacy.open")}
          </ui.Button>
        </div>
      </ui.SettingsRow>

      <ui.SettingsRow title={text(hytim.ctx, "hytim.privacy.password")} description={text(hytim.ctx, "hytim.privacy.password.description")} />

      <ui.SettingsRow title={text(hytim.ctx, "hytim.privacy.clear")} description={text(hytim.ctx, "hytim.privacy.clear.description")}>
        <ui.Button variant="danger" size="small" busy={hytim.busy() === "clear"} onClick={() => void clear()}>
          {text(hytim.ctx, "hytim.privacy.clear")}
        </ui.Button>
      </ui.SettingsRow>
    </ui.SettingsSection>
  )
}

function toggleScene(scenes: readonly Scene[], scene: Scene, checked: boolean): Scene[] {
  return checked ? (scenes.includes(scene) ? [...scenes] : [...scenes, scene]) : scenes.filter((item) => item !== scene)
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, Math.floor(value)))
}

function formatTime(hytim: Hytim, value: string) {
  if (value.length === 0) return text(hytim.ctx, "hytim.common.none")
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat(hytim.ctx.locale.locale(), { dateStyle: "medium", timeStyle: "short" }).format(date)
}

