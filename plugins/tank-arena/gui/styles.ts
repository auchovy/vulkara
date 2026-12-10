/**
 * 页面样式：转播看板皮肤。纸面底 + 墨线 + 等宽字，和场地里的游戏同一套语言。
 *
 * 这套配色是本页的局部变量（`.arena-page` 作用域内），不参与产品主题：
 * 场地是 toku 式看板，浅色/深色主题下都保持纸面，免得一块深色画布和产品界面割裂。
 */
export const css = `
.arena-page {
  --ta-paper: #f7f5ee;
  --ta-paper-2: #fbfaf4;
  --ta-ink: #1e1d19;
  --ta-ink-2: #4a4842;
  --ta-muted: #8b887e;
  --ta-dim: #b6b2a6;
  --ta-danger: #a63a2c;
  --ta-mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, "PingFang SC", monospace;

  display: flex;
  height: 100%;
  min-height: 0;
  flex-direction: column;
  overflow: hidden;
  color: var(--ta-ink);
  background: var(--ta-paper);
  font-family: var(--ta-mono);
  font-size: 12px;
  -webkit-font-smoothing: antialiased;
}

.arena-page *,
.arena-page *::before,
.arena-page *::after {
  box-sizing: border-box;
}

/* ── 顶栏 ── */

.arena-bar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 10px 16px 10px;
  min-width: 0;
}

.arena-brand {
  flex: none;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: .16em;
  white-space: nowrap;
}

.arena-count {
  flex: none;
  margin-left: auto;
  color: var(--ta-muted);
  font-size: 10px;
  letter-spacing: .08em;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.arena-problems {
  flex: none;
  color: var(--ta-danger);
  font-size: 10px;
  letter-spacing: .02em;
}

.arena-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
}

.arena-action {
  appearance: none;
  height: 26px;
  padding: 0 12px;
  border: 1px solid var(--ta-ink);
  background: transparent;
  color: var(--ta-ink);
  font: 600 10.5px/1 var(--ta-mono);
  letter-spacing: .1em;
  white-space: nowrap;
  cursor: pointer;
  transition: background .12s, color .12s;
}

.arena-action:hover:not(:disabled) {
  background: var(--ta-ink);
  color: var(--ta-paper);
}

.arena-action[data-variant="primary"] {
  background: var(--ta-ink);
  color: var(--ta-paper);
}

.arena-action[data-variant="primary"]:hover:not(:disabled) {
  background: transparent;
  color: var(--ta-ink);
}

.arena-action:disabled {
  border-color: var(--ta-dim);
  color: var(--ta-dim);
  cursor: default;
}

/* ── 角色条：一张票一个角色 ── */

.arena-roster {
  flex: none;
  display: flex;
  align-items: stretch;
  padding: 0 16px 10px;
  overflow-x: auto;
  overflow-y: hidden;
}

.arena-roster-empty {
  flex: none;
  margin: 0;
  padding: 6px 0;
  color: var(--ta-muted);
  font-size: 10.5px;
  line-height: 1.6;
}

.arena-hint {
  flex: none;
  display: flex;
  align-items: center;
  padding: 0 0 0 12px;
  color: var(--ta-muted);
  font-size: 10px;
  white-space: nowrap;
}

.arena-card {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 208px;
  padding: 6px 6px 6px 9px;
  border: 1px solid var(--ta-ink);
  background: var(--ta-paper-2);
}

.arena-card + .arena-card {
  margin-left: -1px;
}

.arena-card[data-state="failed"] {
  border-color: var(--ta-danger);
}

.arena-card[data-state="job"] {
  border-style: dashed;
}

.arena-card-dot {
  flex: none;
  width: 9px;
  height: 9px;
  border: 1px solid var(--ta-ink);
}

.arena-card-spinner {
  flex: none;
  display: flex;
  width: 9px;
  height: 9px;
  align-items: center;
  justify-content: center;
  color: var(--ta-muted);
}

.arena-card-text {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 2px;
}

.arena-card-name,
.arena-card-meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.arena-card-name {
  color: var(--ta-ink);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.3;
}

.arena-card-meta {
  color: var(--ta-muted);
  font-size: 9px;
  line-height: 1.35;
}

.arena-card[data-state="failed"] .arena-card-meta {
  color: var(--ta-danger);
}

.arena-card-x {
  appearance: none;
  flex: none;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--ta-muted);
  font: 400 13px/1 var(--ta-mono);
  cursor: pointer;
}

.arena-card-x:hover {
  color: var(--ta-ink);
}

.arena-card[data-state="failed"] .arena-card-x:hover {
  color: var(--ta-danger);
}

/* ── 场地 ── */

.arena-stage {
  flex: 1;
  min-height: 0;
  padding: 0;
}

.arena-frame {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
  background: var(--ta-paper);
}

/* ── 创建对话框（产品组件，保持原生外观） ── */

.arena-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.arena-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.arena-label {
  color: var(--v2-text-text-muted);
  font-size: var(--font-size-x-small);
  line-height: var(--line-height-normal);
}

.arena-field-hint {
  color: var(--v2-text-text-faint);
  font-size: var(--font-size-xx-small);
  line-height: var(--line-height-normal);
}

.arena-models {
  display: flex;
  max-height: 208px;
  flex-direction: column;
  overflow-y: auto;
  border: 1px solid var(--v2-border-border-muted);
  border-radius: var(--radius-md);
}

.arena-model {
  display: flex;
  flex: none;
  align-items: baseline;
  gap: 8px;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  background: transparent;
  color: var(--v2-text-text-muted);
  font-family: inherit;
  font-size: var(--font-size-x-small);
  line-height: var(--line-height-normal);
  text-align: left;
  cursor: pointer;
}

.arena-model + .arena-model {
  border-top: 1px solid var(--v2-border-border-muted);
}

.arena-model:hover {
  background: var(--v2-overlay-simple-overlay-hover);
}

.arena-model[aria-selected="true"] {
  background: var(--v2-overlay-simple-overlay-pressed);
  color: var(--v2-text-text-base);
}

.arena-model:focus-visible {
  outline: 1px solid var(--v2-border-border-focus);
  outline-offset: -1px;
}

.arena-model-provider {
  flex: none;
  color: var(--v2-text-text-faint);
  font-size: var(--font-size-xx-small);
}

.arena-model[aria-selected="true"] .arena-model-provider {
  color: var(--v2-text-text-muted);
}

.arena-model-name {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.arena-model-check {
  flex: none;
  display: flex;
  align-items: center;
  color: var(--v2-text-text-base);
}

.arena-note {
  padding: 16px;
  color: var(--v2-text-text-muted);
  font-size: var(--font-size-x-small);
  line-height: var(--line-height-large);
  text-align: center;
}

.arena-error {
  color: var(--v2-state-fg-danger);
  font-size: var(--font-size-x-small);
  line-height: var(--line-height-large);
}
`
