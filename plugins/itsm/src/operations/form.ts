import { platform } from "node:os"

import { page, unwrap } from "../browser.js"
import { NeedsHuman, type Drive } from "../model.js"

type Filled = { value: string }

export async function fill(drive: Drive, tabID: number, step: string, label: string, value: string) {
  const result = await page<Filled | { err: string; detail?: unknown }>(
    drive,
    tabID,
    `
    const it = await waitFor(() => byLabel(${JSON.stringify(label)}), 15000);
    if (!it) return no('locator', { label: ${JSON.stringify(label)} });
    const input = it.querySelector('input');
    if (!input) return no('locator', { label: ${JSON.stringify(label)}, control: 'input' });
    setValue(input, ${JSON.stringify(value)});
    return { value: input.value };
  `,
  )
  const filled = unwrap(step, result)
  if (filled.value !== value) throw new NeedsHuman("FIELD_AMBIGUOUS", step, { label, wanted: value, got: filled.value })
}
export async function choose(
  drive: Drive,
  tabID: number,
  step: string,
  label: string,
  value: string,
  kind: "radio" | "checkbox",
) {
  const result = await page<{ checked: string[] } | { err: string; detail?: unknown }>(
    drive,
    tabID,
    `
    const it = await waitFor(() => byLabel(${JSON.stringify(label)}), 15000);
    if (!it) return no('locator', { label: ${JSON.stringify(label)} });
    const cls = ${JSON.stringify(kind === "radio" ? "label.dosm-radio-wrapper" : "label.dosm-checkbox-wrapper")};
    const all = Array.from(it.querySelectorAll(cls));
    const want = ${JSON.stringify(value)};
    const target = all.find((x) => x.innerText.trim() === want);
    if (!target) return no('option', { label: ${JSON.stringify(label)}, wanted: want, options: all.map((x) => x.innerText.trim()) });
    if (!target.querySelector('input').checked) target.click();
    await waitFor(() => target.querySelector('input').checked, 2000);
    const checked = all.filter((x) => x.querySelector('input').checked).map((x) => x.innerText.trim());
    return { checked };
  `,
  )
  const picked = unwrap(step, result)
  if (!picked.checked.includes(value))
    throw new NeedsHuman("FIELD_AMBIGUOUS", step, { label, wanted: value, got: picked.checked })
}

export async function checkAll(drive: Drive, tabID: number, step: string, label: string, values: string[]) {
  for (const value of values) await choose(drive, tabID, step, label, value, "checkbox")
}
/**
 * wangEditor（Slate 内核）不认合成事件：execCommand 能改 DOM，但它的模型还是空的，
 * placeholder 会一直压在文字上，提交时这一项算没填。只能真实点进去、真实按键。
 */
