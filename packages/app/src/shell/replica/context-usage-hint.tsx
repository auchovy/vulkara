import { createMemo, Show, type JSX } from "solid-js"

import { contextUsage } from "@vulkara/client/solid"
import { createCNY, flashCostBreakdown } from "@vulkara/gui-plugins/context/cost"
import { useLanguage } from "@/runtime/i18n/language"
import { useGlobal } from "@/runtime/server/runtime"
import { useLayout } from "@/shell/state/layout"

/**
 * What the context view's tab says about the context: the tokens of the latest measured step, the spend recorded for
 * the session's family, and the share of the model's window in use. The numbers are the context panel's own, so the
 * two always agree.
 */
export function ContextUsageHint(): JSX.Element {
  const language = useLanguage()
  const layout = useLayout()
  const global = useGlobal()

  // Same step and the same window as the context panel: the latest measured step, against the model that measured
  // it. Spend still comes from the recorded Session tokens across the family.
  const usage = createMemo(() => {
    const route = layout.route()

    if (route.type !== "session") return
    const ctx = global.serverCtx(route.server)
    const session = ctx?.data.session.get(route.sessionId)

    if (!ctx || !session) return

    const context = contextUsage(
      ctx.data.session.message.list(session.id),
      ctx.data.location.model.list(session.location),
      session.revert?.messageID,
    )

    if (!context) return

    const family = ctx.data.session.family(session.id)

    const spend = flashCostBreakdown(
      session.parentID
        ? [session.tokens]
        : (family.length ? family : [session.id]).flatMap((id) => ctx.data.session.get(id)?.tokens ?? []),
    )

    return {
      tokens: context.used,
      cost: spend.total,
      usage: context.percent,
    }
  })

  const cny = createMemo(() => createCNY(language.locale()))

  return (
    <Show when={usage()} fallback={language.t("replica.context.unmeasured")}>
      {(value) => (
        <div class="flex flex-col gap-0.5 text-start">
          <span>
            {language.t("replica.context.tokens")}: {value().tokens.toLocaleString(language.locale())}
          </span>
          <span>
            {language.t("replica.context.cost")}: {cny()(value().cost)}
          </span>
          <span>
            {language.t("replica.context.usage")}: {value().usage}%
          </span>
        </div>
      )}
    </Show>
  )
}
