/**
 * 插件自己画的少数部件：状态点、场景卡、标签与引导层。
 * 颜色、字号、间距、圆角全部走产品已有的语义变量，深浅色由变量自己跟随主题。
 */
export const css = `
.hytim-status {
  display: inline-flex;
  align-items: center;
  gap: calc(var(--spacing) * 1.5);
  font-size: var(--font-size-small);
  color: var(--v2-text-text-muted);
}
.hytim-status[data-state="ready"] { color: var(--v2-text-text-base); }
.hytim-status[data-state="failed"] { color: var(--v2-state-fg-danger); }
.hytim-status-dot {
  width: calc(var(--spacing) * 1.5);
  height: calc(var(--spacing) * 1.5);
  border-radius: 999px;
  background: var(--v2-icon-icon-muted);
}
.hytim-status[data-state="ready"] .hytim-status-dot { background: var(--v2-system-accent); }
.hytim-status[data-state="failed"] .hytim-status-dot { background: var(--v2-state-fg-danger); }
.hytim-status[data-state="connecting"] .hytim-status-dot,
.hytim-status[data-state="restarting"] .hytim-status-dot {
  background: var(--v2-system-accent);
  animation: hytim-pulse 1.4s ease-in-out infinite;
}
@keyframes hytim-pulse {
  0%, 100% { opacity: 0.35; }
  50% { opacity: 1; }
}

.hytim-chips {
  display: flex;
  flex-wrap: wrap;
  gap: calc(var(--spacing) * 1.5);
  justify-content: flex-end;
}
.hytim-chip {
  display: inline-flex;
  align-items: center;
  gap: calc(var(--spacing) * 1);
  max-width: 22rem;
  padding: calc(var(--spacing) * 1) calc(var(--spacing) * 2);
  border: 1px solid var(--v2-border-border-base);
  border-radius: 999px;
  background: var(--v2-background-bg-layer-02);
  color: var(--v2-text-text-base);
  font-size: var(--font-size-x-small);
  line-height: var(--line-height-compact);
}
.hytim-chip[data-muted="true"] {
  border-color: var(--v2-border-border-muted);
  background: transparent;
  color: var(--v2-text-text-muted);
}
.hytim-chip-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hytim-chip-remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: calc(var(--spacing) * 3.5);
  height: calc(var(--spacing) * 3.5);
  border: 0;
  padding: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--v2-icon-icon-muted);
  cursor: pointer;
}
.hytim-chip-remove:hover {
  background: var(--v2-overlay-simple-overlay-hover);
  color: var(--v2-text-text-base);
}
.hytim-chip-remove:focus-visible {
  outline: 2px solid var(--v2-border-border-focus);
  outline-offset: 1px;
}

.hytim-summary {
  display: flex;
  flex-direction: column;
  gap: calc(var(--spacing) * 0.5);
  max-width: 34rem;
  color: var(--v2-text-text-muted);
  font-size: var(--font-size-x-small);
  line-height: var(--line-height-base);
  white-space: pre-wrap;
}
.hytim-summary-line { color: var(--v2-text-text-muted); }
.hytim-inline-note {
  color: var(--v2-text-text-faint);
  font-size: var(--font-size-x-small);
  line-height: var(--line-height-compact);
}
.hytim-error {
  margin-bottom: calc(var(--spacing) * 3);
  padding: calc(var(--spacing) * 2) calc(var(--spacing) * 3);
  border: 1px solid color-mix(in srgb, var(--v2-state-fg-danger) 40%, transparent);
  border-radius: var(--radius-md);
  background: color-mix(in srgb, var(--v2-state-fg-danger) 8%, transparent);
  color: var(--v2-state-fg-danger);
  font-size: var(--font-size-x-small);
  line-height: var(--line-height-base);
}

.hytim-cards {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: calc(var(--spacing) * 2);
  width: 100%;
}
.hytim-card {
  display: flex;
  flex-direction: column;
  gap: calc(var(--spacing) * 1);
  padding: calc(var(--spacing) * 3);
  border: 1px solid var(--v2-border-border-muted);
  border-radius: var(--radius-lg);
  background: var(--v2-background-bg-layer-01);
  color: var(--v2-text-text-base);
  text-align: left;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}
.hytim-card:hover {
  border-color: var(--v2-border-border-base);
  background: var(--v2-background-bg-layer-02);
}
.hytim-card:focus-visible {
  outline: 2px solid var(--v2-border-border-focus);
  outline-offset: 1px;
}
.hytim-card[aria-pressed="true"] {
  border-color: var(--v2-system-accent);
  background: color-mix(in srgb, var(--v2-system-accent) 8%, var(--v2-background-bg-layer-01));
}
.hytim-card-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: calc(var(--spacing) * 2);
  font-size: var(--font-size-base);
  line-height: var(--line-height-compact);
}
.hytim-card-heading {
  display: flex;
  align-items: center;
  gap: calc(var(--spacing) * 1.5);
  min-width: 0;
}
.hytim-card-icon {
  display: inline-flex;
  flex: none;
  color: var(--v2-icon-icon-muted);
}
.hytim-card[aria-pressed="true"] .hytim-card-icon { color: var(--v2-system-accent); }
.hytim-card-body {
  color: var(--v2-text-text-muted);
  font-size: var(--font-size-x-small);
  line-height: var(--line-height-base);
}
.hytim-card-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: calc(var(--spacing) * 4.5);
  height: calc(var(--spacing) * 4.5);
  flex: none;
  border: 1px solid var(--v2-border-border-base);
  border-radius: 999px;
  color: var(--v2-system-accent);
}
.hytim-card[aria-pressed="true"] .hytim-card-mark {
  border-color: var(--v2-system-accent);
  background: var(--v2-system-accent);
  color: var(--v2-background-bg-base);
}

.hytim-onboarding {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: calc(var(--spacing) * 6);
  background: color-mix(in srgb, var(--v2-background-bg-base) 66%, transparent);
  backdrop-filter: blur(28px) saturate(160%);
  -webkit-backdrop-filter: blur(28px) saturate(160%);
  font-family: var(--font-family-sans);
  animation: hytim-onboarding-in 180ms ease-out;
}
@keyframes hytim-onboarding-in {
  from { opacity: 0; }
}
.hytim-onboarding-panel {
  display: flex;
  flex-direction: column;
  width: min(680px, 100%);
  max-height: min(760px, calc(100vh - calc(var(--spacing) * 12)));
  overflow: hidden;
  border: 0.5px solid var(--v2-border-border-base);
  border-radius: var(--radius-popover);
  background: color-mix(in srgb, var(--v2-background-bg-layer-01) 96%, transparent);
  box-shadow: var(--v2-elevation-overlay);
  animation: hytim-onboarding-rise 220ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
@keyframes hytim-onboarding-rise {
  from { opacity: 0; transform: translateY(8px) scale(0.985); }
}
.hytim-onboarding-top {
  display: flex;
  align-items: center;
  gap: calc(var(--spacing) * 4);
  padding: calc(var(--spacing) * 3) calc(var(--spacing) * 4) 0 calc(var(--spacing) * 5);
}
.hytim-onboarding-steps {
  display: flex;
  flex: 1;
  gap: calc(var(--spacing) * 1);
}
.hytim-onboarding-step {
  height: 3px;
  flex: 1;
  border-radius: 999px;
  background: var(--v2-border-border-muted);
  transition: background-color 200ms ease;
}
.hytim-onboarding-step[data-active="true"] { background: var(--v2-system-accent); }
.hytim-onboarding-head {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: calc(var(--spacing) * 0.5);
  padding: calc(var(--spacing) * 5) calc(var(--spacing) * 6) calc(var(--spacing) * 1.5);
  text-align: center;
}
.hytim-onboarding-glyph {
  display: grid;
  place-items: center;
  width: calc(var(--spacing) * 14);
  height: calc(var(--spacing) * 14);
  margin-bottom: calc(var(--spacing) * 2);
  color: var(--v2-icon-icon-accent);
}
.hytim-onboarding-glyph[data-hero="true"] {
  width: calc(var(--spacing) * 24);
  height: calc(var(--spacing) * 24);
}
.hytim-onboarding-glyph svg {
  width: 100%;
  height: 100%;
}
.hytim-onboarding-eyebrow {
  color: var(--v2-text-text-faint);
  font-size: var(--font-size-xx-small);
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.hytim-onboarding-title {
  margin: calc(var(--spacing) * 1) 0 0;
  color: var(--v2-text-text-base);
  font-size: var(--font-size-x-large);
  font-weight: 600;
  line-height: var(--line-height-tight);
}
.hytim-onboarding-lede {
  margin: calc(var(--spacing) * 1.5) 0 0;
  max-width: 34rem;
  color: var(--v2-text-text-muted);
  font-size: var(--font-size-small);
  line-height: var(--line-height-base);
}
.hytim-onboarding-body {
  flex: 1;
  overflow-y: auto;
  padding: calc(var(--spacing) * 4) calc(var(--spacing) * 6) calc(var(--spacing) * 5);
  display: flex;
  flex-direction: column;
  gap: calc(var(--spacing) * 4);
}
.hytim-onboarding-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: calc(var(--spacing) * 3);
  padding: calc(var(--spacing) * 4) calc(var(--spacing) * 6);
  border-top: 1px solid var(--v2-border-border-muted);
  background: var(--v2-background-bg-layer-02);
}
.hytim-onboarding-foot-group {
  display: flex;
  align-items: center;
  gap: calc(var(--spacing) * 2);
}
.hytim-onboarding-link {
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--v2-text-text-faint);
  font-family: var(--font-family-sans);
  font-size: var(--font-size-x-small);
  cursor: pointer;
}
.hytim-onboarding-link:hover { color: var(--v2-text-text-muted); }
.hytim-onboarding-link:focus-visible {
  outline: 2px solid var(--v2-border-border-focus);
  outline-offset: 2px;
  border-radius: var(--radius-xs);
}

/* 首屏主视觉：值守轨道。外圈缓慢自转，卫星点呼吸，中心气泡静止。 */
.hytim-hero { width: 100%; height: 100%; color: var(--v2-system-accent); }
.hytim-hero-spin {
  transform-origin: 80px 80px;
  animation: hytim-hero-spin 48s linear infinite;
}
.hytim-hero-orbit {
  fill: none;
  stroke: color-mix(in srgb, currentColor 30%, transparent);
  stroke-width: 1.2;
  stroke-dasharray: 2.5 5;
}
.hytim-hero-orbit-inner {
  stroke: color-mix(in srgb, currentColor 18%, transparent);
  stroke-dasharray: 1.5 6;
}
.hytim-hero-glow { fill: color-mix(in srgb, currentColor 16%, transparent); }
.hytim-hero-sat { fill: currentColor; animation: hytim-hero-breathe 4.5s ease-in-out infinite; }
.hytim-hero-core rect {
  fill: var(--v2-background-bg-layer-01);
  stroke: currentColor;
  stroke-width: 1.5;
}
.hytim-hero-core path { fill: none; stroke: currentColor; stroke-width: 1.5; }
.hytim-hero-dot { fill: currentColor; }
@keyframes hytim-hero-spin { to { transform: rotate(360deg); } }
@keyframes hytim-hero-breathe {
  0%, 100% { opacity: 0.55; }
  50% { opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .hytim-onboarding,
  .hytim-onboarding-panel,
  .hytim-hero-spin,
  .hytim-hero-sat { animation: none; }
}

/* 首屏的登录块：只问账号密码，连接方式等细节不出现在引导里。 */
.hytim-login-block {
  display: flex;
  flex-direction: column;
  gap: calc(var(--spacing) * 0.5);
  padding: calc(var(--spacing) * 4);
  border: 1px solid var(--v2-border-border-muted);
  border-radius: var(--radius-lg);
  background: var(--v2-background-bg-layer-02);
}
.hytim-login-heading {
  color: var(--v2-text-text-base);
  font-size: var(--font-size-small);
  font-weight: 500;
}
.hytim-login-help {
  color: var(--v2-text-text-faint);
  font-size: var(--font-size-x-small);
  line-height: var(--line-height-compact);
}
.hytim-login {
  display: flex;
  flex-direction: column;
  gap: calc(var(--spacing) * 2.5);
  margin-top: calc(var(--spacing) * 2);
}
.hytim-login-field {
  display: flex;
  flex-direction: column;
  gap: calc(var(--spacing) * 1);
}
.hytim-login-label {
  color: var(--v2-text-text-muted);
  font-size: var(--font-size-x-small);
}
.hytim-login-input {
  height: calc(var(--spacing) * 8);
  padding: 0 calc(var(--spacing) * 2.5);
  border: 1px solid var(--v2-border-border-base);
  border-radius: var(--radius-md);
  background: var(--v2-background-bg-layer-01);
  color: var(--v2-text-text-base);
  font-family: var(--font-family-sans);
  font-size: var(--font-size-small);
}
.hytim-login-input::placeholder { color: var(--v2-text-text-faint); }
.hytim-login-input:focus-visible {
  outline: none;
  border-color: var(--v2-border-border-focus);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--v2-border-border-focus) 24%, transparent);
}
.hytim-login-input:disabled { opacity: 0.6; }
.hytim-login-error {
  margin: 0;
  color: var(--v2-state-fg-danger);
  font-size: var(--font-size-x-small);
  line-height: var(--line-height-base);
}
.hytim-onb-cta {
  height: calc(var(--spacing) * 8);
  border: 0;
  border-radius: var(--radius-md);
  background: var(--v2-system-accent);
  color: var(--v2-text-text-inverse);
  font-family: var(--font-family-sans);
  font-size: var(--font-size-small);
  font-weight: 500;
  cursor: pointer;
}
.hytim-onb-cta:hover:not(:disabled) { filter: brightness(1.08); }
.hytim-onb-cta:focus-visible {
  outline: 2px solid var(--v2-border-border-focus);
  outline-offset: 2px;
}
.hytim-onb-cta:disabled { opacity: 0.5; cursor: default; }
.hytim-field {
  display: flex;
  flex-direction: column;
  gap: calc(var(--spacing) * 1.5);
}
.hytim-field-label {
  color: var(--v2-text-text-base);
  font-size: var(--font-size-small);
  line-height: var(--line-height-compact);
}
.hytim-field-help {
  color: var(--v2-text-text-faint);
  font-size: var(--font-size-x-small);
  line-height: var(--line-height-compact);
}
.hytim-identity {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: calc(var(--spacing) * 3);
  padding: calc(var(--spacing) * 4);
  border: 1px solid var(--v2-border-border-muted);
  border-radius: var(--radius-lg);
  background: var(--v2-background-bg-layer-02);
}
.hytim-identity-value {
  color: var(--v2-text-text-base);
  font-size: var(--font-size-base);
  line-height: var(--line-height-compact);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hytim-identity-label {
  color: var(--v2-text-text-faint);
  font-size: var(--font-size-xx-small);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.hytim-list {
  display: flex;
  flex-direction: column;
  gap: calc(var(--spacing) * 2);
}
.hytim-list-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: calc(var(--spacing) * 3);
  padding: calc(var(--spacing) * 2.5) calc(var(--spacing) * 3);
  border: 1px solid var(--v2-border-border-muted);
  border-radius: var(--radius-md);
  background: var(--v2-background-bg-layer-02);
}
.hytim-list-text {
  display: flex;
  flex-direction: column;
  gap: calc(var(--spacing) * 0.5);
  min-width: 0;
}
.hytim-list-title {
  color: var(--v2-text-text-base);
  font-size: var(--font-size-small);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hytim-list-detail {
  color: var(--v2-text-text-muted);
  font-size: var(--font-size-x-small);
}
.hytim-trial {
  display: flex;
  flex-direction: column;
  gap: calc(var(--spacing) * 2);
  padding: calc(var(--spacing) * 3);
  border: 1px solid var(--v2-border-border-muted);
  border-radius: var(--radius-md);
  background: var(--v2-background-bg-layer-02);
}
.hytim-trial-line {
  display: grid;
  grid-template-columns: 6rem minmax(0, 1fr);
  gap: calc(var(--spacing) * 2);
  color: var(--v2-text-text-muted);
  font-size: var(--font-size-x-small);
  line-height: var(--line-height-compact);
}
.hytim-trial-sender {
  color: var(--v2-text-text-base);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hytim-preview {
  display: grid;
  grid-template-columns: 7rem minmax(0, 1fr);
  gap: calc(var(--spacing) * 2);
  font-size: var(--font-size-small);
  line-height: var(--line-height-base);
}
.hytim-preview-key { color: var(--v2-text-text-muted); }
.hytim-preview-value { color: var(--v2-text-text-base); }
`
