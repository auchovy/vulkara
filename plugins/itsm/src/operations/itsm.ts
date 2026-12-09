import { page, unwrap } from "../browser.js"
import type { Drive } from "../model.js"

type Condition = { column: string; op: string; keyword: string }

/** 关联数据：开弹窗 → 开筛选 → 逐条件填 → 全选 → 关弹窗 → 校验回填。 */
export async function relate(
  drive: Drive,
  tabID: number,
  step: string,
  spec: {
    label: string
    open: string
    conditions: Condition[]
    matchLogic: string
    confirmText: string
    modalTitle: string
  },
) {
  const opened = await page<{ total?: string } | { err: string; detail?: unknown }>(
    drive,
    tabID,
    `
    const area = await waitFor(() => document.querySelector('.com-TABLE_FORM'), 15000);
    if (!area) return no('locator', { tableForm: true });
    // 表格里已有资源说明这是上一次运行留下的，累加会算错，先停下来。
    const existing = Number((area.innerText.match(/共\\s*(\\d+)\\s*条/) || [])[1] ?? 0);
    if (existing > 0) return no('conflict', { existing });
    // 工具栏按钮要等表格挂载完才在；刚导航过来时点空是定位失败，不是页面结构变了。
    const button = await waitFor(() => {
      const buttons = Array.from(area.querySelectorAll('button')).filter((b) => b.innerText.trim() === ${JSON.stringify(spec.open)});
      // 表格工具栏上的按钮和某个表单项里的同名按钮长得不一样，只有工具栏那个能开弹窗。
      return buttons.find((b) => b.className.includes('dosm-btn')) ?? buttons[0];
    }, 15000);
    if (!button) return no('locator', { button: ${JSON.stringify(spec.open)} });
    const modal = () =>
      Array.from(document.querySelectorAll('.ant-modal-wrap')).find(
        (x) => getComputedStyle(x).display !== 'none' && x.innerText.includes(${JSON.stringify(spec.modalTitle)}),
      );
    // 页面刚导航完，工具栏按钮的 React 事件可能还没绑上，点了没反应；换着方式再点。
    // 已经开了就别再点，第二下会把弹窗关掉。
    const seen = [];
    for (let attempt = 1; attempt <= 5 && !modal(); attempt++) {
      if (attempt === 2) button.click();
      else tapEvent(button);
      await waitFor(() => (modal() ? true : undefined), 2000);
      seen.push({
        attempt,
        wraps: Array.from(document.querySelectorAll('.ant-modal-wrap'))
          .filter((x) => getComputedStyle(x).display !== 'none')
          .map((x) => (x.querySelector('.ant-modal-title')?.innerText ?? '').slice(0, 24)),
      });
    }
    // 弹窗出来了还要等表格把条数算出来，不然筛选前拿不到基线。
    const hit = await waitFor(
      () => {
        const found = modal();
        return found && /共\\s*\\d+\\s*条/.test(found.innerText) ? found : undefined;
      },
      10000,
    );
    if (!hit) return no('locator', { modal: ${JSON.stringify(spec.modalTitle)}, opened: modal() !== undefined, seen });
    return { total: (hit.innerText.match(/共\\s*(\\d+)\\s*条/) || [])[1] };
  `,
  )
  const before = unwrap(step, opened) as unknown as { total?: string }

  const filterButton = unwrap(
    step,
    await page<{ ok: true; attempt: number } | { err: string; detail?: unknown }>(
      drive,
      tabID,
      `
    const modal = await waitFor(() => Array.from(document.querySelectorAll('.ant-modal-wrap')).find((x) => getComputedStyle(x).display !== 'none' && x.innerText.includes(${JSON.stringify(spec.modalTitle)})));
    if (!modal) return no('locator', { modal: ${JSON.stringify(spec.modalTitle)} });
    const button = Array.from(document.querySelectorAll('button')).find((b) => b.offsetParent !== null && b.innerText.trim() === '筛选');
    if (!button) return no('locator', { button: '筛选' });
    const opened = () => Array.from(document.querySelectorAll('.ant-modal-title')).some((x) => x.innerText.trim() === '筛选条件');
    // 弹窗刚出现时按钮的事件偶发未绑定，第一次没开就再点一次。
    for (let attempt = 1; attempt <= 3; attempt++) {
      tapEvent(button);
      const hit = await waitFor(opened, 1500);
      if (hit) return { ok: true, attempt };
    }
    return no('locator', { panel: '筛选条件' });
  `,
    ),
  )
  unwrap(step, filterButton)

  unwrap(
    step,
    await page<{ ok: true } | { err: string; detail?: unknown }>(
      drive,
      tabID,
      `
    const panel = await waitFor(() => Array.from(document.querySelectorAll('.ant-modal')).find((x) => x.querySelector('.ant-modal-title')?.innerText.trim() === '筛选条件'));
    if (!panel) return no('locator', { panel: '条件组1' });
    return { ok: true };
  `,
    ),
  )

  for (const [index, condition] of spec.conditions.entries()) {
    if (index > 0) {
      // 新增条件是点上一行的「或」，不是点「+」。
      const point = await page<{ x: number; y: number } | { err: string; detail?: unknown }>(
        drive,
        tabID,
        `
        const panel = Array.from(document.querySelectorAll('.ant-modal')).find((x) => x.querySelector('.ant-modal-title')?.innerText.trim() === '筛选条件');
    if (!panel) return no('locator', { panel: true });
        const rows = Array.from(panel.querySelectorAll('.circle-btn')).filter((e) => e.offsetParent !== null);
        const or = rows.find((b) => b.innerText.trim() === '或');
        if (!or) return no('locator', { or: true });
        const rect = or.getBoundingClientRect();
        return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
      `,
      )
      const spot = unwrap(step, point)
      await drive.clickAt(tabID, spot.x, spot.y, {})
    }

    const cascader = await page<{ x: number; y: number } | { err: string; detail?: unknown }>(
      drive,
      tabID,
      `
      const panel = Array.from(document.querySelectorAll('.ant-modal')).find((x) => x.querySelector('.ant-modal-title')?.innerText.trim() === '筛选条件');
    if (!panel) return no('locator', { panel: true });
      const fields = Array.from(panel.querySelectorAll('.ant-cascader')).filter((e) => e.offsetParent);
      const target = fields[${index}];
      if (!target) return no('locator', { condition: ${index} });
      // 条件一多面板会滚，量之前先把它滚进视口，否则点到的坐标是空的。
      target.scrollIntoView({ block: 'center' });
      const rect = target.getBoundingClientRect();
      return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
    `,
    )
    const rect = unwrap(step, cascader)
    // 级联菜单只认真实指针事件。
    await drive.clickAt(tabID, rect.x, rect.y, {})

    const picked = await page<{ ok: true } | { err: string; detail?: unknown }>(
      drive,
      tabID,
      `
      const dropdown = await waitFor(() => {
        const all = Array.from(document.querySelectorAll('.ant-select-dropdown, .ant-cascader-menus')).filter((e) => e.offsetParent !== null);
        return all[all.length - 1];
      });
      if (!dropdown) return no('locator', { dropdown: 'cascader' });
      const option = Array.from(dropdown.querySelectorAll('li')).find((l) => l.innerText.trim() === ${JSON.stringify(condition.column)});
      if (!option) return no('option', { wanted: ${JSON.stringify(condition.column)} });
      option.click();
      await waitFor(() => !Array.from(document.querySelectorAll('.ant-cascader-menus')).some((e) => e.offsetParent !== null), 2000);
      return { ok: true };
    `,
    )
    unwrap(step, picked)

    const judge = await page<{ ok: true } | { err: string; detail?: unknown }>(
      drive,
      tabID,
      `
      const panel = Array.from(document.querySelectorAll('.ant-modal')).find((x) => x.querySelector('.ant-modal-title')?.innerText.trim() === '筛选条件');
    if (!panel) return no('locator', { panel: true });
      const selects = Array.from(panel.querySelectorAll('.ant-select')).filter((e) => e.offsetParent);
      const current = selects[selects.length - 1];
      (current.querySelector('.ant-select-selection') ?? current.querySelector('.ant-select-selector')).click();
      const dropdown = await waitFor(() => {
        const all = Array.from(document.querySelectorAll('.ant-select-dropdown')).filter((e) => e.offsetParent !== null);
        return all[all.length - 1];
      });
      if (!dropdown) return no('locator', { dropdown: 'judge' });
      const option = Array.from(dropdown.querySelectorAll('.ant-select-dropdown-menu-item')).find((l) => l.innerText.split('\\n')[0].trim() === ${JSON.stringify(condition.op)});
      if (!option) return no('option', { wanted: ${JSON.stringify(condition.op)} });
      option.click();
      await waitFor(() => !Array.from(document.querySelectorAll('.ant-select-dropdown')).some((e) => e.offsetParent !== null), 2000);
      return { ok: true };
    `,
    )
    unwrap(step, judge)

    const typed = await page<{ ok: true } | { err: string; detail?: unknown }>(
      drive,
      tabID,
      `
      const panel = Array.from(document.querySelectorAll('.ant-modal')).find((x) => x.querySelector('.ant-modal-title')?.innerText.trim() === '筛选条件');
    if (!panel) return no('locator', { panel: true });
      const inputs = Array.from(panel.querySelectorAll('input')).filter((i) => i.placeholder === '请输入参数');
      const input = inputs[${index}];
      if (!input) return no('locator', { param: ${index} });
      setValue(input, ${JSON.stringify(condition.keyword)});
      return { ok: true };
    `,
    )
    unwrap(step, typed)
  }

  const filtered = await page<{ x: number; y: number; panel: string } | { err: string; detail?: unknown }>(
    drive,
    tabID,
    `
    const buttons = Array.from(document.querySelectorAll('button')).filter((b) => b.offsetParent && b.innerText.trim() === '确定');
    const panel = Array.from(document.querySelectorAll('.ant-modal-title')).find((x) => x.innerText.trim() === '筛选条件')?.closest('.ant-modal');
    const confirm = buttons.find((b) => b.closest('.ant-modal')?.querySelector('.ant-modal-title')?.innerText.trim() === '筛选条件');
    if (!confirm) return no('locator', { confirm: '筛选条件' });
    const rect = confirm.getBoundingClientRect();
    return {
      x: Math.round(rect.x + rect.width / 2),
      y: Math.round(rect.y + rect.height / 2),
      panel: panel ? panel.innerText.replace(/\\s+/g, ' ').slice(0, 400) : '',
    };
  `,
  )
  const confirmAt = unwrap(step, filtered) as unknown as { x: number; y: number; panel: string }
  await drive.clickAt(tabID, confirmAt.x, confirmAt.y, {})

  // 筛选没生效时条数还是原来的：等它变；不变就把面板内容带出来，别把整张表回填进去。
  const applied = await page<{ total: string } | { err: string; detail?: unknown }>(
    drive,
    tabID,
    `
    const modal = () => Array.from(document.querySelectorAll('.ant-modal-wrap')).find((x) => getComputedStyle(x).display !== 'none' && x.innerText.includes(${JSON.stringify(spec.modalTitle)}));
    const total = await waitFor(() => {
      const found = modal();
      const current = found && found.innerText.match(/共\\s*(\\d+)\\s*条/);
      return current && current[1] !== ${JSON.stringify(String(before.total ?? ""))} ? current[1] : undefined;
    }, 15000);
    if (!total) return no('locator', { filter: 'no-effect', panel: ${JSON.stringify(confirmAt.panel)} });
    return { total };
  `,
  )
  const filteredTotal = unwrap(step, applied) as unknown as { total: string }

  const selected = await page<{ ok: true; total: string } | { err: string; detail?: unknown }>(
    drive,
    tabID,
    `
    const modal = await waitFor(() => Array.from(document.querySelectorAll('.ant-modal-wrap')).find((x) => getComputedStyle(x).display !== 'none' && x.innerText.includes(${JSON.stringify(spec.modalTitle)})));
    const head = modal.querySelector('thead input[type=checkbox]');
    if (!head) return no('locator', { selectAll: true });
    if (!head.checked) head.click();
    await waitFor(() => modal.querySelectorAll('tbody input[type=checkbox]:checked').length > 0, 5000);
    const buttons = Array.from(document.querySelectorAll('button')).filter((b) => b.offsetParent && b.innerText.trim() === ${JSON.stringify(spec.confirmText)});
    const confirm = buttons.find((b) => b.closest('.ant-modal')?.querySelector('.ant-modal-title')?.innerText.trim()?.includes(${JSON.stringify(spec.modalTitle)}));
    if (!confirm) return no('locator', { confirm: ${JSON.stringify(spec.modalTitle)} });
    const rect = confirm.getBoundingClientRect();
    confirm.click();
    return { ok: true, total: (modal.innerText.match(/共\\s*(\\d+)\\s*条/) || [])[1] };
  `,
  )
  unwrap(step, selected)

  const filled = await page<{ total: string } | { err: string; detail?: unknown }>(
    drive,
    tabID,
    `
    const area = document.querySelector('.com-TABLE_FORM');
    const total = await waitFor(() => {
      const current = area.innerText.match(/共\\s*(\\d+)\\s*条/);
      return current && current[1] !== '0' ? current[1] : undefined;
    }, 20000);
    if (!total) return no('locator', { filled: 0 });
    return { total };
  `,
  )
  const result = unwrap(step, filled) as unknown as { total: string }
  return { filtered: filteredTotal.total, filled: result.total }
}
/**
 * 待办列表里找到刚提交的那张单，打开补充信息页。
 * 同一标题的多张单不猜，直接报给用户。
 */
