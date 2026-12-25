/** 语音输入插件的全部样式：只作用于插件自己的节点和 composer 的激活态。 */
export const css = `
.speaker-stage,
.speaker-stage *,
.speaker-mic,
.speaker-mic * {
  box-sizing: border-box;
}

/* ── 麦克风按钮（发送按钮旁） ───────────────────────────── */
.speaker-mic {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 32px;
  height: 32px;
  margin-right: 2px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--v2-icon-icon-muted);
  cursor: pointer;
  transition:
    background 140ms ease,
    color 140ms ease,
    transform 140ms cubic-bezier(.2, .9, .3, 1);
}
.speaker-mic:hover {
  background: var(--v2-overlay-simple-overlay-hover);
  color: var(--v2-text-text-base);
}
.speaker-mic:active {
  transform: scale(.9);
}
.speaker-mic:focus-visible {
  outline: 2px solid var(--v2-border-border-focus);
  outline-offset: 1px;
}
.speaker-mic svg {
  width: 17px;
  height: 17px;
  display: block;
}
.speaker-mic[data-busy="true"] {
  color: var(--v2-text-text-muted);
}
.speaker-mic[data-busy="true"] svg {
  display: none;
}
.speaker-mic-spinner {
  display: none;
  width: 16px;
  height: 16px;
  border: 1.6px solid currentColor;
  border-top-color: transparent;
  border-radius: 999px;
  animation: speaker-spin 700ms linear infinite;
}
.speaker-mic[data-busy="true"] .speaker-mic-spinner {
  display: block;
}
@keyframes speaker-spin {
  to { transform: rotate(360deg); }
}

/* 激活时整个输入框卡片溶解，让位给声波条。只淡出和模糊，不改布局位置。 */
:root [data-ui="composer"].speaker-card,
:root [data-component="composer"].speaker-card {
  filter: blur(0);
  transition:
    opacity 240ms ease,
    filter 240ms ease,
    border-radius 150ms ease;
}
:root [data-ui="composer"].speaker-dissolve,
:root [data-component="composer"].speaker-dissolve {
  opacity: 0;
  filter: blur(3px);
  pointer-events: none;
}
/* 切换会话时新输入框直接落入语音态，禁用过渡以免重播溶解动画。 */
:root [data-ui="composer"].speaker-instant,
:root [data-component="composer"].speaker-instant {
  transition: none;
}

/* ── 声波条：挂在 body 上，按输入框的位置浮出 ───────────── */
.speaker-stage {
  position: fixed;
  z-index: 80;
  height: 76px;
  pointer-events: none;
}
.speaker-bar {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 11px;
  border: 1px solid var(--v2-border-border-base);
  border-radius: 24px;
  background: var(--v2-background-bg-layer-02);
  box-shadow: var(--shadow-lg);
  opacity: 0;
  clip-path: inset(0 28% 0 28% round 24px);
  pointer-events: none;
  transition:
    opacity 240ms ease,
    clip-path 420ms cubic-bezier(.22, .9, .3, 1);
}
.speaker-bar.live {
  opacity: 1;
  clip-path: inset(0 0 0 0 round 24px);
  pointer-events: auto;
}
.speaker-bar.closing {
  opacity: 0;
  clip-path: inset(0 28% 0 28% round 24px);
  transition:
    opacity 220ms ease 60ms,
    clip-path 300ms cubic-bezier(.5, 0, .75, .4);
}

.speaker-bar-mic {
  position: relative;
  flex: none;
  width: 46px;
  height: 46px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  background: color-mix(in srgb, var(--v2-text-text-base) 8%, transparent);
  color: var(--v2-text-text-base);
}
.speaker-bar-mic svg {
  width: 19px;
  height: 19px;
  display: block;
}
.speaker-bar-mic::after {
  content: "";
  position: absolute;
  inset: -1px;
  border-radius: 999px;
  border: 1.5px solid color-mix(in srgb, var(--v2-text-text-base) 45%, transparent);
  opacity: 0;
  animation: speaker-ring 2.4s cubic-bezier(.2, .6, .35, 1) infinite;
  pointer-events: none;
}
@keyframes speaker-ring {
  0% { transform: scale(1); opacity: .42; }
  70%, 100% { transform: scale(1.52); opacity: 0; }
}

.speaker-canvas {
  flex: 1;
  align-self: stretch;
  min-width: 0;
  height: 100%;
  display: block;
  color: var(--v2-text-text-base);
}

/* 字幕浮在声波条上方居中，带实色底板避免和背后内容混在一起。 */
.speaker-text {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 12px);
  transform: translateX(-50%);
  width: max-content;
  max-width: 100%;
  padding: 5px 16px;
  border: 1px solid var(--v2-border-border-base);
  border-radius: 18px;
  background: var(--v2-background-bg-layer-02);
  box-shadow: var(--shadow-lg);
  color: var(--v2-text-text-base);
  font-size: 14px;
  line-height: 24px;
  letter-spacing: .02em;
  text-align: center;
  white-space: normal;
  overflow-wrap: anywhere;
  pointer-events: none;
  transform: translateX(-50%) translateY(0) scale(1);
  transform-origin: 50% 100%;
  will-change: opacity, transform;
  transition:
    opacity 160ms ease,
    transform 220ms cubic-bezier(.22, .9, .3, 1),
    visibility 160ms linear;
}
.speaker-text::before {
  content: "";
  display: inline-block;
  width: 6px;
  height: 6px;
  margin-right: 9px;
  border-radius: 999px;
  background: currentColor;
  opacity: .5;
  vertical-align: 2px;
  animation: speaker-caption-dot 1.3s ease-in-out infinite;
}
.speaker-text[data-empty="true"] {
  opacity: 0;
  visibility: hidden;
  transform: translateX(-50%) translateY(5px) scale(.97);
}
/* 发送时字幕轻轻上浮淡出，不再硬切；同时麦克风圆钮做一次轻微回弹。 */
.speaker-text[data-sending="true"] {
  opacity: 0;
  transform: translateX(-50%) translateY(-7px) scale(.97);
  transition:
    opacity 160ms cubic-bezier(.4, 0, .8, .3),
    transform 180ms cubic-bezier(.4, 0, .8, .3),
    visibility 160ms linear;
}
.speaker-bar.sent .speaker-bar-mic {
  animation: speaker-mic-tick 280ms cubic-bezier(.3, 0, .2, 1);
}
@keyframes speaker-mic-tick {
  0% { transform: scale(1); }
  35% { transform: scale(.88); }
  100% { transform: scale(1); }
}
@keyframes speaker-caption-dot {
  50% { opacity: .15; }
}
.speaker-char {
  display: inline-block;
  white-space: pre;
  animation: speaker-char-fly 320ms cubic-bezier(.18, .85, .32, 1) both;
}
@keyframes speaker-char-fly {
  from {
    opacity: 0;
    transform: translateY(10px) scale(.78);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

.speaker-sent {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 12px);
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 5px 14px;
  border: 1px solid var(--v2-border-border-base);
  border-radius: 18px;
  background: var(--v2-background-bg-layer-02);
  box-shadow: var(--shadow-lg);
  color: var(--v2-text-text-muted);
  font-size: 13px;
  line-height: 24px;
  letter-spacing: .02em;
  white-space: nowrap;
  opacity: 0;
  pointer-events: none;
}
.speaker-sent::before {
  content: "";
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: currentColor;
}
.speaker-sent.show {
  animation: speaker-sent-flash 1.5s cubic-bezier(.22, .9, .3, 1) both;
}
@keyframes speaker-sent-flash {
  0% { opacity: 0; transform: translate(-50%, 46px) scale(.9); filter: blur(6px); }
  14% { opacity: 1; transform: translate(-50%, 0) scale(1); filter: blur(0); }
  74% { opacity: 1; transform: translate(-50%, 0) scale(1); filter: blur(0); }
  100% { opacity: 0; transform: translate(-50%, -5px) scale(1); filter: blur(0); }
}

@media (prefers-reduced-motion: reduce) {
  .speaker-bar,
  .speaker-bar.live,
  .speaker-bar.closing,
  :root [data-ui="composer"].speaker-card,
  :root [data-component="composer"].speaker-card,
  .speaker-text,
  .speaker-sent,
  .speaker-mic {
    transition-duration: 1ms !important;
    animation-duration: 1ms !important;
  }
  .speaker-bar-mic::after,
  .speaker-bar.sent .speaker-bar-mic,
  .speaker-text::before,
  .speaker-char {
    animation: none;
  }
}
`
