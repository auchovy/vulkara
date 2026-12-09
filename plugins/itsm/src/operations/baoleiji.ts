/**
 * 堡垒机管理员账号申请专属操作：补充信息里的账号表。
 * 业务规则（哪些行算没有账号、优先选哪个账号）由模板的 `rule` 传入，这里只负责在这套表格组件上执行。
 */
import { page, unwrap } from "../browser.js"
import type { Drive } from "../model.js"

function globSource(pattern: string) {
  return `^${pattern.replace(/[.+?^${}()|[\]\\]/gu, "\\$&").replace(/\*/gu, ".*")}$`
}

/**
 * 补充信息的账号列：先删掉没有可用账号的行，再一次性把选中值写进表格状态。
 * 选项来自 linkFieldContent 的缓存，不再逐个开下拉。
 */
export async function accountTable(
  drive: Drive,
  tabID: number,
  step: string,
  label: string,
  column: string,
  size: number,
  rule: { ignore?: string[]; prefer?: string[] },
) {
  const ignore = JSON.stringify(rule.ignore ?? ["[Empty]"])
  const prefer = JSON.stringify((rule.prefer ?? []).map(globSource))
  const result = await page<Record<string, unknown> | { err: string; detail?: unknown }>(
    drive,
    tabID,
    `
    // 页面可能被重置、控件可能消失，卡住时必须说清楚卡在哪一步，而不是把整步拖到超时。
    const trace = [];
    const t0 = Date.now();
    let frames = 0;
    const tick = () => { frames++; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    // 超时时必须能分清是「页面在算」还是「标签页被节流」：帧数不动就是后者。
    const probe = () => ({
      vis: document.visibilityState,
      frames,
      req: performance.getEntriesByType('resource').filter((e) => e.name.includes('linkFieldContent')).map((e) => Math.round(e.startTime) + '+' + Math.round(e.duration)).slice(-3),
    });
    const mark = (name) => trace.push(name + '@' + (Date.now() - t0));
    const deadline = () => Date.now() - t0 > 300000 ? no('locator', { timeout: true, trace: trace.slice(-10), ...probe() }) : undefined;
    // 删一行之后，行数先变，选项重算还在后面跑。第二次删除如果叠上去，两次重算
    // 会纠缠成几分钟；所以每次都等页面真正安静下来再动下一行。
    let lastActivity = Date.now();
    new MutationObserver(() => {
      lastActivity = Date.now();
    }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) if (entry.duration > 300) lastActivity = Date.now();
      }).observe({ entryTypes: ['longtask'] });
    } catch {
      // 不支持 longtask 的浏览器就只靠 DOM 变化判断。
    }
    const settled = () => !busy() && Date.now() - lastActivity > 1200;
    // 表格组件的 props 才是数据真身：data 是行、linkageChangeOptions 是每行算出来的选项。
    // DOM 里的下拉只是投影，翻页/删行后补位进来的行会短暂空着；按它判断「没账号」会误删好行。
    const form = () => document.querySelector('.com-TABLE_FORM');
    const totalRows = () => {
      const it = form()?.closest('.dosm-form-item');
      const match = (it?.textContent ?? '').match(/共\\s*(\\d+)\\s*条/u);
      return match ? Number(match[1]) : null;
    };
    // 表格组件是账号格子的祖先，从下拉的 fiber 往上数几层就到，不用每次从根扫整棵树。
    const tableOf = () => {
      const select = form()?.querySelector('.dosm-select');
      if (!select) return null;
      const key = Object.keys(select).find((name) => name.startsWith('__reactFiber$'));
      let fiber = key ? select[key] : null;
      for (let i = 0; i < 20 && fiber; i++) {
        const props = fiber.memoizedProps;
        if (props && Array.isArray(props.data) && Array.isArray(props.columns) && props.linkageChangeOptions) return props;
        fiber = fiber.return;
      }
      return null;
    };
    const ignored = new Set(${ignore});
    const prefer = ${prefer}.map((source) => new RegExp(source, 'iu'));
    // null 表示这一行还没算出来，不能当成「没有账号」。
    const candidatesAt = (props, row) => {
      const entry = props.linkageChangeOptions[String(row)];
      const list = entry && entry[${JSON.stringify(column)}];
      return Array.isArray(list) ? list.filter((o) => o.label && !ignored.has(o.label)) : null;
    };
    // 整表算完 = 行号和选项一一对齐，且每行都有数组。
    const computed = () => {
      const props = tableOf();
      if (!props) return undefined;
      if (Object.keys(props.linkageChangeOptions ?? {}).length !== props.data.length) return undefined;
      const lists = props.data.map((_, row) => candidatesAt(props, row));
      return lists.every(Array.isArray) ? { props, lists } : undefined;
    };
    const domRows = () =>
      Array.from(form()?.querySelectorAll('.dosm-select') ?? []).flatMap((select) => {
        const key = Object.keys(select).find((name) => name.startsWith('__reactFiber$'));
        if (!key) return [];
        let fiber = select[key];
        let cell = null;
        for (let i = 0; i < 20 && fiber; i++) {
          const props = fiber.memoizedProps;
          if (!cell && props && props.fieldCode === ${JSON.stringify(column)} && typeof props.onChange === 'function') cell = props;
          fiber = fiber.return;
        }
        if (!cell) return [];
        let row = select;
        for (let i = 0; i < 12 && row.parentElement; i++) {
          row = row.parentElement;
          if (row.children.length >= 10) break;
        }
        return [{
          cell,
          row,
          resource: (row.children[5]?.textContent ?? '').trim(),
          ip: (row.children[8]?.textContent ?? '').trim(),
          text: select.textContent.trim(),
        }];
      });
    const moveTo = async (want, pageSize) => {
      const pager = pagerOf(${JSON.stringify(label)});
      if (!pager) return false;
      pager.props.onChange(want, pageSize);
      const moved = await waitFor(() => {
        const now = pagerOf(${JSON.stringify(label)});
        return now && Number(now.props.current) === want ? true : undefined;
      }, 15000);
      return moved === true;
    };

    const sized = await setPageSize(${JSON.stringify(label)}, ${size});
    if (sized.err) return no('locator', { ...sized.detail, trace });
    mark('sized:' + sized.size + ':dom' + domRows().length);
    const total = totalRows();
    if (total === null) return no('locator', { total: '共N条', trace });
    if (!(await waitFor(computed, 30000)))
      return no('option', { computed: false, rows: tableOf()?.data.length ?? 0, total, trace });
    mark('computed:' + (tableOf()?.data.length ?? -1));
    // 数据到了不等于页面到了：抽屉打开后还在继续拉行、算联动选项，这时候点删除
    // 会打在还没建好的行上，把整表重算搅成死循环。必须等页面真正安静下来。
    const calmStart = await waitFor(() => (settled() ? true : undefined), 60000);
    mark('ready:' + (calmStart ? 'y' : 'n'));

    // 先删掉没有可用账号的行。每删一行整表都会重算选项，必须等它算完、
    // 并且剩下的行和选项与「删之前去掉这一行」完全一致，才能判断下一行。
    const deleted = [];
    for (let guard = 0; guard < total; guard++) {
      const over = deadline();
      if (over) return over;
      const state = await waitFor(computed, 20000);
      if (!state) return no('option', { computed: false, deleted, trace });
      const bad = state.lists.findIndex((list) => list.length === 0);
      if (bad < 0) break;
      const row = state.props.data[bad];
      const key = row.asset_name + '|' + row.ip;
      const pager = pagerOf(${JSON.stringify(label)});
      if (!pager) return no('locator', { pager: ${JSON.stringify(label)} });
      const pageSize = Number(pager.props.pageSize) || ${size};
      const current = Number(pager.props.current) || 1;
      const want = Math.floor(bad / pageSize) + 1;
      if (want !== current) {
        mark('page:' + current + '->' + want + '/' + pageSize);
        if (!(await moveTo(want, pageSize))) return no('locator', { page: want, trace });
        continue;
      }
      // 行的 IP 格里可能是链接，文本对不上；当前页第 n 行就是 data 第 n 行，按位置认、用资源名核对。
      const start = (current - 1) * pageSize;
      const dom = domRows();
      const name = String(row.asset_name).trim();
      const target = dom[bad - start]?.resource === name ? dom[bad - start] : dom.find((r) => r.resource === name);
      if (!target) return no('locator', { row: key, dom: dom.map((r) => r.resource).slice(0, 5) });
      const icon = target.row.lastElementChild.querySelector('.anticon');
      if (!icon) return no('locator', { deleteIcon: false, row: key });
      // 单次 click 就够；补全指针序列会被表格当成拖拽，删完一次要算几分钟。
      icon.click();
      const pop = await waitFor(
        () => Array.from(document.querySelectorAll('.ant-popover, .dosm-popover')).find((x) => x.offsetParent !== null && x.textContent.includes('是否确认删除该行')),
        5000,
      );
      if (!pop) return no('locator', { popover: false, row: key });
      const confirm = Array.from(pop.querySelectorAll('button')).find((b) => b.textContent.trim() === '确认');
      if (!confirm) return no('locator', { confirm: false, row: key });
      mark('confirm:' + key + ':' + state.props.data.length);
      confirm.click();
      mark('clicked');
      // 删完这张表会重算一遍选项（服务端算，能卡十几秒）。表内行数少一行、
      // 行号和选项重新对齐，才算重算完成；选项内容本身会变，不能拿来当判据。
      const after = await waitFor(() => {
        const now = computed();
        return now && now.props.data.length === state.props.data.length - 1 ? now : undefined;
      }, 60000);
      if (!after) return no('locator', { deleteStuck: key, rows: tableOf()?.data.length ?? 0, trace, ...probe() });
      mark('deleted:' + key);
      const calm = await waitFor(() => (settled() ? true : undefined), 120000);
      mark('settled:' + (calm ? 'y' : 'n'));
      deleted.push(key);
    }

    // 逐格 onChange 每写一行都会触发一次整表重算（实测 3~5 秒），50 行就是几分钟；
    // 50 次连续压进去还会把页面拖死。表格字段的受控值是 {rowData} 数组，
    // 整表替换后只提交一次，50 行约 5 秒。
    const holderOf = () => {
      const select = form()?.querySelector('.dosm-select');
      if (!select) return null;
      const key = Object.keys(select).find((name) => name.startsWith('__reactFiber$'));
      let fiber = key ? select[key] : null;
      for (let i = 0; i < 30 && fiber; i++) {
        const props = fiber.memoizedProps;
        if (props && Array.isArray(props.value) && props.value[0] && props.value[0].rowData && typeof props.onChange === 'function') return props;
        fiber = fiber.return;
      }
      return null;
    };

    const state = await waitFor(computed, 20000);
    if (!state) return no('option', { computed: false, trace });
    const empty = state.lists.findIndex((list) => list.length === 0);
    if (empty >= 0) return no('option', { total, empty: state.props.data[empty].asset_name });
    // 删过行之后 fiber 可能还是旧的：写回的行数必须和当前表格一致，
    // 否则会把已经删掉的行又带回去，表格状态和表单值互相打架。
    const holder = await waitFor(() => {
      const props = tableOf();
      const now = holderOf();
      return now && props && now.value.length === props.data.length ? now : undefined;
    }, 30000);
    if (!holder) return no('locator', { holder: 'stale', holderRows: holderOf()?.value.length ?? -1, rows: tableOf()?.data.length ?? -1, trace });

    const picks = [];
    let changed = 0;
    const next = holder.value.map((row, i) => {
      const list = state.lists[i];
      if (!list || !list.length) return row;
      const pick = list.find((o) => prefer.some((re) => re.test(o.label))) ?? list[0];
      picks.push({ resource: String(row.rowData.asset_name ?? ''), label: pick.label });
      if (row.rowData.Account_number === pick.value && row.rowData.Account_number_value === pick.label) return row;
      changed++;
      return { ...row, rowData: { ...row.rowData, Account_number: pick.value, Account_number_value: pick.label } };
    });

    mark('write:' + changed);
    holder.onChange(next);
    mark('written');
    // 写没写进去不能只靠调用成功：等表格数据里的账号数与预期一致。
    const filled = picks.length;
    const verified = await waitFor(() => {
      const now = tableOf();
      if (!now) return undefined;
      const done = now.data.filter((row) => row.Account_number !== undefined && row.Account_number !== null && row.Account_number !== '').length;
      return done === filled ? true : undefined;
    }, 60000);
    if (!verified) return no('option', { expected: filled, got: tableOf()?.data.filter((row) => row.Account_number).length ?? -1, trace });
    const calm = await waitFor(() => (settled() ? true : undefined), 120000);
    mark('settled:' + (calm ? 'y' : 'n'));

    mark('done');
    return { total, filled, deleted, picks: picks.slice(0, 5), trace };

`,
  )
  return unwrap(step, result)
}