export async function richText(drive: Drive, tabID: number, step: string, label: string, value: string) {
  const spot = unwrap(
    step,
    await page<{ x: number; y: number } | { err: string; detail?: unknown }>(
      drive,
      tabID,
      `
    const it = await waitFor(() => byLabel(${JSON.stringify(label)}), 15000);
    if (!it) return no('locator', { label: ${JSON.stringify(label)} });
    const editor = it.querySelector('[contenteditable="true"]');
    if (!editor) return no('locator', { label: ${JSON.stringify(label)}, control: 'richText' });
    if (editor.innerText.trim() === ${JSON.stringify(value)}) return { x: 0, y: 0 };
    editor.scrollIntoView({ block: 'center' });
    const rect = editor.getBoundingClientRect();
    return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + Math.min(24, rect.height / 2)) };
  `,
    ),
  )
  if (spot.x !== 0) {
    await drive.clickAt(tabID, spot.x, spot.y, {})
    // 先清空旧内容：Slate 里这也只能用按键做。
    await drive.press(tabID, platform() === "darwin" ? "Meta+A" : "Control+A")
    await drive.press(tabID, "Backspace")
    // 一次性插入整段文本。逐字 press 只有 ASCII 键名，中文直接报 Unknown key。
    await drive.insertText(tabID, value)
  }

  const typed = await page<{ text: string; empty: boolean }>(
    drive,
    tabID,
    `
    const it = byLabel(${JSON.stringify(label)});
    const editor = it.querySelector('[contenteditable="true"]');
    const placeholder = it.querySelector('.w-e-text-placeholder');
    return {
      text: editor.innerText.trim(),
      empty: placeholder ? getComputedStyle(placeholder).display !== 'none' : false,
    };
  `,
  )
  // placeholder 还在就说明模型没吃到值，哪怕 DOM 里看着有字。
  if (!typed.text.includes(value) || typed.empty)
    throw new NeedsHuman("FIELD_AMBIGUOUS", step, {
      label,
      wanted: value,
      got: typed.text,
      placeholder: typed.empty,
    })
}
/** 树形下拉：点触发框 → 展开节点 → 点人名 → 收起。 */
export async function treeSelect(
  drive: Drive,
  tabID: number,
  step: string,
  spec: { label: string; expand: string; pick: string },
) {
  const opened = await page<{ ok: true } | { err: string; detail?: unknown }>(
    drive,
    tabID,
    `
    const it = await waitFor(() => byLabel(${JSON.stringify(spec.label)}), 15000);
    if (!it) return no('locator', { label: ${JSON.stringify(spec.label)} });
    const trigger = it.querySelector('.dosm-dropdown-trigger');
    if (!trigger) return no('locator', { label: ${JSON.stringify(spec.label)}, control: 'treeSelect' });
    trigger.scrollIntoView({ block: 'center' });
    trigger.click();
    return { ok: true };
  `,
  )
  unwrap(step, opened)

  const root = await page<{ nodes: string[] } | { err: string; detail?: unknown }>(
    drive,
    tabID,
    `
    const dropdown = await waitFor(() =>
      Array.from(document.querySelectorAll('.dosm-dropdown')).find((d) => d.offsetParent !== null && d.querySelector('.dosm-tree')),
    );
    if (!dropdown) return no('locator', { dropdown: 'dosm-dropdown' });
    const nodes = Array.from(dropdown.querySelectorAll('.dosm-tree-treenode')).map((n) => n.innerText.replace(/\\s+/g, ' ').trim());
    return { nodes };
  `,
  )
  const tree = unwrap(step, root)

  unwrap(
    step,
    await page<{ ok: true } | { err: string; detail?: unknown }>(
      drive,
      tabID,
      `
    const dropdown = Array.from(document.querySelectorAll('.dosm-dropdown')).find((d) => d.offsetParent !== null && d.querySelector('.dosm-tree'));
    if (!dropdown) return no('locator', { dropdown: 'dosm-dropdown' });
    const root = Array.from(dropdown.querySelectorAll('.dosm-tree-treenode')).find((n) => n.innerText.includes(${JSON.stringify(spec.expand)}));
    if (root) tapEvent(root.querySelector('.dosm-tree-switcher'));
    const target = await waitFor(() =>
      Array.from(dropdown.querySelectorAll('.dosm-tree-treenode'))
        .find((n) => n.innerText.trim() === ${JSON.stringify(spec.pick)}),
    );
    if (!target) return no('option', { wanted: ${JSON.stringify(spec.pick)}, nodes: ${JSON.stringify(tree.nodes)} });
    tapEvent(target.querySelector('.dosm-tree-node-content-wrapper') ?? target);
    const applied = await waitFor(() => {
      const item = byLabel(${JSON.stringify(spec.label)});
      const text = item.querySelector('.dosm-form-item-control-input-content').innerText.replace(/\\s+/g, ' ').trim();
      return text.includes(${JSON.stringify(spec.pick)}) ? text : undefined;
    }, 3000);
    if (!applied) return no('option', { wanted: ${JSON.stringify(spec.pick)}, nodes: ${JSON.stringify(tree.nodes)} });
    return { ok: true };
  `,
    ),
  )

  const closed = await page<{ value: string } | { err: string; detail?: unknown }>(
    drive,
    tabID,
    `
    const it = byLabel(${JSON.stringify(spec.label)});
    const field = it.querySelector('.dosm-form-item-control-input-content').innerText.replace(/\\s+/g, ' ').trim();
    tapEvent(it.querySelector('.dosm-dropdown-trigger'));
    return { value: field };
  `,
  )
  const settled = unwrap(step, closed)
  if (!settled.value.includes(spec.pick))
    throw new NeedsHuman("FIELD_AMBIGUOUS", step, { label: spec.label, wanted: spec.pick, got: settled.value })
}
export async function pressButton(drive: Drive, tabID: number, step: string, label: string) {
  const spot = unwrap(
    step,
    await page<{ x: number; y: number; url: string } | { err: string; detail?: unknown }>(
      drive,
      tabID,
      `
    const all = await waitFor(() => {
      const found = Array.from(document.querySelectorAll('button')).filter(
        (b) => b.offsetParent !== null && b.innerText.trim() === ${JSON.stringify(label)},
      );
      return found.length ? found : undefined;
    }, 15000);
    if (!all)
      return no('locator', {
        button: ${JSON.stringify(label)},
        buttons: Array.from(document.querySelectorAll('button')).filter((b) => b.offsetParent !== null).map((b) => b.innerText.trim()).filter(Boolean),
      });
    if (all.length > 1) return no('locator', { button: ${JSON.stringify(label)}, count: all.length });
    const button = all[0];
    button.scrollIntoView({ block: 'center' });
    const rect = button.getBoundingClientRect();
    return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2), url: location.href };
  `,
    ),
  )
  await drive.clickAt(tabID, spot.x, spot.y, {})

  const outcome = await page<{ url: string; modal: string[]; message: string[]; success: boolean } | undefined>(
    drive,
    tabID,
    `
    const shown = (sel) => Array.from(document.querySelectorAll(sel)).filter((x) => x.offsetParent !== null);
    const read = () => ({
      url: location.href,
      modal: shown('.ant-modal-wrap, .dosm-modal-wrap').map((x) => (x.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 240)).filter(Boolean),
      message: shown('.ant-message-notice, .dosm-message-notice, .ant-notification-notice').map((x) => (x.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 160)).filter(Boolean),
      success: /提交成功|创建成功/.test(document.body.innerText),
    });
    const hit = await waitFor(() => {
      const now = read();
      if (now.url !== ${JSON.stringify(spot.url)} || now.success || now.modal.length || now.message.length) return now;
      return undefined;
    }, 15000);
    return hit ?? { ...read(), url: location.href, success: false, timedOut: true };
  `,
  ).catch(() => undefined)

  // 导航把执行上下文销毁了，evaluate 会直接失败；这本身就是「页面换了」。
  const url = outcome?.url ?? (await drive.tabs()).tabs.find((tab) => tab.id === tabID)?.url ?? ""
  if (outcome === undefined || url !== spot.url || outcome.success) return { url, button: label }

  const detail = { ...outcome, url }
  // 「提交成功」本身是 toast，不是错误；真正失败的是别的提示。
  if (outcome.message.some((text) => /提交成功|创建成功|操作成功/.test(text)))
    return { url, button: label, message: outcome.message }
  if (outcome.modal.length) throw new NeedsHuman("UNKNOWN_DIALOG", step, detail)
  if (outcome.message.length) throw new NeedsHuman("SUBMIT_REJECTED", step, detail)
  throw new NeedsHuman("SUBMIT_REJECTED", step, { ...detail, timedOut: true })
}
