/** 设置页里的状态文字、数据源行与弹窗表单；颜色全部走产品语义变量，深浅色跟随客户端。 */
export const css = `
.dbro-status,
.dbro-notice {
  margin: 0;
  font-size: 12px;
  line-height: var(--line-height-compact);
}

.dbro-status[data-tone="ok"],
.dbro-notice[data-tone="ok"] {
  color: var(--v2-state-fg-success);
}

.dbro-status[data-tone="error"],
.dbro-notice[data-tone="error"] {
  color: var(--v2-state-fg-danger);
}

.dbro-status[data-tone="muted"],
.dbro-notice[data-tone="muted"] {
  color: var(--v2-text-text-muted);
}

.dbro-footer {
  display: flex;
  flex-direction: column;
  gap: calc(var(--spacing) * 1.5);
}

.dbro-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: calc(var(--spacing) * 1.5);
}

.dbro-source-title {
  display: inline-flex;
  align-items: center;
  gap: calc(var(--spacing) * 1.5);
}

.dbro-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border: 1px solid var(--v2-border-border-base);
  border-radius: 999px;
  background: var(--v2-background-bg-layer-02);
  color: var(--v2-text-text-base);
  font-size: var(--font-size-x-small);
  line-height: var(--line-height-compact);
}

.dbro-number {
  width: 96px;
}

.dbro-editor {
  display: flex;
  flex-direction: column;
  gap: calc(var(--spacing) * 4);
}

.dbro-tabs {
  display: flex;
  align-items: center;
  gap: calc(var(--spacing) * 5);
  border-bottom: 1px solid var(--v2-border-border-base);
}

.dbro-tab {
  position: relative;
  padding: 0 0 8px;
  border: 0;
  background: transparent;
  color: var(--v2-text-text-muted);
  font-family: inherit;
  font-size: 13px;
  font-weight: var(--font-weight-medium);
  line-height: var(--line-height-compact);
  cursor: pointer;
  transition: color 85ms ease-out;
}

.dbro-tab:hover,
.dbro-tab[aria-selected="true"] {
  color: var(--v2-text-text-base);
}

.dbro-tab[aria-selected="true"]::after {
  content: "";
  position: absolute;
  inset-inline: 0;
  bottom: -1px;
  height: 2px;
  border-radius: var(--radius-pill);
  background: var(--v2-text-text-base);
}

.dbro-tab:focus-visible {
  outline: 1px solid var(--v2-border-border-focus);
  outline-offset: 2px;
}

.dbro-form {
  display: flex;
  flex-direction: column;
  gap: calc(var(--spacing) * 4);
}

.dbro-section {
  display: flex;
  flex-direction: column;
  gap: calc(var(--spacing) * 3);
}

.dbro-section-title {
  display: flex;
  align-items: center;
  gap: calc(var(--spacing) * 1.5);
  color: var(--v2-text-text-base);
  font-size: 13px;
  font-weight: var(--font-weight-medium);
  line-height: var(--line-height-compact);
}

.dbro-section-icon {
  color: var(--v2-icon-icon-muted);
}

.dbro-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: calc(var(--spacing) * 3);
}

.dbro-grid--host {
  grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
}

.dbro-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.dbro-label {
  display: inline-flex;
  align-items: baseline;
  gap: 2px;
  color: var(--v2-text-text-base);
  font-size: 13px;
  font-weight: var(--font-weight-medium);
  line-height: var(--line-height-compact);
}

.dbro-required {
  color: var(--v2-state-fg-danger);
}

.dbro-hint {
  margin: 0;
  color: var(--v2-text-text-muted);
  font-size: 12px;
  line-height: 18px;
}

.dbro-input {
  width: 100%;
  min-width: 0;
}

.dbro-lead {
  position: relative;
  display: flex;
  align-items: center;
  width: 100%;
  min-width: 0;
}

.dbro-lead-icon {
  position: absolute;
  inset-inline-start: 8px;
  top: 50%;
  transform: translateY(-50%);
  z-index: 1;
  pointer-events: none;
  color: var(--v2-icon-icon-muted);
}

.dbro-lead > [data-component="text-input-v2"] {
  padding-inline-start: 28px;
}

.dbro-field [data-component="select-v2-root"],
[data-component="dialog-v2"][data-variant="settings"] .dbro-field [data-component="select-v2-root"] {
  width: 100%;
}

.dbro-field [data-component="select-v2"],
[data-component="dialog-v2"][data-variant="settings"] .dbro-field [data-component="select-v2"] {
  width: 100%;
}

.dbro-field [data-component="select-v2"].dbro-select {
  height: 28px;
  padding-inline: 28px 4px;
  gap: 4px;
  border-radius: var(--radius-lg);
  background: var(--v2-background-bg-base);
  box-shadow: var(--v2-elevation-input);
  outline: 1px solid transparent;
  outline-offset: -1px;
}

@media (hover: hover) {
  .dbro-field [data-component="select-v2"].dbro-select:hover:not([data-expanded], :focus-within) {
    box-shadow:
      inset 0 0 0 100vmax var(--v2-overlay-simple-overlay-hover),
      var(--v2-elevation-input);
  }
}

.dbro-field [data-component="select-v2"].dbro-select[data-expanded] {
  outline-color: transparent;
  box-shadow:
    inset 0 0 0 100vmax var(--v2-overlay-simple-overlay-hover),
    var(--v2-elevation-input);
}

.dbro-field [data-component="select-v2"].dbro-select:focus-within:not([data-expanded]) {
  outline-color: var(--v2-border-border-focus);
  box-shadow: none;
}

.dbro-field [data-component="select-v2"].dbro-select [data-slot="select-v2-chevron"] {
  width: 24px;
  height: 24px;
  color: var(--v2-icon-icon-base);
}

.dbro-field [data-component="select-v2"].dbro-select [data-slot="select-v2-chevron"] svg {
  width: 16px;
  height: 16px;
}

.dbro-password {
  position: relative;
  display: flex;
  align-items: center;
}

.dbro-password-field {
  padding-inline-end: 32px;
}

.dbro-password-toggle {
  position: absolute;
  inset-inline-end: 2px;
  top: 50%;
  transform: translateY(-50%);
}

.dbro-dialog-footer {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: calc(var(--spacing) * 2);
  width: 100%;
  min-width: 0;
}

.dbro-dialog-footer-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: calc(var(--spacing) * 2);
}

.dbro-dialog-footer-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: calc(var(--spacing) * 2);
}

`
