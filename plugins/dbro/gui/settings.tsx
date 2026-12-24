import type { Context, IconName } from "@vulkara/vkx/gui"
import { For, Show, createResource, createSignal, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { DEFAULT_PORT, LABEL, VALUES, supportsTls, type Dialect } from "../src/dialect.js"
import { Dbro } from "../src/rpc.js"

type Notice = { readonly tone: "ok" | "error" | "muted"; readonly text: string }

interface Draft {
  name: string
  dialect: Dialect
  host: string
  port: string
  user: string
  password: string
  database: string
  secure: boolean
  clearPassword: boolean
  makeDefault: boolean
}

export function Settings(props: { ctx: Context }) {
  const ctx = props.ctx
  const ui = ctx.ui
  const [snapshot, { mutate, refetch }] = createResource(() =>
    ctx.client.rpc(Dbro.Definition).snapshot({}),
  )
  const [pending, setPending] = createSignal<string>()
  const [sourceNotice, setSourceNotice] = createSignal<Notice>()
  const [optionsNotice, setOptionsNotice] = createSignal<Notice>()
  const [timeoutDraft, setTimeoutDraft] = createSignal<string>()
  const [maxRowsDraft, setMaxRowsDraft] = createSignal<string>()
  const loading = () => snapshot.loading
  const busy = () => pending() !== undefined

  const apply = async (
    key: string,
    action: () => Promise<Dbro.Snapshot>,
    done: () => Notice,
  ) => {
    if (busy()) return
    setPending(key)
    setSourceNotice(undefined)
    try {
      const next = await action()
      mutate(next)
      setSourceNotice(done())
    } catch (cause) {
      setSourceNotice({ tone: "error", text: describe(cause) })
    } finally {
      setPending(undefined)
    }
  }

  const changeDefault = (value: string) => {
    const name = value === "" ? undefined : value
    void apply(
      "default",
      () => ctx.client.rpc(Dbro.Definition).setDefault(name === undefined ? {} : { name }),
      () =>
        name === undefined
          ? { tone: "ok", text: ctx.t("dbro.default.cleared") }
          : { tone: "ok", text: ctx.t("dbro.default.saved", { name }) },
    )
  }

  const test = async (source: Dbro.SourceView) => {
    if (busy()) return
    setPending(`test:${source.name}`)
    setSourceNotice({ tone: "muted", text: ctx.t("dbro.source.testing", { name: source.name }) })
    try {
      const result = await ctx.client.rpc(Dbro.Definition).testSource(inputOf(source))
      setSourceNotice({
        tone: result.ok ? "ok" : "error",
        text: ctx.t("dbro.source.testResult", { name: source.name, message: result.message }),
      })
    } catch (cause) {
      setSourceNotice({ tone: "error", text: describe(cause) })
    } finally {
      setPending(undefined)
    }
  }

  const remove = async (source: Dbro.SourceView) => {
    if (busy()) return
    const ok = await ctx.dialogs.confirm({
      title: ctx.t("dbro.source.delete.title", { name: source.name }),
      description: ctx.t("dbro.source.delete.description"),
      confirm: ctx.t("dbro.common.delete"),
      cancel: ctx.t("dbro.common.cancel"),
      danger: true,
    })
    if (!ok) return
    await apply(
      `delete:${source.name}`,
      () => ctx.client.rpc(Dbro.Definition).deleteSource({ name: source.name }),
      () => ({ tone: "ok", text: ctx.t("dbro.source.deleted", { name: source.name }) }),
    )
  }

  const edit = (source?: Dbro.SourceView) => {
    if (busy()) return
    const current = snapshot()
    ctx.dialogs.open((dialog) => (
      <SourceEditor
        ctx={ctx}
        existing={source}
        makeDefault={source ? source.default : current?.defaultSource === undefined}
        onSaved={(next, name) => {
          mutate(next)
          setSourceNotice({ tone: "ok", text: ctx.t("dbro.source.saved", { name }) })
        }}
        onClose={() => dialog.close()}
      />
    ))
  }

  const saveOptions = async () => {
    if (busy()) return
    const current = snapshot()
    if (!current) return
    const timeout = Number(timeoutDraft() ?? current.timeout)
    const maxRows = Number(maxRowsDraft() ?? current.maxRows)
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > 120) {
      setOptionsNotice({ tone: "error", text: ctx.t("dbro.options.timeout.invalid") })
      return
    }
    if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > 10_000) {
      setOptionsNotice({ tone: "error", text: ctx.t("dbro.options.maxRows.invalid") })
      return
    }
    setPending("options")
    setOptionsNotice(undefined)
    try {
      const next = await ctx.client.rpc(Dbro.Definition).saveOptions({ timeout, maxRows })
      mutate(next)
      setTimeoutDraft(undefined)
      setMaxRowsDraft(undefined)
      setOptionsNotice({ tone: "ok", text: ctx.t("dbro.options.saved") })
    } catch (cause) {
      setOptionsNotice({ tone: "error", text: describe(cause) })
    } finally {
      setPending(undefined)
    }
  }

  return (
    <ui.SettingsLayout
      title={ctx.t("dbro.page.title")}
      description={ctx.t("dbro.page.description")}
    >
      <ui.SettingsSection
        title={ctx.t("dbro.sources.title")}
        footer={
          <div class="dbro-footer">
            <Show when={loading()}>
              <p class="dbro-status" data-tone="muted">
                {ctx.t("dbro.common.loading")}
              </p>
            </Show>
            <Show when={snapshot.error}>
              {(error) => (
                <>
                  <p class="dbro-status" data-tone="error" role="alert">
                    {ctx.t("dbro.common.loadError", { message: describe(error()) })}
                  </p>
                  <div>
                    <ui.Button size="small" variant="neutral" onClick={() => void refetch()}>
                      {ctx.t("dbro.common.retry")}
                    </ui.Button>
                  </div>
                </>
              )}
            </Show>
            <Show when={sourceNotice()}>
              {(item) => (
                <p
                  class="dbro-status"
                  data-tone={item().tone}
                  role={item().tone === "error" ? "alert" : "status"}
                >
                  {item().text}
                </p>
              )}
            </Show>
          </div>
        }
      >
        <Show when={snapshot()}>
          {(current) => (
            <>
              <Show when={current().sources.length > 0}>
                <ui.SettingsRow
                  id="dbro-default-source"
                  title={ctx.t("dbro.default.label")}
                  description={ctx.t("dbro.default.description")}
                >
                  <ui.Select
                    label={ctx.t("dbro.default.label")}
                    value={current().defaultSource ?? ""}
                    options={[
                      { value: "", label: ctx.t("dbro.default.none") },
                      ...current().sources.map((source) => ({ value: source.name, label: source.name })),
                    ]}
                    onChange={changeDefault}
                    disabled={busy() || loading()}
                  />
                </ui.SettingsRow>
              </Show>
              <For each={current().sources}>
                {(source) => (
                  <ui.SettingsRow
                    title={
                      <span class="dbro-source-title">
                        {source.name}
                        <Show when={source.default}>
                          <span class="dbro-badge">{ctx.t("dbro.source.defaultBadge")}</span>
                        </Show>
                      </span>
                    }
                    description={describeSource(source, ctx)}
                  >
                    <div class="dbro-actions">
                      <ui.Button
                        size="small"
                        variant="ghost-muted"
                        busy={pending() === `test:${source.name}`}
                        disabled={loading() || (busy() && pending() !== `test:${source.name}`)}
                        onClick={() => void test(source)}
                      >
                        {ctx.t("dbro.source.test")}
                      </ui.Button>
                      <ui.Button
                        size="small"
                        variant="neutral"
                        disabled={busy() || loading()}
                        onClick={() => edit(source)}
                      >
                        {ctx.t("dbro.common.edit")}
                      </ui.Button>
                      <ui.Button
                        size="small"
                        variant="danger"
                        disabled={busy() || loading()}
                        onClick={() => void remove(source)}
                      >
                        {ctx.t("dbro.common.delete")}
                      </ui.Button>
                    </div>
                  </ui.SettingsRow>
                )}
              </For>
              <ui.SettingsRow
                id="dbro-add-source"
                title={
                  current().sources.length === 0
                    ? ctx.t("dbro.source.empty.title")
                    : ctx.t("dbro.source.add.title")
                }
                description={
                  current().sources.length === 0
                    ? ctx.t("dbro.source.empty.description")
                    : ctx.t("dbro.source.add.description")
                }
              >
                <ui.Button
                  size="small"
                  variant="contrast"
                  disabled={busy() || loading()}
                  onClick={() => edit()}
                >
                  {ctx.t("dbro.source.add")}
                </ui.Button>
              </ui.SettingsRow>
            </>
          )}
        </Show>
      </ui.SettingsSection>

      <ui.SettingsSection
        title={ctx.t("dbro.options.title")}
        footer={
          <div class="dbro-footer">
            <Show when={optionsNotice()}>
              {(item) => (
                <p
                  class="dbro-status"
                  data-tone={item().tone}
                  role={item().tone === "error" ? "alert" : "status"}
                >
                  {item().text}
                </p>
              )}
            </Show>
          </div>
        }
      >
        <ui.SettingsRow
          id="dbro-timeout"
          title={ctx.t("dbro.options.timeout.title")}
          description={ctx.t("dbro.options.timeout.description")}
        >
          <ui.TextInput
            class="dbro-number"
            label={ctx.t("dbro.options.timeout.title")}
            value={timeoutDraft() ?? String(snapshot()?.timeout ?? "")}
            onInput={setTimeoutDraft}
            onSubmit={() => void saveOptions()}
            disabled={pending() !== undefined || loading() || snapshot() === undefined}
          />
        </ui.SettingsRow>
        <ui.SettingsRow
          id="dbro-max-rows"
          title={ctx.t("dbro.options.maxRows.title")}
          description={ctx.t("dbro.options.maxRows.description")}
        >
          <ui.TextInput
            class="dbro-number"
            label={ctx.t("dbro.options.maxRows.title")}
            value={maxRowsDraft() ?? String(snapshot()?.maxRows ?? "")}
            onInput={setMaxRowsDraft}
            onSubmit={() => void saveOptions()}
            disabled={pending() !== undefined || loading() || snapshot() === undefined}
          />
        </ui.SettingsRow>
        <ui.SettingsRow
          title={ctx.t("dbro.options.save.title")}
          description={ctx.t("dbro.options.save.description")}
        >
          <ui.Button
            size="small"
            variant="contrast"
            busy={pending() === "options"}
            disabled={
              loading() ||
              snapshot() === undefined ||
              (busy() && pending() !== "options")
            }
            onClick={() => void saveOptions()}
          >
            {ctx.t("dbro.common.save")}
          </ui.Button>
        </ui.SettingsRow>
      </ui.SettingsSection>
    </ui.SettingsLayout>
  )
}