export async function openTodo(
  drive: Drive,
  tabID: number,
  step: string,
  title: string,
  match: { status: string; node: string },
) {
  const current = (await drive.tabs()).tabs.find((tab) => tab.id === tabID)?.url ?? ""
  const listUrl = new URL("/docp/dosm/dosm/list/dosm_my_task?viewTag=MY_TODO", current).toString()
  await drive.navigate(tabID, listUrl)
  // 之前打开过的工单页还在标签栏里，导航后必须切回「我的待办」，否则读到的是详情页 DOM。
  const todoTab = unwrap(
    step,
    await page<{ x: number; y: number; selected: boolean } | { err: string; detail?: unknown }>(
      drive,
      tabID,
      `
    const tab = await waitFor(
      () => Array.from(document.querySelectorAll('[role=tab]')).find((x) => x.innerText.trim().startsWith('我的待办')),
      15000,
    );
    if (!tab) return no('locator', { tab: '我的待办' });
    const rect = tab.getBoundingClientRect();
    return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2), selected: tab.getAttribute('aria-selected') === 'true' };
  `,
    ),
  )
  if (!todoTab.selected) await drive.clickAt(tabID, todoTab.x, todoTab.y, {})
  const hit = unwrap(
    step,
    await page<{ x: number; y: number; bizKey: string; others: number } | { err: string; detail?: unknown }>(
      drive,
      tabID,
      `
    const rows = () => Array.from(document.querySelectorAll('tbody tr')).filter((tr) => tr.innerText.trim());
    const found = await waitFor(() => {
      const all = rows();
      if (!all.length) return undefined;
      const hits = all.filter(
        (tr) =>
          tr.innerText.includes(${JSON.stringify(title)}) &&
          tr.innerText.includes(${JSON.stringify(match.status)}) &&
          tr.innerText.includes(${JSON.stringify(match.node)}),
      );
      return hits.length ? hits : undefined;
    }, 20000);
    if (!found) return no('locator', { order: ${JSON.stringify(title)}, list: rows().length });
    // 列表按创建时间倒序，刚提交的那张一定在最前面；更早的同名单留给人工处理。
    const row = found[0];
    const span = row.querySelector('.order_name') ?? row.querySelector('span.workOrder-name');
    if (!span) return no('locator', { order: ${JSON.stringify(title)}, title: false });
    span.scrollIntoView({ block: 'center' });
    const rect = span.getBoundingClientRect();
    const bizKey = (row.innerText.match(/[A-Za-z0-9-]{10,}/) || [''])[0];
    return { x: Math.round(rect.x + Math.min(60, rect.width / 2)), y: Math.round(rect.y + rect.height / 2), bizKey, others: found.length - 1 };
  `,
    ),
  )
  await drive.clickAt(tabID, hit.x, hit.y, {})

  const opened = unwrap(
    step,
    await page<{ url: string } | { err: string; detail?: unknown }>(
      drive,
      tabID,
      `
    const hit = await waitFor(
      () => document.querySelector('.com-TABLE_FORM') && document.body.innerText.includes('申请信息')
        ? { url: location.href }
        : undefined,
      20000,
    );
    if (!hit) return no('locator', { detail: '补充信息' });
    return hit;
  `,
    ),
  )
  return { order: hit.bizKey, others: hit.others, url: opened.url }
}
/** 把审批情况表切到 100 条/页，避免只处理第一页。 */
export async function pageSize(drive: Drive, tabID: number, step: string, label: string, size: number) {
  const result = await page<Record<string, unknown> | { err: string; detail?: unknown }>(
    drive,
    tabID,
    `
    const sized = await setPageSize(${JSON.stringify(label)}, ${size});
    if (sized.err) return no('locator', sized.detail);
    const it = byLabel(${JSON.stringify(label)});
    return { ...sized, total: (it?.textContent.match(/共\\s*(\\d+)\\s*条/) || [])[0] ?? null };
  `,
  )
  return unwrap(step, result)
}
