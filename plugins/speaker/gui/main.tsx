import { Plugin, Style } from "@vulkara/vkx/gui"
import type { Context } from "@vulkara/vkx/gui"
import { provideSpeakerBridge } from "./bridge.js"
import { SpeakerBridge } from "./ipc.js"
import { css } from "./styles.js"
import { MIC_ICON, cancelVoice, resumeVoice, toggleVoice } from "./voice.js"

/** 窗口半按需读取的桥接入口由主进程提供；这里在加载时顺手叫醒预热的模型。 */
const main: Plugin.MainSetup = (ctx) => {
  provideSpeakerBridge(ctx)
}

const setup: Plugin.Setup = (ctx) => {
  ctx.add(Style, css)

  const bridge = ctx.main(SpeakerBridge)
  void bridge.ensure()

  return mountMicButtons(ctx)
}

/**
 * 在发送按钮旁挂麦克风按钮。
 *
 * composer 的按钮区随会话状态重建，所以用 MutationObserver 持续补齐；
 * 每个 composer 只插一次，按钮始终落在 submit 的前一个位置。
 */
function mountMicButtons(ctx: Context): () => void {
  const insert = () => {
    for (const actions of document.querySelectorAll<HTMLElement>('[data-slot="composer-actions"]')) {
      if (actions.querySelector('[data-action="speaker-mic"]')) continue
      const submit = actions.querySelector<HTMLElement>('[data-action="composer-submit"]')
      if (!submit) continue
      const form = actions.closest<HTMLElement>('form[data-component="composer"]')
      if (!form) continue

      // submit 可能被 tooltip 之类的容器包着，插到它所在 actions 直接子节点的前面。
      let anchor: HTMLElement = submit
      while (anchor.parentElement && anchor.parentElement !== actions) anchor = anchor.parentElement

      const button = document.createElement("button")
      button.type = "button"
      button.className = "speaker-mic"
      button.dataset.action = "speaker-mic"
      button.setAttribute("aria-label", "语音输入")
      button.title = "语音输入"
      button.innerHTML = `${MIC_ICON}<span class="speaker-mic-spinner"></span>`
      button.addEventListener("click", (event) => {
        event.preventDefault()
        event.stopPropagation()
        toggleVoice(ctx, button)
      })
      actions.insertBefore(button, anchor)
    }
  }

  let scheduled = false
  const observer = new MutationObserver(() => {
    if (scheduled) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      insert()
    })
  })
  observer.observe(document.body, { childList: true, subtree: true })
  insert()
  // 离开会话页时语音会关闭；切回会话页后在这里自动重新启用，按 Esc 退出则不会恢复。
  const resumeTimer = window.setInterval(() => resumeVoice(ctx), 100)

  return () => {
    window.clearInterval(resumeTimer)
    observer.disconnect()
    cancelVoice()
  }
}

export default Plugin.define({ main, setup })