function SourceEditor(props: {
  ctx: Context
  existing?: Dbro.SourceView
  makeDefault: boolean
  onSaved: (next: Dbro.Snapshot, name: string) => void
  onClose: () => void
}) {
  const ctx = props.ctx
  const ui = ctx.ui
  const existing = props.existing
  const initialDialect = existing?.dialect ?? "mysql"
  const [draft, setDraft] = createStore<Draft>({
    name: existing?.name ?? "",
    dialect: initialDialect,
    host: existing?.host ?? "",
    port: String(existing?.port ?? DEFAULT_PORT[initialDialect]),
    user: existing?.user ?? "",
    password: "",
    database: existing?.database ?? "",
    secure: existing?.secure === true,
    clearPassword: false,
    makeDefault: props.makeDefault,
  })
  const [tab, setTab] = createSignal<"general" | "advanced">("general")
  const [notice, setNotice] = createSignal<Notice>()
  const [saving, setSaving] = createSignal<"save" | "connect">()
  const [testing, setTesting] = createSignal(false)
  const [showPassword, setShowPassword] = createSignal(false)
  const busy = () => saving() !== undefined || testing()
  const tls = () => supportsTls(draft.dialect)
  const defaultPort = () => String(DEFAULT_PORT[draft.dialect])
  const WithIcon = (p: { icon: IconName; children: JSX.Element }) => (
    <div class="dbro-lead">
      <ui.Icon name={p.icon} size="small" class="dbro-lead-icon" />
      {p.children}
    </div>
  )

  const passwordPlaceholder = () => {
    if (draft.clearPassword) return ctx.t("dbro.editor.password.placeholder.cleared")
    if (existing?.hasPassword === true) return ctx.t("dbro.editor.password.placeholder.saved")
    return ctx.t("dbro.editor.password.placeholder.empty")
  }

  const changeDialect = (dialect: Dialect) => {
    const previous = draft.dialect
    setDraft("dialect", dialect)
    if (draft.port.trim() === "" || draft.port.trim() === String(DEFAULT_PORT[previous]))
      setDraft("port", String(DEFAULT_PORT[dialect]))
    if (isHttpDialect(dialect)) setDraft("database", "")
    if (!supportsTls(dialect)) setDraft("secure", false)
  }

  const payload = (): Dbro.SourceInput | string => {
    const name = draft.name.trim()
    if (!name) return ctx.t("dbro.editor.name.required")
    const host = draft.host.trim()
    if (!host) return ctx.t("dbro.editor.host.required")
    const portText = draft.port.trim()
    if (!portText) return ctx.t("dbro.editor.port.required")
    const port = Number(portText)
    if (!Number.isInteger(port) || port < 1 || port > 65_535) return ctx.t("dbro.editor.port.invalid")
    const database = draft.database.trim()
    if (database === "" && draft.dialect === "mysql") return ctx.t("dbro.editor.database.required")
    if (database === "" && draft.dialect === "oracle") return ctx.t("dbro.editor.service.required")
    if (draft.dialect === "redis" && database !== "" && !/^\d+$/.test(database))
      return ctx.t("dbro.editor.redis.invalid")
    if (draft.clearPassword && draft.password.length > 0)
      return ctx.t("dbro.editor.password.conflict")
    return {
      name,
      dialect: draft.dialect,
      host,
      port,
      user: draft.user.trim(),
      ...(draft.password.length > 0 && !draft.clearPassword ? { password: draft.password } : {}),
      ...(draft.clearPassword ? { clearPassword: true } : {}),
      ...(database === "" || isHttpDialect(draft.dialect) ? {} : { database }),
      ...(tls() && draft.secure ? { secure: true } : {}),
      makeDefault: draft.makeDefault,
    }
  }

  const runTest = async () => {
    if (busy()) return
    const input = payload()
    if (typeof input === "string") {
      setNotice({ tone: "error", text: input })
      return
    }
    setTesting(true)
    setNotice(undefined)
    try {
      const result = await ctx.client.rpc(Dbro.Definition).testSource(input)
      setNotice({ tone: result.ok ? "ok" : "error", text: result.message })
    } catch (cause) {
      setNotice({ tone: "error", text: describe(cause) })
    } finally {
      setTesting(false)
    }
  }

  const save = async (connect: boolean) => {
    if (busy()) return
    const input = payload()
    if (typeof input === "string") {
      setNotice({ tone: "error", text: input })
      return
    }
    setSaving(connect ? "connect" : "save")
    setNotice(undefined)
    try {
      const next = await ctx.client.rpc(Dbro.Definition).saveSource(input)
      props.onSaved(next, input.name)
      if (!connect) {
        props.onClose()
        return
      }
      const result = await ctx.client.rpc(Dbro.Definition).testSource(input)
      if (result.ok) {
        props.onClose()
        return
      }
      setNotice({
        tone: "error",
        text: ctx.t("dbro.editor.savedButFailed", { message: result.message }),
      })
    } catch (cause) {
      setNotice({ tone: "error", text: describe(cause) })
    } finally {
      setSaving(undefined)
    }
  }

  return (
    <ui.Dialog
      title={existing === undefined ? ctx.t("dbro.editor.add.title") : ctx.t("dbro.editor.edit.title")}
      size="large"
      variant="settings"
      footer={
        <div class="dbro-dialog-footer">
          <Show when={notice()}>
            {(item) => (
              <p
                class="dbro-notice"
                data-tone={item().tone}
                role={item().tone === "error" ? "alert" : "status"}
              >
                {item().text}
              </p>
            )}
          </Show>
          <div class="dbro-dialog-footer-row">
            <ui.Button
              variant="neutral"
              icon="flask"
              busy={testing()}
              disabled={saving() !== undefined}
              onClick={() => void runTest()}
            >
              {ctx.t("dbro.editor.test")}
            </ui.Button>
            <div class="dbro-dialog-footer-actions">
              <ui.Button
                variant="neutral"
                icon="xmark-small"
                disabled={saving() !== undefined}
                onClick={props.onClose}
              >
                {ctx.t("dbro.common.cancel")}
              </ui.Button>
              <ui.Button
                variant="neutral"
                icon="check"
                busy={saving() === "save"}
                disabled={testing() || (saving() !== undefined && saving() !== "save")}
                onClick={() => void save(false)}
              >
                {ctx.t("dbro.editor.save")}
              </ui.Button>
              <ui.Button
                variant="contrast"
                icon="link"
                busy={saving() === "connect"}
                disabled={testing() || (saving() !== undefined && saving() !== "connect")}
                onClick={() => void save(true)}
              >
                {ctx.t("dbro.editor.saveAndConnect")}
              </ui.Button>
            </div>
          </div>
        </div>
      }
    >
      <div class="dbro-editor">
        <div class="dbro-tabs" role="tablist" aria-label={ctx.t("dbro.editor.tabs")}>
          <button
            type="button"
            role="tab"
            class="dbro-tab"
            aria-selected={tab() === "general"}
            onClick={() => setTab("general")}
          >
            {ctx.t("dbro.editor.tab.general")}
          </button>
          <button
            type="button"
            role="tab"
            class="dbro-tab"
            aria-selected={tab() === "advanced"}
            onClick={() => setTab("advanced")}
          >
            {ctx.t("dbro.editor.tab.advanced")}
          </button>
        </div>

        <Show when={tab() === "general"}>
          <div class="dbro-form">
            <Field
              label={ctx.t("dbro.editor.name")}
              required
              hint={existing === undefined ? ctx.t("dbro.editor.name.hint") : ctx.t("dbro.editor.name.fixed")}
            >
              <WithIcon icon="edit">
                <ui.TextInput
                  class="dbro-input"
                  label={ctx.t("dbro.editor.name")}
                  placeholder={ctx.t("dbro.editor.name.placeholder")}
                  value={draft.name}
                  onInput={(value) => setDraft("name", value)}
                  disabled={existing !== undefined}
                  autofocus={existing === undefined}
                  onSubmit={() => void save(false)}
                />
              </WithIcon>
            </Field>

            <Field
              label={ctx.t("dbro.editor.dialect")}
              required
              hint={ctx.t(`dbro.editor.dialect.hint.${draft.dialect}`)}
            >
              <WithIcon icon="database">
                <ui.Select
                  class="dbro-select"
                  label={ctx.t("dbro.editor.dialect")}
                  value={draft.dialect}
                  options={VALUES.map((value) => ({ value, label: LABEL[value] }))}
                  onChange={changeDialect}
                />
              </WithIcon>
            </Field>

            <section class="dbro-section">
              <div class="dbro-section-title">
                <ui.Icon name="server" size="small" class="dbro-section-icon" />
                <span>{ctx.t("dbro.editor.server")}</span>
              </div>
              <div class="dbro-grid dbro-grid--host">
                <Field label={ctx.t("dbro.editor.host")} required hint={ctx.t("dbro.editor.host.hint")}>
                  <WithIcon icon="globe">
                    <ui.TextInput
                      class="dbro-input"
                      label={ctx.t("dbro.editor.host")}
                      placeholder={ctx.t("dbro.editor.host.placeholder")}
                      value={draft.host}
                      onInput={(value) => setDraft("host", value)}
                      onSubmit={() => void save(false)}
                    />
                  </WithIcon>
                </Field>
                <Field
                  label={ctx.t("dbro.editor.port")}
                  required
                  hint={ctx.t("dbro.editor.port.hint", { port: defaultPort() })}
                >
                  <WithIcon icon="link">
                    <ui.TextInput
                      class="dbro-input"
                      label={ctx.t("dbro.editor.port")}
                      placeholder={ctx.t("dbro.editor.port.placeholder", { port: defaultPort() })}
                      value={draft.port}
                      onInput={(value) => setDraft("port", value)}
                      onSubmit={() => void save(false)}
                    />
                  </WithIcon>
                </Field>
              </div>
              <Field
                label={ctx.t("dbro.editor.database")}
                required={draft.dialect === "mysql" || draft.dialect === "oracle"}
                hint={databaseHint(ctx, draft.dialect)}
              >
                <WithIcon icon="database">
                  <ui.TextInput
                    class="dbro-input"
                    label={ctx.t("dbro.editor.database")}
                    placeholder={databasePlaceholder(ctx, draft.dialect)}
                    value={draft.database}
                    onInput={(value) => setDraft("database", value)}
                    disabled={isHttpDialect(draft.dialect)}
                    onSubmit={() => void save(false)}
                  />
                </WithIcon>
              </Field>
            </section>

            <section class="dbro-section">
              <div class="dbro-section-title">
                <ui.Icon name="lock" size="small" class="dbro-section-icon" />
                <span>{ctx.t("dbro.editor.auth")}</span>
              </div>
              <Field label={ctx.t("dbro.editor.user")}>
                <WithIcon icon="shield">
                  <ui.TextInput
                    class="dbro-input"
                    label={ctx.t("dbro.editor.user")}
                    placeholder={ctx.t("dbro.editor.user.placeholder")}
                    value={draft.user}
                    onInput={(value) => setDraft("user", value)}
                    onSubmit={() => void save(false)}
                  />
                </WithIcon>
              </Field>
              <Field label={ctx.t("dbro.editor.password")} hint={ctx.t("dbro.editor.password.hint")}>
                <div class="dbro-password">
                  <WithIcon icon="lock">
                    <ui.TextInput
                      class="dbro-input dbro-password-field"
                      type={showPassword() ? "text" : "password"}
                      label={ctx.t("dbro.editor.password")}
                      placeholder={passwordPlaceholder()}
                      value={draft.password}
                      onInput={(value) => setDraft("password", value)}
                      disabled={draft.clearPassword}
                      onSubmit={() => void save(false)}
                    />
                  </WithIcon>
                  <ui.IconButton
                    class="dbro-password-toggle"
                    size="small"
                    variant="ghost-muted"
                    icon={showPassword() ? "outline-eye-slash" : "outline-eye"}
                    label={ctx.t(
                      showPassword() ? "dbro.editor.password.hide" : "dbro.editor.password.show",
                    )}
                    pressed={showPassword()}
                    disabled={draft.clearPassword}
                    onClick={() => setShowPassword(!showPassword())}
                  />
                </div>
              </Field>
            </section>
          </div>
        </Show>

        <Show when={tab() === "advanced"}>
          <div class="dbro-form">
            <Show when={tls()}>
              <ui.Switch
                label={ctx.t("dbro.editor.secure")}
                description={ctx.t("dbro.editor.secure.description")}
                checked={draft.secure}
                onChange={(checked) => setDraft("secure", checked)}
              />
            </Show>
            <ui.Switch
              label={ctx.t("dbro.editor.default")}
              description={ctx.t("dbro.editor.default.description")}
              checked={draft.makeDefault}
              onChange={(checked) => setDraft("makeDefault", checked)}
            />
            <Show when={existing?.hasPassword === true}>
              <ui.Switch
                label={ctx.t("dbro.editor.clearPassword")}
                description={ctx.t("dbro.editor.clearPassword.description")}
                checked={draft.clearPassword}
                onChange={(checked) => {
                  setDraft("clearPassword", checked)
                  if (checked) setDraft("password", "")
                }}
              />
            </Show>
          </div>
        </Show>
      </div>
    </ui.Dialog>
  )
}

