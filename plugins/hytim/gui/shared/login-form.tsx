import type { Context, IpcClient } from "@vulkara/vix/gui"
import { Show, createSignal } from "solid-js"
import type { ChatIpc } from "../chat/contract.js"
import { text } from "./i18n.js"

/**
 * 账号密码表单：引导页与设置页共用。
 *
 * 只问两个用户真的知道的东西。账号密码交给插件自带的通道登录，成功后凭据存在插件数据目录，
 * 下次打开自动恢复；连接方式、目录位置这些用户听不懂的东西一律不出现。
 */
export function LoginForm(props: {
  ctx: Context
  client: IpcClient<typeof ChatIpc.spec>
  /** 登录成功后调用。 */
  onDone: () => void
  /** 表单主按钮文案。 */
  submitLabel?: string
}) {
  const [userName, setUserName] = createSignal(props.client.state()?.status.credentialUser ?? "")
  const [password, setPassword] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | undefined>()

  const ready = () => userName().trim().length > 0 && password().length > 0 && !busy()

  const submit = async () => {
    if (!ready()) return
    setBusy(true)
    setError(undefined)
    try {
      const result = await props.client.login({ userName: userName().trim(), password: password() })
      if (result.ok) {
        setPassword("")
        props.onDone()
        return
      }
      setError(result.message.length > 0 ? result.message : text(props.ctx, "hytim.login.failed"))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      class="hytim-login"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <label class="hytim-login-field">
        <span class="hytim-login-label">{text(props.ctx, "hytim.login.user")}</span>
        <input
          class="hytim-login-input"
          type="text"
          autocomplete="username"
          spellcheck={false}
          value={userName()}
          disabled={busy()}
          placeholder={text(props.ctx, "hytim.login.user.placeholder")}
          onInput={(event) => setUserName(event.currentTarget.value)}
        />
      </label>

      <label class="hytim-login-field">
        <span class="hytim-login-label">{text(props.ctx, "hytim.login.password")}</span>
        <input
          class="hytim-login-input"
          type="password"
          autocomplete="current-password"
          value={password()}
          disabled={busy()}
          placeholder={text(props.ctx, "hytim.login.password.placeholder")}
          onInput={(event) => setPassword(event.currentTarget.value)}
        />
      </label>

      <Show when={error()}>
        {(message) => <p class="hytim-login-error">{message()}</p>}
      </Show>

      <button class="hytim-onb-cta" type="submit" disabled={!ready()}>
        {busy() ? text(props.ctx, "hytim.login.busy") : (props.submitLabel ?? text(props.ctx, "hytim.login.submit"))}
      </button>
    </form>
  )
}
