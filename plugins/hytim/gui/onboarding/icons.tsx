import { Match, Switch } from "solid-js"

/**
 * 引导层的图形资产。
 *
 * 全部是内联 SVG：跟随主题变量、缩到 16px 仍清晰、不增加任何网络请求与打包体积。
 * 品牌标记保留插件清单里的红色卡通气泡，其余图形只用线条与强调色，避免红色被误读成告警。
 */

export function Mark(props: { size?: number }) {
  const size = props.size ?? 20
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="hytim-mark-body" x1="0" y1="0" x2="24" y2="24" gradientUnits="userSpaceOnUse">
          <stop stop-color="#FF6159" />
          <stop offset="1" stop-color="#CE2230" />
        </linearGradient>
      </defs>
      <rect width="24" height="24" rx="6" fill="url(#hytim-mark-body)" />
      <path d="M10.1 18.7c-.93 1.6-2.4 2.93-4 3.47.8-1.6 1.33-2.67 1.47-3.47Z" fill="#fff" />
      <rect x="3.8" y="4.4" width="16.4" height="14.4" rx="4.6" fill="#fff" />
      <circle cx="6.8" cy="13.2" r=".85" fill="#FFB0AB" />
      <circle cx="17.2" cy="13.2" r=".85" fill="#FFB0AB" />
      <circle cx="9" cy="10.7" r="1.25" fill="#CE2230" />
      <circle cx="15" cy="10.7" r="1.25" fill="#CE2230" />
      <circle cx="8.55" cy="10.3" r=".36" fill="#fff" />
      <circle cx="14.55" cy="10.3" r=".36" fill="#fff" />
      <path d="M9.6 13.5c.83 1.47 3.97 1.47 4.8 0" stroke="#CE2230" stroke-width="1.2" stroke-linecap="round" />
    </svg>
  )
}

/**
 * 首屏主视觉：一颗值守轨道。
 *
 * 外圈虚线缓慢自转、卫星点呼吸，表达「一直在盯」；中心气泡静止，保证第一眼看到的还是聊天本身。
 */
export function HeroArt() {
  return (
    <svg class="hytim-hero" viewBox="0 0 160 160" fill="none" aria-hidden="true">
      <g class="hytim-hero-spin">
        <circle class="hytim-hero-orbit" cx="80" cy="80" r="66" />
        <circle class="hytim-hero-orbit hytim-hero-orbit-inner" cx="80" cy="80" r="51" />
        <circle class="hytim-hero-glow" cx="146" cy="80" r="11" />
        <circle class="hytim-hero-sat" cx="146" cy="80" r="4" />
      </g>
      <g class="hytim-hero-core">
        <rect x="50" y="57" width="60" height="45" rx="14" />
        <path d="M64 102l-2.5 12L74 102" stroke-linejoin="round" />
        <circle class="hytim-hero-dot" cx="69" cy="79" r="2.6" />
        <circle class="hytim-hero-dot" cx="80" cy="79" r="2.6" />
        <circle class="hytim-hero-dot" cx="91" cy="79" r="2.6" />
      </g>
    </svg>
  )
}

/** 场景的线性图标：一个场景一个具象符号，比纯文字好认。 */
export function SceneIcon(props: { scene: string; size?: number }) {
  const size = props.size ?? 18
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <Switch fallback={<><rect x="4.5" y="4.5" width="15" height="15" rx="3" /><path d="M8.5 12.2 11 14.7l4.8-5.2" /></>}>
        <Match when={props.scene === "troubleshoot"}>
          <path d="M12 4.5 3.5 19.5h17L12 4.5Z" />
          <path d="M12 10v4" />
          <circle cx="12" cy="16.6" r=".7" fill="currentColor" stroke="none" />
        </Match>
        <Match when={props.scene === "task-intake"}>
          <path d="M4 13V6.5A1.5 1.5 0 0 1 5.5 5h13A1.5 1.5 0 0 1 20 6.5V13" />
          <path d="M4 13v5.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V13h-4l-1.6 2.6H9.6L8 13H4Z" />
        </Match>
        <Match when={props.scene === "duty-alerts"}>
          <path d="M6.5 9.5a5.5 5.5 0 0 1 11 0c0 3.6 1.4 5 1.4 5H5.1s1.4-1.4 1.4-5Z" />
          <path d="M10 18a2.2 2.2 0 0 0 4 0" />
        </Match>
        <Match when={props.scene === "ticket-close"}>
          <rect x="4.5" y="4.5" width="15" height="15" rx="3" />
          <path d="M8.5 12.2 11 14.7l4.8-5.2" />
        </Match>
        <Match when={props.scene === "meeting"}>
          <rect x="4" y="5.5" width="16" height="14" rx="2.5" />
          <path d="M8 3.5v4M16 3.5v4M4 10h16" />
        </Match>
        <Match when={props.scene === "no-miss"}>
          <path d="M2.8 12S6.2 6.5 12 6.5 21.2 12 21.2 12 17.8 17.5 12 17.5 2.8 12 2.8 12Z" />
          <circle cx="12" cy="12" r="2.6" />
        </Match>
      </Switch>
    </svg>
  )
}

/** 交接章：虚线圆 + 一个勾，表示这份配置可以落章生效。 */
export function Seal(props: { size?: number }) {
  const size = props.size ?? 28
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      stroke-width="1.6"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <circle cx="16" cy="16" r="12.5" stroke-dasharray="2 3" />
      <path d="M10.5 16.4 14.3 20.2 21.8 12" />
    </svg>
  )
}

/** 每步一个大图形，替代上一版左栏的班次表。 */
export function StepGlyph(props: { step: number; size?: number }) {
  const size = props.size ?? 36
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {props.step === 1 ? (
        <>
          <rect x="4" y="4" width="6.6" height="6.6" rx="2" />
          <rect x="13.4" y="4" width="6.6" height="6.6" rx="2" />
          <rect x="4" y="13.4" width="6.6" height="6.6" rx="2" />
          <rect x="13.4" y="13.4" width="6.6" height="6.6" rx="2" />
        </>
      ) : props.step === 2 ? (
        <>
          <path d="M12 3.5 20 6.6v5.1c0 4.2-3.2 7.4-8 8.8-4.8-1.4-8-4.6-8-8.8V6.6L12 3.5Z" />
          <path d="M8.8 12.1 11.2 14.5 15.6 9.7" />
        </>
      ) : props.step === 3 ? (
        <>
          <circle cx="12" cy="12" r="8.4" stroke-dasharray="2 3" />
          <path d="M8.2 12.2 10.9 14.9 16 9.2" />
        </>
      ) : (
        <>
          <rect x="3.5" y="5" width="17" height="12.5" rx="4.2" />
          <path d="M8.5 17.8l-1.4 3.2 4.6-3.2" />
          <circle cx="9" cy="11.2" r=".9" fill="currentColor" stroke="none" />
          <circle cx="12" cy="11.2" r=".9" fill="currentColor" stroke="none" />
          <circle cx="15" cy="11.2" r=".9" fill="currentColor" stroke="none" />
        </>
      )}
    </svg>
  )
}

export function CloseGlyph(props?: { size?: number }) {
  const size = props?.size ?? 12
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M2.5 2.5 9.5 9.5M9.5 2.5 2.5 9.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
    </svg>
  )
}