function Field(props: { label: string; required?: boolean; hint?: string; children: JSX.Element }) {
  return (
    <div class="dbro-field">
      <span class="dbro-label">
        {props.label}
        <Show when={props.required === true}>
          <span class="dbro-required" aria-hidden="true">
            *
          </span>
        </Show>
      </span>
      {props.children}
      <Show when={props.hint}>{(hint) => <span class="dbro-hint">{hint()}</span>}</Show>
    </div>
  )
}

function describeSource(source: Dbro.SourceView, ctx: Context) {
  const user = source.user ? `${source.user}@` : ""
  const database = source.database === undefined ? "" : `/${source.database}`
  const secure = source.secure === true ? " · TLS" : ""
  const password = source.hasPassword
    ? ctx.t("dbro.source.password.saved")
    : ctx.t("dbro.source.password.none")
  return `${LABEL[source.dialect]} · ${user}${source.host}:${source.port}${database}${secure} · ${password}`
}

function inputOf(source: Dbro.SourceView): Dbro.SourceInput {
  return {
    name: source.name,
    dialect: source.dialect,
    host: source.host,
    port: source.port,
    user: source.user,
    ...(source.database === undefined ? {} : { database: source.database }),
    ...(source.secure === undefined ? {} : { secure: source.secure }),
  }
}

