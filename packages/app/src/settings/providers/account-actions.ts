import { showToast } from "@/shell/notifications/toast"
import { consoleProviderGroup } from "@/providers/catalog/console"
import { useIntegrations } from "@/providers/catalog/integrations"
import { useProviders } from "@/providers/catalog/providers"
import { CONSOLE_INTEGRATION } from "@/providers/connect/controller"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { useData } from "@/runtime/server/current"
import { formatServerError } from "@/runtime/server/errors"
import { activeProviderAccount, type ProviderAccount } from "./accounts"

// Shared by the connect dialog and Settings so both switch, rename and remove accounts the same way.
export function useProviderAccountActions(directory: () => string | undefined) {
  const language = useLanguage()
  const sdk = useServerSDK()
  const data = useData()
  const providers = useProviders(directory)
  const integrations = useIntegrations(directory)

  const location = () => {
    const value = directory()

    return value ? { directory: value } : undefined
  }

  const refresh = async () => {
    const ref = location()
    data.location.integration.invalidate(ref)
    data.location.provider.invalidate(ref)
    data.location.model.invalidate(ref)
    await Promise.all([
      data.location.integration.sync(ref),
      data.location.provider.sync(ref),
      data.location.model.sync(ref),
    ])
  }

  // The server loads a Console workspace's providers after the credential changes, so the first
  // refresh can still show only the free catalog. Poll briefly before reporting the new account.
  // A Zen API key shares the Console integration but has no workspace to wait for.
  const settle = async (integrationID: string) => {
    const account = activeProviderAccount(integrations.list().find((integration) => integration.id === integrationID))

    if (integrationID !== CONSOLE_INTEGRATION || account?.method !== "oauth") return
    const deadline = Date.now() + 10_000

    while (!consoleProviderGroup(providers.connected()) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 250))
      data.location.provider.invalidate(location())
      data.location.model.invalidate(location())
      await Promise.all([data.location.provider.sync(location()), data.location.model.sync(location())])
    }
  }

  const fail = (message: string) => showToast({ title: language.t("common.requestFailed"), description: message })

  // 换一把 key 只决定用哪把钥匙，provider 与 model 目录不变；重读这几个列表会让已经渲染的账户行整批拆掉重建，
  // 界面上看就是闪一下。控制台的 Zen key 与 OAuth 登录会改写目录，这两种仍然要重读。
  const reloadCatalog = (input: { integrationID: string; account: ProviderAccount }) =>
    input.integrationID === CONSOLE_INTEGRATION || input.account.method === "oauth" ? refresh() : undefined

  const activate = (input: { integrationID: string; provider: string; account: ProviderAccount }) =>
    sdk.api.credential
      .activate({ credentialID: input.account.id })
      .then(() => reloadCatalog(input))
      .then(() => settle(input.integrationID))
      .then(() => {
        showToast({
          variant: "success",
          icon: "circle-check",
          title: language.t("settings.providers.account.switched.title", { provider: input.provider }),
          description: language.t("settings.providers.account.switched.description", { account: input.account.label }),
        })

        return true
      })
      .catch((error) => {
        fail(formatServerError(error, language.t))

        return false
      })

  const remove = (input: { integrationID: string; provider: string; account: ProviderAccount; final: boolean }) =>
    sdk.api.credential
      .remove({ credentialID: input.account.id })
      .then(refresh)
      .then(() => (input.final ? undefined : settle(input.integrationID)))
      .then(() =>
        showToast({
          variant: "success",
          icon: "circle-check",
          title: input.final
            ? language.t("provider.disconnect.toast.disconnected.title", { provider: input.provider })
            : language.t("settings.providers.account.removed.title", { account: input.account.label }),
          description: input.final
            ? language.t("provider.disconnect.toast.disconnected.description", { provider: input.provider })
            : language.t("settings.providers.account.removed.description", { provider: input.provider }),
        }),
      )
      .catch((error) => fail(formatServerError(error, language.t)))

  const rename = (account: ProviderAccount, label: string) =>
    sdk.api.credential
      .update({ credentialID: account.id, label })
      .then(refresh)
      .then(() => true)
      .catch((error) => {
        fail(formatServerError(error, language.t))

        return false
      })

  // A new account is a new key. The name is optional: an empty one lets the server label it the way the connect dialog
  // would, so adding stays one field for people who do not want two names.
  const create = (input: { integrationID: string; provider: string; label?: string; key: string }) =>
    sdk.api.credential
      .create({
        integrationID: input.integrationID,
        label: input.label || undefined,
        value: { type: "key", key: input.key },
      })
      .then(refresh)
      .then(() => settle(input.integrationID))
      .then(() =>
        showToast({
          variant: "success",
          icon: "circle-check",
          title: language.t("provider.connect.toast.connected.title", { provider: input.provider }),
          description: language.t("provider.connect.toast.connected.description", { provider: input.provider }),
        }),
      )
      .then(() => true)
      .catch((error) => {
        fail(formatServerError(error, language.t))

        return false
      })

  return { refresh, activate, remove, rename, create }
}
