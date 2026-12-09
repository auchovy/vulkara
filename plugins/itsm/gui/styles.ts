/**
 * 票根页的样式。
 *
 * 页面/卡面/正文/描边全部映射到产品的语义变量，深浅色跟着客户端走；
 * 四种票色与光斑只在页面内部定义（组件变量），不往全局加一次性品牌色。
 * 版式与动效照 `.design/itsm-brave.html`，不做二次设计。
 */
export const css = `
.itsm-page {
  --itsm-mint-a: #5ef0b4;
  --itsm-mint-b: #2fd9c2;
  --itsm-mint-ink: #03352a;
  --itsm-sky-a: #6cc6ff;
  --itsm-sky-b: #3f97ff;
  --itsm-sky-ink: #032339;
  --itsm-viol-a: #c3a8ff;
  --itsm-viol-b: #9c7dff;
  --itsm-viol-ink: #220f42;
  --itsm-embr-a: #ffc47e;
  --itsm-embr-b: #ff9a52;
  --itsm-embr-ink: #3a1902;
  --itsm-spot-1: rgba(0, 224, 138, .16);
  --itsm-spot-2: rgba(124, 92, 255, .13);
  --itsm-spot-3: rgba(255, 138, 61, .12);
  --itsm-accent-ink: #0f9c74;
  --itsm-ease: cubic-bezier(.2, .9, .3, 1);
  --itsm-rail: 74px;
  --itsm-title: 26px;

  position: relative;
  display: flex;
  height: 100%;
  min-height: 0;
  flex-direction: column;
  overflow: hidden;
  box-sizing: border-box;
  color: var(--v2-text-text-base);
  background: transparent;
  font-family: var(--font-family-sans);
  font-size: var(--font-size-small);
  -webkit-font-smoothing: antialiased;
}

[data-color-scheme="dark"] .itsm-page {
  --itsm-mint-a: #63f5bb;
  --itsm-mint-b: #2bded4;
  --itsm-mint-ink: #02312a;
  --itsm-sky-a: #77d0ff;
  --itsm-sky-b: #3f9cff;
  --itsm-sky-ink: #032135;
  --itsm-viol-a: #c8b0ff;
  --itsm-viol-b: #9f82ff;
  --itsm-viol-ink: #1e0c3f;
  --itsm-embr-a: #ffcb88;
  --itsm-embr-b: #ff9d58;
  --itsm-embr-ink: #3a1902;
  --itsm-spot-1: rgba(0, 224, 138, .17);
  --itsm-spot-2: rgba(124, 92, 255, .15);
  --itsm-spot-3: rgba(255, 138, 61, .13);
  --itsm-accent-ink: var(--itsm-mint-b);
}

.itsm-page *,
.itsm-page *::before,
.itsm-page *::after {
  box-sizing: border-box;
}

/* ── 背景：三团缓慢漂移的大色斑 ── */
.itsm-stage {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}
.itsm-spot {
  position: absolute;
  border-radius: 50%;
  filter: blur(70px);
  will-change: transform;
}
.itsm-spot[data-s="1"] {
  width: 760px;
  height: 620px;
  left: -220px;
  top: 180px;
  background: var(--itsm-spot-1);
  animation: itsm-drift 26s var(--itsm-ease) infinite alternate;
}
.itsm-spot[data-s="2"] {
  width: 620px;
  height: 560px;
  right: -180px;
  top: 220px;
  background: var(--itsm-spot-2);
  animation: itsm-drift 32s var(--itsm-ease) infinite alternate-reverse;
}
.itsm-spot[data-s="3"] {
  width: 700px;
  height: 480px;
  left: 34%;
  bottom: -320px;
  background: var(--itsm-spot-3);
  animation: itsm-drift 38s var(--itsm-ease) infinite alternate;
}
@keyframes itsm-drift {
  from { transform: translate3d(0, 0, 0) scale(1); }
  to   { transform: translate3d(40px, -30px, 0) scale(1.12); }
}

/* ── 骨架 ── */
/* The page itself never scrolls: the workspace frame stays put and this box owns the scrolling, so the top
   controls and the history drawer never travel with the content. */
.itsm-scroll {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
}
/* 设计稿的内容列是 1040px：票根按设计尺寸排两列，窗口再宽也不把票拉长。 */
.itsm-app {
  position: relative;
  width: 100%;
  max-width: 1040px;
  margin: 0 auto;
  padding: 8px 32px 88px;
}

/* ── 顶部工具条：贴住工作区两端，左边返回、右边身份与历史，不跟着内容列居中 ── */
.itsm-bar {
  position: relative;
  z-index: 2;
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  width: 100%;
  min-height: 48px;
  padding: 8px 32px 0;
}
.itsm-bar-lead {
  display: flex;
  align-items: center;
  min-width: 0;
}
.itsm-bar-cluster {
  display: flex;
  align-items: center;
  gap: 18px;
}
.itsm-bar-button {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  border: 1px solid transparent;
  border-radius: var(--radius-pill);
  background: none;
  padding: 5px 11px;
  color: var(--v2-text-text-muted);
  font: inherit;
  font-size: var(--font-size-x-small);
  letter-spacing: .01em;
  cursor: pointer;
  transition: color .2s var(--itsm-ease), background .2s var(--itsm-ease), border-color .2s var(--itsm-ease);
}
.itsm-bar-button svg {
  width: 12px;
  height: 12px;
  opacity: .9;
}
.itsm-bar-button:hover,
.itsm-bar-button[data-open] {
  color: var(--v2-text-text-base);
  background: color-mix(in srgb, var(--v2-text-text-base) 5%, transparent);
}
.itsm-bar-button:focus-visible {
  outline: 2px solid var(--v2-border-border-focus);
  outline-offset: 2px;
}
.itsm-bar-count {
  min-width: 16px;
  padding: 0 4px;
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, var(--v2-text-text-base) 8%, transparent);
  color: var(--v2-text-text-faint);
  font-family: var(--font-family-mono);
  font-size: var(--font-size-xx-small);
  line-height: 15px;
  text-align: center;
}

.itsm-whose {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--font-size-x-small);
  color: var(--v2-text-text-muted);
  white-space: nowrap;
}
.itsm-whose-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: linear-gradient(135deg, var(--itsm-mint-a), var(--itsm-sky-b));
}
.itsm-whose button {
  border: 0;
  background: none;
  padding: 0;
  color: inherit;
  font: inherit;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 3px;
  text-decoration-color: var(--v2-border-border-muted);
}
.itsm-whose button:hover {
  color: var(--v2-text-text-base);
}

.itsm-notice {
  margin: 18px 0 0;
  font-size: var(--font-size-x-small);
  color: var(--v2-text-text-muted);
}
.itsm-notice[data-tone="error"] {
  color: var(--v2-state-fg-danger);
}
.itsm-empty {
  margin: 0;
  font-size: var(--font-size-x-small);
  color: var(--v2-text-text-faint);
}

/* ── 底部运行条：浮在工作区下沿的一枚胶囊，不占排版，也不压住正文 ── */
.itsm-dock {
  position: absolute;
  left: 50%;
  bottom: 18px;
  z-index: 8;
  display: flex;
  width: min(640px, calc(100% - 40px));
  box-sizing: border-box;
  align-items: center;
  gap: 12px;
  border: 1px solid var(--v2-border-border-muted);
  border-radius: 14px;
  background: var(--v2-background-bg-layer-02);
  padding: 7px 10px 7px 12px;
  translate: -50% 0;
  box-shadow: 0 18px 44px -26px rgb(0 0 0 / 55%), 0 2px 8px -4px rgb(0 0 0 / 18%);
  animation: itsm-dock-in .26s var(--itsm-ease) backwards;
}
.itsm-dock[data-open] {
  border-color: color-mix(in srgb, var(--v2-text-text-base) 22%, transparent);
}
.itsm-dock-open {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: center;
  gap: 10px;
  border: 0;
  border-radius: 10px;
  background: none;
  padding: 2px 4px 2px 2px;
  color: inherit;
  font: inherit;
  text-align: start;
  cursor: pointer;
}
.itsm-dock-open:hover .itsm-dock-title {
  text-decoration: underline;
  text-underline-offset: 3px;
}
.itsm-dock-open:focus-visible {
  outline: 2px solid var(--v2-border-border-focus);
  outline-offset: 1px;
}
.itsm-dock-ring {
  width: 20px;
  height: 20px;
  flex: none;
  border-radius: 50%;
  background: conic-gradient(
    var(--itsm-ring, var(--v2-state-fg-info)) var(--itsm-deg, 0deg),
    color-mix(in srgb, var(--v2-text-text-base) 12%, transparent) 0
  );
  mask: radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 2.5px));
}
.itsm-dock[data-status="done"] .itsm-dock-ring { --itsm-ring: var(--v2-state-fg-success); }
.itsm-dock[data-status="needs_human"] .itsm-dock-ring { --itsm-ring: var(--v2-state-fg-warning); }
.itsm-dock[data-status="failed"] .itsm-dock-ring,
.itsm-dock[data-status="cancelled"] .itsm-dock-ring { --itsm-ring: var(--v2-state-fg-danger); }
.itsm-dock-text {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 1px;
}
.itsm-dock-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-size-small);
  font-weight: var(--font-weight-medium);
  color: var(--v2-text-text-base);
  line-height: var(--line-height-compact);
}
.itsm-dock-count {
  font-family: var(--font-family-mono);
  font-size: var(--font-size-xx-small);
  letter-spacing: .04em;
  color: var(--v2-text-text-faint);
  line-height: 1.2;
}
.itsm-dock-now {
  display: flex;
  min-width: 0;
  flex: 0 1 auto;
  align-items: baseline;
  gap: 8px;
  overflow: hidden;
  font-size: var(--font-size-x-small);
  color: var(--v2-text-text-muted);
  white-space: nowrap;
}
.itsm-dock-now em {
  overflow: hidden;
  text-overflow: ellipsis;
  font-style: normal;
  font-size: var(--font-size-xx-small);
  color: var(--v2-text-text-faint);
}

/* ── 运行条上方的面板：步骤表 / 缺参数 / 存流程共用同一块位置，不铺遮罩盖住整页 ── */
.itsm-panel-scrim {
  position: absolute;
  inset: 0;
  z-index: 7;
}
.itsm-panel {
  position: absolute;
  left: 50%;
  bottom: 78px;
  z-index: 9;
  display: flex;
  width: min(640px, calc(100% - 40px));
  max-height: min(55vh, 380px);
  box-sizing: border-box;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--v2-border-border-muted);
  border-radius: 14px;
  background: var(--v2-background-bg-layer-02);
  box-shadow: var(--v2-elevation-overlay);
  translate: -50% 0;
  animation: itsm-panel-in .22s var(--itsm-ease) backwards;
}
.itsm-panel-head {
  display: flex;
  flex: none;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  padding: 13px 16px 10px;
  border-bottom: 1px solid var(--v2-border-border-muted);
}
.itsm-panel-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-size-small);
  font-weight: var(--font-weight-medium);
  color: var(--v2-text-text-base);
}
.itsm-panel-meta {
  flex: none;
  font-family: var(--font-family-mono);
  font-size: var(--font-size-xx-small);
  letter-spacing: .04em;
  color: var(--v2-text-text-faint);
}
.itsm-panel-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 16px 14px;
  scrollbar-gutter: stable;
}
.itsm-panel-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.itsm-panel-text {
  margin: 0;
  font-size: var(--font-size-x-small);
  line-height: 1.6;
  color: var(--v2-text-text-muted);
}
.itsm-panel-hint {
  font-size: var(--font-size-xx-small);
  line-height: 1.5;
  color: var(--v2-text-text-faint);
}
.itsm-panel [data-component="text-input-v2"] {
  width: 100%;
}
.itsm-panel-foot {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  padding: 10px 16px;
  border-top: 1px solid var(--v2-border-border-muted);
}
.itsm-panel-ghost {
  min-height: 32px;
  border: 1px solid var(--v2-border-border-muted);
  border-radius: var(--radius-md);
  background: none;
  padding: 0 14px;
  color: var(--v2-text-text-muted);
  font-family: inherit;
  font-size: var(--font-size-small);
  cursor: pointer;
  transition: color .2s var(--itsm-ease), background .2s var(--itsm-ease);
}
.itsm-panel-ghost:hover {
  color: var(--v2-text-text-base);
  background: color-mix(in srgb, var(--v2-text-text-base) 5%, transparent);
}
.itsm-panel-ghost:focus-visible {
  outline: 2px solid var(--v2-border-border-focus);
  outline-offset: 2px;
}
.itsm-panel-foot .itsm-primary {
  padding: 8px 16px;
}
.itsm-panel-link {
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  padding: 4px 8px;
  color: var(--v2-text-text-muted);
  font: inherit;
  font-size: var(--font-size-x-small);
  cursor: pointer;
}
.itsm-panel-link:hover {
  color: var(--v2-text-text-base);
  background: color-mix(in srgb, var(--v2-text-text-base) 5%, transparent);
}
.itsm-panel-link:focus-visible {
  outline: 2px solid var(--v2-border-border-focus);
  outline-offset: 1px;
}
.itsm-plan-stage + .itsm-plan-stage {
  margin-top: 10px;
}
.itsm-plan-stage-name {
  margin-bottom: 3px;
  font-size: var(--font-size-xx-small);
  font-weight: var(--font-weight-medium);
  letter-spacing: .06em;
  color: var(--v2-text-text-faint);
}

.itsm-dock-actions {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 8px;
}
.itsm-dock-save {
  display: inline-flex;
  align-items: center;
  border: 1px solid var(--v2-border-border-muted);
  border-radius: var(--radius-pill);
  background: none;
  padding: 4px 11px;
  color: var(--v2-text-text-muted);
  font: inherit;
  font-size: var(--font-size-x-small);
  white-space: nowrap;
  cursor: pointer;
  transition: color .2s var(--itsm-ease), border-color .2s var(--itsm-ease), background .2s var(--itsm-ease);
}
.itsm-dock-save:hover,
.itsm-dock-save[data-on] {
  border-color: color-mix(in srgb, var(--v2-text-text-base) 26%, transparent);
  color: var(--v2-text-text-base);
  background: color-mix(in srgb, var(--v2-text-text-base) 6%, transparent);
}
.itsm-dock-save:focus-visible {
  outline: 2px solid var(--v2-border-border-focus);
  outline-offset: 2px;
}
.itsm-stop {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 5px;
  border: 1px solid var(--v2-border-border-muted);
  border-radius: var(--radius-pill);
  background: none;
  padding: 3px 10px 3px 8px;
  color: var(--v2-text-text-muted);
  font: inherit;
  font-size: var(--font-size-x-small);
  cursor: pointer;
  transition: color .2s var(--itsm-ease), border-color .2s var(--itsm-ease), background .2s var(--itsm-ease);
}
.itsm-stop svg {
  width: 7px;
  height: 7px;
}
.itsm-stop:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--v2-state-fg-danger) 55%, transparent);
  background: color-mix(in srgb, var(--v2-state-fg-danger) 8%, transparent);
  color: var(--v2-state-fg-danger);
}
.itsm-stop:disabled {
  opacity: .5;
  cursor: default;
}
.itsm-stop:focus-visible {
  outline: 2px solid var(--v2-border-border-focus);
  outline-offset: 2px;
}

/* 具体步骤表：模板里的全量步骤，跑过的贴状态，没跑到的就是等待 */
.itsm-plan-step {
  display: grid;
  grid-template-columns: 12px minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  padding: 3px 0;
  font-size: var(--font-size-x-small);
  color: var(--v2-text-text-faint);
}
.itsm-plan-step[data-status="running"] {
  color: var(--v2-text-text-base);
}
.itsm-plan-step[data-status="failed"] {
  color: var(--v2-state-fg-danger);
}
.itsm-plan-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.itsm-plan-ms {
  font-family: var(--font-family-mono);
  font-size: var(--font-size-xx-small);
  color: var(--v2-text-text-faint);
}
.itsm-plan-mark {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--v2-text-text-base) 20%, transparent);
}
.itsm-plan-step[data-status="done"] .itsm-plan-mark {
  background: var(--v2-state-fg-success);
  box-shadow: none;
  mask: no-repeat center / 8px 8px
    url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='M2.5 6.2 4.9 8.6 9.5 3.4' fill='none' stroke='%23000' stroke-width='1.9' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
}
.itsm-plan-step[data-status="running"] .itsm-plan-mark {
  background: var(--v2-state-fg-info);
  box-shadow: none;
  animation: itsm-pulse 1.8s ease-in-out infinite;
}
.itsm-plan-step[data-status="skipped"] .itsm-plan-mark {
  background: var(--v2-text-text-faint);
  box-shadow: none;
  opacity: .6;
  mask: no-repeat center / 8px 8px
    url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='M3.2 6h5.6' fill='none' stroke='%23000' stroke-width='1.9' stroke-linecap='round'/%3E%3C/svg%3E");
}
.itsm-plan-step[data-status="failed"] .itsm-plan-mark {
  background: var(--v2-state-fg-danger);
  box-shadow: none;
  mask: no-repeat center / 8px 8px
    url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='M3.4 3.4l5.2 5.2M8.6 3.4l-5.2 5.2' fill='none' stroke='%23000' stroke-width='1.9' stroke-linecap='round'/%3E%3C/svg%3E");
}

/* ── 分区标题 ── */
.itsm-sect {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
  margin: 26px 0 18px;
}
.itsm-sect h2 {
  margin: 0;
  font-size: var(--font-size-xx-small);
  font-weight: var(--font-weight-bold);
  letter-spacing: .22em;
  text-transform: uppercase;
  color: var(--v2-text-text-faint);
}
.itsm-sect span {
  font-size: var(--font-size-xx-small);
  color: var(--v2-text-text-faint);
  letter-spacing: .06em;
}
.itsm-bar,
.itsm-sect {
  animation: itsm-fadein .8s var(--itsm-ease) backwards;
}
.itsm-bar { animation-delay: 0s; }
.itsm-sect { animation-delay: .1s; }

/* ── 票根：设计稿的两列网格，单张票不拉宽 ── */
.itsm-stubs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 22px 20px;
}

.itsm-stub {
  position: relative;
  display: flex;
  min-height: 186px;
  border-radius: 13px;
  overflow: hidden;
  rotate: var(--tilt, 0deg);
  box-shadow: var(--v2-elevation-overlay);
  transition: rotate .5s var(--itsm-ease), scale .5s var(--itsm-ease), translate .5s var(--itsm-ease), box-shadow .5s var(--itsm-ease);
  cursor: pointer;
  will-change: translate, rotate, scale;
  background: linear-gradient(140deg, var(--h-a), var(--h-b));
  background-size: 190% 190%;
  background-position: 0% 50%;
  color: var(--h-ink);
}
.itsm-stub:nth-child(1) { --tilt: -1.5deg; --delay: .18s; }
.itsm-stub:nth-child(2) { --tilt: 1.3deg;  --delay: .26s; }
.itsm-stub:nth-child(3) { --tilt: 1.1deg;  --delay: .34s; }
.itsm-stub:nth-child(4) { --tilt: -1.2deg; --delay: .42s; }

.itsm-stub[data-hue="mint"] { --h-a: var(--itsm-mint-a); --h-b: var(--itsm-mint-b); --h-ink: var(--itsm-mint-ink); }
.itsm-stub[data-hue="sky"]  { --h-a: var(--itsm-sky-a);  --h-b: var(--itsm-sky-b);  --h-ink: var(--itsm-sky-ink); }
.itsm-stub[data-hue="viol"] { --h-a: var(--itsm-viol-a); --h-b: var(--itsm-viol-b); --h-ink: var(--itsm-viol-ink); }
.itsm-stub[data-hue="embr"] { --h-a: var(--itsm-embr-a); --h-b: var(--itsm-embr-b); --h-ink: var(--itsm-embr-ink); }

.itsm-stubs .itsm-stub {
  animation:
    itsm-rise .7s var(--itsm-ease) backwards,
    itsm-flow 40s ease-in-out infinite alternate;
  animation-delay: var(--delay), calc(var(--delay) + 1.2s);
}
.itsm-stub:nth-child(2) { animation-duration: .7s, 46s; }
.itsm-stub:nth-child(3) { animation-duration: .7s, 52s; }
.itsm-stub:nth-child(4) { animation-duration: .7s, 43s; }

.itsm-stub:active {
  scale: .992;
}
.itsm-stub:hover {
  rotate: 0deg;
  translate: 0 -5px;
  scale: 1.014;
}
.itsm-stub:focus-visible {
  outline: 2px solid var(--v2-border-border-focus);
  outline-offset: 3px;
}

.itsm-stub::before {
  content: "";
  position: absolute;
  left: var(--itsm-rail);
  top: 14px;
  bottom: 14px;
  border-left: 1.5px dashed currentColor;
  opacity: .28;
  transition: opacity .3s var(--itsm-ease);
}
.itsm-stub:hover::before {
  opacity: .58;
}
.itsm-stub::after {
  content: "";
  position: absolute;
  left: calc(var(--itsm-rail) - 5.5px);
  top: 0;
  bottom: 0;
  width: 11px;
  background:
    radial-gradient(circle at 50% 0, var(--color-main, var(--v2-background-bg-base)) 5.5px, transparent 6px),
    radial-gradient(circle at 50% 100%, var(--color-main, var(--v2-background-bg-base)) 5.5px, transparent 6px);
}

.itsm-rail {
  position: relative;
  z-index: 1;
  width: var(--itsm-rail);
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  padding: 15px 0;
}
.itsm-rail-no {
  font-family: var(--font-family-mono);
  font-size: var(--font-size-xx-small);
  letter-spacing: .1em;
  opacity: .72;
  writing-mode: vertical-rl;
  text-orientation: mixed;
}
.itsm-rail-mark {
  font-size: var(--font-size-xx-small);
  font-weight: var(--font-weight-bold);
  letter-spacing: .24em;
  writing-mode: vertical-rl;
  text-orientation: mixed;
  transition: letter-spacing .5s var(--itsm-ease);
}
.itsm-stub:hover .itsm-rail-mark {
  letter-spacing: .34em;
}

.itsm-body {
  position: relative;
  z-index: 1;
  flex: 1;
  min-width: 0;
  padding: 15px 18px 15px 4px;
  display: flex;
  flex-direction: column;
}
.itsm-stub-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: var(--font-size-xx-small);
  font-weight: var(--font-weight-bold);
  letter-spacing: .12em;
  text-transform: uppercase;
}
.itsm-page h3 {
  margin: 9px 0 0;
  font-size: var(--font-size-large);
  font-weight: var(--font-weight-bold);
  letter-spacing: -.018em;
  line-height: 1.28;
}
.itsm-stub-note {
  margin: 6px 0 0;
  font-size: var(--font-size-x-small);
  line-height: 1.5;
}
.itsm-stub-flow {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  margin: 12px 0 0;
  font-size: var(--font-size-xx-small);
  letter-spacing: .04em;
}
.itsm-stub-flow i {
  font-style: normal;
  opacity: .55;
}
.itsm-stub-foot {
  margin-top: auto;
  padding-top: 13px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.itsm-stub-count {
  font-family: var(--font-family-mono);
  font-size: var(--font-size-xx-small);
  letter-spacing: .05em;
}
.itsm-stub-go {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--font-size-x-small);
  font-weight: var(--font-weight-bold);
  letter-spacing: .02em;
}
.itsm-stub-go::after {
  content: "";
  width: 17px;
  height: 17px;
  border-radius: 50%;
  background: currentColor;
  opacity: .85;
  mask: no-repeat center / 8px 8px
    url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'%3E%3Cpath d='M2 5h6M5.5 2.2 8.3 5l-2.8 2.8' fill='none' stroke='%23000' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  transition: translate .35s var(--itsm-ease);
}
.itsm-stub:hover .itsm-stub-go::after {
  translate: 4px 0;
}

/* ── 展开态：票翻开成撰写面 ── */
.itsm-page[data-view="write"] .itsm-stubs {
  grid-template-columns: minmax(0, 1fr);
}
.itsm-page[data-view="write"] .itsm-stub:not([data-open]) {
  display: none;
}
.itsm-page[data-view="write"] .itsm-stub[data-open] {
  --tilt: 0deg;
  display: block;
  animation: itsm-expand .46s var(--itsm-ease) backwards;
  min-height: 0;
  color: var(--v2-text-text-base);
  background: var(--v2-background-bg-layer-01);
  border: 1px solid var(--v2-border-border-muted);
  box-shadow: var(--v2-elevation-overlay);
  cursor: default;
  translate: 0 0;
  scale: 1;
  rotate: 0deg;
}
.itsm-page[data-view="write"] .itsm-stub[data-open]::before,
.itsm-page[data-view="write"] .itsm-stub[data-open]::after,
.itsm-page[data-view="write"] .itsm-stub[data-open] > .itsm-rail {
  display: none;
}
.itsm-page[data-view="write"] .itsm-stub[data-open] .itsm-stub-foot {
  display: none;
}
.itsm-page[data-view="write"] .itsm-stub[data-open] .itsm-body {
  padding: 24px 24px 0;
}

.itsm-write {
  display: none;
  padding: 18px 24px 20px;
}
.itsm-page[data-view="write"] .itsm-stub[data-open] .itsm-write {
  display: block;
}
.itsm-back {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  padding: 4px 8px 4px 4px;
  color: var(--v2-text-text-muted);
  font: inherit;
  font-size: var(--font-size-x-small);
  cursor: pointer;
  transition: color .2s var(--itsm-ease), background .2s var(--itsm-ease);
}
.itsm-back svg {
  width: 12px;
  height: 12px;
}
.itsm-back:hover {
  color: var(--v2-text-text-base);
  background: color-mix(in srgb, var(--v2-text-text-base) 5%, transparent);
}
.itsm-back:focus-visible {
  outline: 2px solid var(--v2-border-border-focus);
  outline-offset: 2px;
}

.itsm-w-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--font-size-xx-small);
  font-weight: var(--font-weight-bold);
  letter-spacing: .18em;
  text-transform: uppercase;
  color: var(--v2-text-text-faint);
}
.itsm-w-label svg {
  width: 12px;
  height: 12px;
  opacity: .95;
}
.itsm-input {
  display: block;
  width: 100%;
  field-sizing: content;
  min-height: 94px;
  margin-top: 10px;
  padding: 13px 15px;
  border: 1px solid var(--v2-border-border-muted);
  border-radius: var(--radius-lg);
  background: color-mix(in srgb, var(--v2-text-text-base) 3%, transparent);
  color: var(--v2-text-text-base);
  font-family: inherit;
  font-size: var(--font-size-small);
  line-height: 1.7;
  letter-spacing: -.004em;
  resize: none;
  overflow: hidden;
  transition: border-color .2s var(--itsm-ease), background .2s var(--itsm-ease), box-shadow .2s var(--itsm-ease);
}
.itsm-input:hover {
  border-color: var(--v2-border-border-strong);
}
.itsm-input:focus {
  outline: none;
  border-color: color-mix(in srgb, var(--itsm-mint-b) 62%, var(--v2-text-text-base));
  background: color-mix(in srgb, var(--v2-text-text-base) 1.5%, transparent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--itsm-mint-b) 15%, transparent);
}
.itsm-input::placeholder {
  color: var(--v2-text-text-faint);
  opacity: .75;
}
.itsm-w-error {
  margin: 12px 0 0;
  font-size: var(--font-size-x-small);
  color: var(--v2-state-fg-danger);
}

/* ── 底部操作条 ── */
.itsm-w-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 16px;
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--v2-border-border-muted);
}
.itsm-primary {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  border: 0;
  padding: 11px 20px;
  border-radius: var(--radius-md);
  background: var(--v2-background-bg-inverse);
  color: var(--v2-text-text-inverse);
  font-family: inherit;
  font-size: var(--font-size-small);
  font-weight: var(--font-weight-bold);
  letter-spacing: .02em;
  cursor: pointer;
  transition: translate .2s var(--itsm-ease), scale .14s var(--itsm-ease), opacity .2s;
}
.itsm-primary:hover {
  translate: 0 -1px;
  opacity: .93;
}
.itsm-primary:active {
  translate: 0 0;
  scale: .985;
}
.itsm-primary:disabled {
  opacity: .4;
  cursor: not-allowed;
  translate: 0 0;
  scale: 1;
}
.itsm-primary:focus-visible {
  outline: 2px solid var(--v2-border-border-focus);
  outline-offset: 2px;
}
.itsm-primary svg {
  width: 13px;
  height: 13px;
  transition: translate .3s var(--itsm-ease);
}
.itsm-primary:hover svg {
  translate: 2px 0;
}

/* ── 历史抽屉：从右侧压过来，页面本身不动 ── */
.itsm-drawer-scrim {
  position: absolute;
  inset: 0;
  z-index: 10;
  background: color-mix(in srgb, #000 30%, transparent);
  animation: itsm-scrim-in .2s var(--itsm-ease) backwards;
}
.itsm-drawer {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 11;
  display: flex;
  width: min(400px, 88%);
  flex-direction: column;
  border-left: 1px solid var(--v2-border-border-muted);
  background: var(--v2-background-bg-layer-01);
  box-shadow: var(--v2-elevation-overlay);
  animation: itsm-drawer-in .26s var(--itsm-ease) backwards;
}
.itsm-drawer-head {
  display: flex;
  flex: none;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 22px 22px 14px;
  border-bottom: 1px solid var(--v2-border-border-muted);
}
.itsm-drawer-title {
  display: block;
  font-size: var(--font-size-small);
  font-weight: var(--font-weight-bold);
  letter-spacing: .01em;
  color: var(--v2-text-text-base);
}
.itsm-drawer-close {
  display: grid;
  flex: none;
  place-items: center;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--v2-text-text-faint);
  cursor: pointer;
}
.itsm-drawer-close svg {
  width: 12px;
  height: 12px;
}
.itsm-drawer-close:hover {
  color: var(--v2-text-text-base);
  background: color-mix(in srgb, var(--v2-text-text-base) 6%, transparent);
}
.itsm-drawer-close:focus-visible {
  outline: 2px solid var(--v2-border-border-focus);
  outline-offset: 2px;
}
.itsm-drawer-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 6px 22px 24px;
}
.itsm-drawer-heading {
  display: flex;
  min-width: 0;
  flex-direction: column;
}
.itsm-drawer-back {
  display: inline-flex;
  align-self: flex-start;
  align-items: center;
  gap: 4px;
  margin-bottom: 6px;
  border: 0;
  background: none;
  padding: 2px 6px 2px 2px;
  color: var(--v2-text-text-faint);
  font: inherit;
  font-size: var(--font-size-xx-small);
  cursor: pointer;
}
.itsm-drawer-back svg {
  width: 10px;
  height: 10px;
}
.itsm-drawer-back:hover {
  color: var(--v2-text-text-base);
}
.itsm-drawer-back:focus-visible {
  outline: 2px solid var(--v2-border-border-focus);
  outline-offset: 2px;
}

/* ── 运行详情 ── */
.itsm-detail-meta {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 16px;
  margin: 10px 0 4px;
}
.itsm-detail-meta dt {
  font-size: var(--font-size-xx-small);
  letter-spacing: .04em;
  color: var(--v2-text-text-faint);
}
.itsm-detail-meta dd {
  margin: 3px 0 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-size-x-small);
  color: var(--v2-text-text-base);
}
.itsm-detail-note {
  margin: 14px 0 0;
  padding: 9px 12px;
  border-inline-start: 2px solid var(--v2-border-border-muted);
  border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
  background: color-mix(in srgb, var(--v2-text-text-base) 3%, transparent);
  font-size: var(--font-size-x-small);
}
.itsm-detail-note[data-tone="error"] {
  border-inline-start-color: var(--v2-state-fg-danger);
}
.itsm-detail-note[data-tone="warn"] {
  border-inline-start-color: var(--v2-state-fg-warning);
}
.itsm-detail-note b {
  display: block;
  margin-bottom: 3px;
  font-size: var(--font-size-xx-small);
  font-weight: var(--font-weight-medium);
  letter-spacing: .04em;
}
.itsm-detail-note span {
  font-family: var(--font-family-mono);
  font-size: var(--font-size-xx-small);
  color: var(--v2-text-text-faint);
}
.itsm-detail-note p {
  margin: 3px 0 0;
  color: var(--v2-text-text-muted);
  line-height: 1.5;
  word-break: break-word;
}
.itsm-detail-steps {
  margin-top: 16px;
  padding-top: 10px;
  border-top: 1px solid var(--v2-border-border-muted);
}
.itsm-detail-steps .itsm-plan-step {
  grid-template-columns: 12px minmax(0, 1fr) auto;
  padding: 4px 0;
}
.itsm-detail-json {
  grid-column: 2 / -1;
  margin: 2px 0 4px;
}
.itsm-detail-json summary {
  color: var(--v2-text-text-faint);
  font-size: var(--font-size-xx-small);
  cursor: pointer;
}
.itsm-detail-json pre {
  max-height: 220px;
  margin: 6px 0 0;
  padding: 8px 10px;
  overflow: auto;
  border: 1px solid var(--v2-border-border-muted);
  border-radius: var(--radius-sm);
  background: var(--v2-background-bg-layer-01);
  color: var(--v2-text-text-muted);
  font-family: var(--font-family-mono);
  font-size: var(--font-size-xx-small);
  line-height: 1.5;
}

.itsm-ledger-row {
  display: grid;
  width: 100%;
  grid-template-columns: 6px minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  border: 0;
  border-radius: var(--radius-md);
  background: none;
  padding: 12px 8px;
  color: inherit;
  font: inherit;
  text-align: start;
  cursor: pointer;
  transition: background .18s var(--itsm-ease);
}
.itsm-ledger-row:hover {
  background: color-mix(in srgb, var(--v2-text-text-base) 4%, transparent);
}
.itsm-ledger-row:focus-visible {
  outline: 2px solid var(--v2-border-border-focus);
  outline-offset: -2px;
}
.itsm-ledger-row + .itsm-ledger-row {
  border-top: 1px solid var(--v2-border-border-muted);
  border-start-start-radius: 0;
  border-start-end-radius: 0;
}
.itsm-ledger-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--v2-text-text-faint);
}
.itsm-ledger-dot[data-status="running"] { background: var(--v2-state-fg-info); }
.itsm-ledger-dot[data-status="done"] { background: var(--v2-state-fg-success); }
.itsm-ledger-dot[data-status="failed"],
.itsm-ledger-dot[data-status="cancelled"] { background: var(--v2-state-fg-danger); }
.itsm-ledger-dot[data-status="needs_human"] { background: var(--v2-state-fg-warning); }
.itsm-ledger-main {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 4px;
}
.itsm-ledger-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-size-small);
  font-weight: var(--font-weight-medium);
  color: var(--v2-text-text-base);
}
.itsm-ledger-meta {
  font-size: var(--font-size-xx-small);
  color: var(--v2-text-text-faint);
  letter-spacing: .02em;
}
.itsm-ledger-chip {
  padding: 3px 8px;
  border-radius: var(--radius-pill);
  background: var(--v2-background-bg-layer-02);
  color: var(--v2-text-text-muted);
  font-size: var(--font-size-xx-small);
  letter-spacing: .04em;
}
.itsm-ledger-chip[data-status="done"] { color: var(--v2-state-fg-success); }
.itsm-ledger-chip[data-status="failed"],
.itsm-ledger-chip[data-status="cancelled"] { color: var(--v2-state-fg-danger); }
.itsm-ledger-chip[data-status="needs_human"] { color: var(--v2-state-fg-warning); }
.itsm-ledger-chip[data-status="running"] { color: var(--v2-state-fg-info); }

/* ── 档案字段 ── */
.itsm-form-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.itsm-form-field > span {
  font-size: var(--font-size-x-small);
  color: var(--v2-text-text-muted);
}

/* ── 动效 ── */
@keyframes itsm-fadein {
  from { opacity: 0; translate: 0 10px; }
  to   { opacity: 1; translate: 0 0; }
}
@keyframes itsm-rise {
  from { opacity: 0; scale: .93; }
  to   { opacity: 1; scale: 1; }
}
@keyframes itsm-flow {
  from { background-position: 26% 46%; }
  to   { background-position: 74% 54%; }
}
@keyframes itsm-expand {
  from { opacity: 0; scale: .975; translate: 0 12px; }
  to   { opacity: 1; scale: 1; translate: 0 0; }
}
@keyframes itsm-dock-in {
  from { translate: -50% 12px; opacity: 0; }
  to   { translate: -50% 0; opacity: 1; }
}
@keyframes itsm-panel-in {
  from { translate: -50% 8px; opacity: 0; }
  to   { translate: -50% 0; opacity: 1; }
}
@keyframes itsm-pulse {
  0%, 100% { opacity: 1; }
  50%      { opacity: .35; }
}
@keyframes itsm-scrim-in {
  from { opacity: 0; }
  to   { opacity: 1; }
}
@keyframes itsm-drawer-in {
  from { translate: 24px 0; opacity: 0; }
  to   { translate: 0 0; opacity: 1; }
}
@keyframes itsm-rowin {
  from { opacity: 0; translate: 0 -5px; }
  to   { opacity: 1; translate: 0 0; }
}

::view-transition-old(root) { animation-duration: .14s; }
::view-transition-new(root) { animation-duration: .26s; }

@media (prefers-reduced-motion: reduce) {
  .itsm-page *,
  .itsm-page *::before,
  .itsm-page *::after {
    animation-duration: .01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: .01ms !important;
  }
}

/* ── 我的流程：和可办流程同一套票根，点击落到它自己的模板上 ── */
.itsm-flows {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 22px 20px;
  margin-bottom: 8px;
}
.itsm-flows .itsm-stub {
  animation:
    itsm-rise .7s var(--itsm-ease) backwards,
    itsm-flow 44s ease-in-out infinite alternate;
  animation-delay: var(--delay, .18s), calc(var(--delay, .18s) + 1.2s);
}
/* 撰写时只留打开的那张票，下面的固化流程收起。 */
.itsm-page[data-view="write"] .itsm-flows {
  display: none;
}
/* 固化流程卡脚上的删除；不抢整张票的点击，只在悬停/聚焦时变红。 */
.itsm-stub-foot-end {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.itsm-flow-del {
  display: inline-flex;
  width: 22px;
  height: 22px;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  padding: 0;
  color: var(--h-ink);
  opacity: .5;
  cursor: pointer;
  transition: opacity .16s, color .16s, background-color .16s;
}
.itsm-flow-del svg {
  width: 15px;
  height: 15px;
}
.itsm-flow-del:hover,
.itsm-flow-del:focus-visible,
.itsm-flow-del[data-arm] {
  opacity: 1;
  color: var(--v2-state-fg-danger);
  background: color-mix(in srgb, var(--v2-state-fg-danger) 12%, transparent);
}
.itsm-flow-del[data-arm] {
  background: color-mix(in srgb, var(--v2-state-fg-danger) 18%, transparent);
}
.itsm-flow-del:disabled {
  opacity: .4;
  cursor: default;
}

/* ── 删除的两段式图标：第一次点换成勾，第二下才真删 ── */
.itsm-stub-error {
  margin: 0;
  font-size: var(--font-size-xx-small);
  line-height: 1.5;
  color: var(--v2-state-fg-danger);
}

/* ── 档案编辑：就地在页面里铺开，不再弹窗 ── */
.itsm-editor {
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin-bottom: 28px;
  border: 1px solid var(--v2-border-border-muted);
  border-radius: 14px;
  background: var(--v2-background-bg-layer-02);
  padding: 18px 20px;
  animation: itsm-expand .28s var(--itsm-ease) backwards;
}
.itsm-editor-head {
  display: flex;
  align-items: baseline;
  gap: 10px;
}
.itsm-editor-head h2 {
  margin: 0;
  font-size: var(--font-size-large);
  font-weight: var(--font-weight-bold);
  letter-spacing: -.012em;
}
.itsm-editor-head span {
  font-size: var(--font-size-xx-small);
  color: var(--v2-text-text-faint);
}
.itsm-editor-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px 18px;
}
.itsm-editor-grid .itsm-form-field:last-child {
  grid-column: 1 / -1;
}
.itsm-editor-foot {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}

@media (max-width: 820px) {
  .itsm-stubs,
  .itsm-flows,
  .itsm-stubs:has(> :nth-child(2)) { grid-template-columns: minmax(0, 1fr); }
  .itsm-app { padding: 8px 20px 84px; }
  .itsm-bar { padding-inline: 20px; }
  .itsm-dock,
  .itsm-panel { width: calc(100% - 24px); }
  .itsm-dock-now { display: none; }
  .itsm-editor-grid { grid-template-columns: minmax(0, 1fr); }
}
`