function isHttpDialect(dialect: Dialect) {
  return dialect === "elasticsearch" || dialect === "rabbitmq" || dialect === "activemq"
}

function databasePlaceholder(ctx: Context, dialect: Dialect) {
  switch (dialect) {
    case "dm":
      return ctx.t("dbro.editor.database.placeholder.dm")
    case "mysql":
      return ctx.t("dbro.editor.database.placeholder.mysql")
    case "pg":
      return ctx.t("dbro.editor.database.placeholder.pg")
    case "oracle":
      return ctx.t("dbro.editor.database.placeholder.oracle")
    case "redis":
      return ctx.t("dbro.editor.database.placeholder.redis")
    default:
      return ctx.t("dbro.editor.database.placeholder.http")
  }
}

function databaseHint(ctx: Context, dialect: Dialect) {
  switch (dialect) {
    case "dm":
      return ctx.t("dbro.editor.database.hint.dm")
    case "mysql":
      return ctx.t("dbro.editor.database.hint.mysql")
    case "pg":
      return ctx.t("dbro.editor.database.hint.pg")
    case "oracle":
      return ctx.t("dbro.editor.database.hint.oracle")
    case "redis":
      return ctx.t("dbro.editor.database.hint.redis")
    default:
      return ctx.t("dbro.editor.database.hint.http")
  }
}

function describe(cause: unknown) {
  if (cause instanceof Error) return cause.message
  if (
    typeof cause === "object" &&
    cause !== null &&
    "message" in cause &&
    typeof cause.message === "string"
  ) {
    return cause.message
  }
  return String(cause)
}
