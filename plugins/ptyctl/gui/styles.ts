/** 设置页里的状态文字与按钮排布；颜色全部走产品语义变量，深浅色跟随客户端。 */
export const css = `
.ptyctl-status {
  margin: 0;
  font-size: 12px;
  line-height: var(--line-height-compact);
}

.ptyctl-status[data-tone="ok"] {
  color: var(--v2-state-fg-success);
}

.ptyctl-status[data-tone="error"] {
  color: var(--v2-state-fg-danger);
}

.ptyctl-status[data-tone="muted"] {
  color: var(--v2-text-text-muted);
}

.ptyctl-actions {
  display: flex;
  align-items: center;
  gap: calc(var(--spacing) * 2);
}
`
