import { Plugin, SettingsPage, Style, type Context } from "@vulkara/vkx/gui"
import { Show, createResource, createSignal } from "solid-js"
import { Ptyctl } from "../src/rpc.js"
import { catalog } from "./i18n.js"
import { css } from "./styles.js"

type Notice = { readonly tone: "ok" | "error"; readonly text: string }

/**
 * 设置 → PTY控制台。
 *
 * 主机地址和访问令牌都存在插件服务端：地址进用户配置，令牌进加密凭据；这里只通过插件 RPC 读写，
 * 页面永远拿不到令牌原文。
 */
const setup: Plugin.Setup = (ctx) => {
  ctx.add(Style, css)

  ctx.add(SettingsPage, {
    id: "ptyctl",
    icon: "terminal",
    get title() {
      return ctx.t("ptyctl.section.title")
    },
    get entries() {
      return [
        {
          id: "ptyctl-host",
          title: ctx.t("ptyctl.host.title"),
          description: ctx.t("ptyctl.host.description"),
          keywords: "ptyctl host address url 主机 地址 PTY控制台",
        },
        {
          id: "ptyctl-token",
          title: ctx.t("ptyctl.token.title"),
          description: ctx.t("ptyctl.token.description.entry"),
          keywords: "ptyctl token secret 令牌 密钥 PTY控制台",
        },
      ]
    },
    render: () => <Settings ctx={ctx} />,
  })
}

function Settings(props: { ctx: Context }) {
  const ctx = props.ctx
  const ui = ctx.ui
  const [settings, { mutate }] = createResource(() => ctx.client.rpc(Ptyctl.Definition).settings({}))
  const [hostDraft, setHostDraft] = createSignal<string>()
  const [tokenDraft, setTokenDraft] = createSignal("")
  const [saving, setSaving] = createSignal(false)
  const [testing, setTesting] = createSignal(false)
  const [notice, setNotice] = createSignal<Notice>()

  const host = () => hostDraft() ?? settings()?.host ?? ""
  const savedToken = () => settings()?.hasToken === true
  const busy = () => saving() || testing() || settings.loading

  const save = async () => {
    if (busy()) return
    setSaving(true)
    setNotice(undefined)
    try {
      const token = tokenDraft().trim()
      const next = await ctx.client.rpc(Ptyctl.Definition).save({
        host: host().trim(),
        ...(token ? { token } : {}),
      })
      mutate(next)
      setHostDraft(undefined)
      setTokenDraft("")
      setNotice({ tone: "ok", text: ctx.t("ptyctl.saved") })
    } catch (cause) {
      setNotice({ tone: "error", text: describe(cause) })
    } finally {
      setSaving(false)
    }
  }

  const test = async () => {
    if (busy()) return
    setTesting(true)
    setNotice(undefined)
    try {
      // PMT [261231]: 测试连接发送当前输入框草稿，未保存也能先测；令牌留空时服务端沿用已保存的。
      const draftToken = tokenDraft().trim()
      const result = await ctx.client.rpc(Ptyctl.Definition).test({
        host: host().trim(),
        ...(draftToken ? { token: draftToken } : {}),
      })
      setNotice({ tone: result.ok ? "ok" : "error", text: result.message })
    } catch (cause) {
      setNotice({ tone: "error", text: describe(cause) })
    } finally {
      setTesting(false)
    }
  }

  return (
    <ui.SettingsLayout
      title={ctx.t("ptyctl.section.title")}
      description={ctx.t("ptyctl.page.description")}
    >
      <ui.SettingsSection
        footer={
          <>
            <Show when={settings.loading}>
              <p class="ptyctl-status" data-tone="muted">
                {ctx.t("ptyctl.loading")}
              </p>
            </Show>
            <Show when={settings.error}>
              {(error) => (
                <p class="ptyctl-status" data-tone="error" role="alert">
                  {ctx.t("ptyctl.loadError", { message: describe(error()) })}
                </p>
              )}
            </Show>
            <Show when={notice()}>
              {(item) => (
                <p
                  class="ptyctl-status"
                  data-tone={item().tone}
                  role={item().tone === "error" ? "alert" : "status"}
                >
                  {item().text}
                </p>
              )}
            </Show>
          </>
        }
      >
        <ui.SettingsRow
          id="ptyctl-host"
          title={ctx.t("ptyctl.host.title")}
          description={ctx.t("ptyctl.host.description")}
        >
          <ui.TextInput
            label={ctx.t("ptyctl.host.title")}
            placeholder={ctx.t("ptyctl.host.placeholder")}
            value={host()}
            onInput={setHostDraft}
            onSubmit={() => void save()}
            type="url"
          />
        </ui.SettingsRow>
        <ui.SettingsRow
          id="ptyctl-token"
          title={ctx.t("ptyctl.token.title")}
          description={
            savedToken()
              ? ctx.t("ptyctl.token.description.saved")
              : ctx.t("ptyctl.token.description.empty")
          }
        >
          <ui.TextInput
            label={ctx.t("ptyctl.token.title")}
            placeholder={
              savedToken()
                ? ctx.t("ptyctl.token.placeholder.saved")
                : ctx.t("ptyctl.token.placeholder.empty")
            }
            value={tokenDraft()}
            onInput={setTokenDraft}
            onSubmit={() => void save()}
            type="password"
          />
        </ui.SettingsRow>
        <ui.SettingsRow
          title={ctx.t("ptyctl.connection.title")}
          description={ctx.t("ptyctl.connection.description")}
        >
          <div class="ptyctl-actions">
            <ui.Button
              size="small"
              busy={testing()}
              disabled={saving() || settings.loading}
              onClick={() => void test()}
            >
              {ctx.t("ptyctl.test")}
            </ui.Button>
            <ui.Button
              size="small"
              variant="contrast"
              busy={saving()}
              disabled={testing() || settings.loading}
              onClick={() => void save()}
            >
              {ctx.t("ptyctl.save")}
            </ui.Button>
          </div>
        </ui.SettingsRow>
      </ui.SettingsSection>
    </ui.SettingsLayout>
  )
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

export default Plugin.define({ setup, i18n: catalog })
