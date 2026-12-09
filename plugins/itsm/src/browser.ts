import { NeedsHuman } from "./model.js"
import type { Drive } from "./model.js"

const PRELUDE = `
const items = () => Array.from(document.querySelectorAll('.dosm-form-item'));
const labelOf = (it) => (it.querySelector('.dosm-form-item-label')?.textContent || '').trim();
const byLabel = (t) => items().find((it) => labelOf(it) === t);
const setValue = (el, v) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
};
// 固定间隔轮询条件，不用 sleep，也不按 DOM 变化逐次触发：整表重渲染会产生上万次
// mutation，每次都跑一遍全表检查等于给渲染再加一层负担，反而把主线程占满。
// 150ms 的检测延迟对秒级操作无感，超时兜底照旧。
const waitFor = (fn, maxMs = 8000) =>
  new Promise((resolve) => {
    // 同上：上一次被掐断的运行会在页面里留下停不掉的定时器。
    clearInterval(window.__itsmWaitPoll);
    clearTimeout(window.__itsmWaitTimer);
    let timer;
    let poll;
    const done = (value) => {
      clearTimeout(timer);
      clearInterval(poll);
      resolve(value);
    };
    const check = () => {
      // 停止时 Node 侧把 __itsmStop 置真；这里立刻结束等待，否则要把超时整整等完才停。
      if (window.__itsmStop) { done(undefined); return; }
      try {
        const hit = fn();
        if (hit !== undefined && hit !== null && hit !== false) done(hit);
      } catch {
        // 页面正在重建时查询会抛错，等下一次检查即可。
      }
    };
    poll = window.__itsmWaitPoll = setInterval(check, 150);
    timer = window.__itsmWaitTimer = setTimeout(() => done(undefined), maxMs);
    check();
  });
const no = (err, detail) => ({ err, detail });
// 分页组件的 props 里就有 onShowSizeChange，直接调用；开下拉再点选项既慢又容易点偏。
const pagerOf = (label) => {
  const select = byLabel(label)?.querySelector('.dosm-pagination-page-select');
  if (!select) return null;
  const key = Object.keys(select).find((name) => name.startsWith('__reactFiber$'));
  let fiber = key ? select[key] : null;
  for (let i = 0; i < 15 && fiber; i++) {
    const props = fiber.memoizedProps;
    if (props && 'pageSize' in props && typeof props.onShowSizeChange === 'function') return { props, select };
    fiber = fiber.return;
  }
  return null;
};
// 大表格默认一页看全，省得翻页漏行。
// ITSM 的加载态是插在按钮之间的「Loading...」文字，没有 spin 节点；只看元素一定漏。
// 不能按容器找：这些文字挂在抽屉工具条上，未必在表格附近的那个容器里，一律看全文可见文本。
// 只拼文本节点、跳过 script/style：textContent 会把 bundle 源码也算进来，
// 里面本来就有 "Loading" 字样，会永远判成忙。
const textOf = (root) => {
  const skip = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1 };
  let out = '';
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) out += child.nodeValue;
      else if (child.nodeType === 1 && !skip[child.tagName]) walk(child);
    }
  };
  walk(root);
  return out;
};
// 不要用 innerText：它强制整页重排，每 150ms 查一次等于自己把 52 行的表格压死。
// 范围先收在抽屉/弹窗里，找不到才退回全文。
const busy = () => {
  if (
    Array.from(
      document.querySelectorAll('.ant-spin-spinning, .ant-spin-blur, .ant-btn-loading, .dosm-spin-spinning, [aria-busy="true"]'),
    ).some((node) => node.offsetParent !== null)
  )
    return true;
  const scope = document.querySelector('.ant-drawer-content, .dosm-drawer, .ant-modal-content') ?? document.body;
  return /Loading|加载中/u.test(textOf(scope));
};
// 上一次的运行被掐断时，页面里的定时器不会自己停；叠几次就足以把渲染进程拖死。
// 同一个页面只保留一组定时器，新的调用先清掉旧的。
const idle = (limit = 60000) => {
  clearInterval(window.__itsmIdlePoll);
  clearTimeout(window.__itsmIdleTimer);
  return new Promise((resolve) => {
    let streak = 0;
    window.__itsmIdleTimer = setTimeout(() => {
      clearInterval(window.__itsmIdlePoll);
      resolve(false);
    }, limit);
    window.__itsmIdlePoll = setInterval(() => {
      if (busy()) {
        streak = 0;
        return;
      }
      streak++;
      if (streak < 5) return;
      clearInterval(window.__itsmIdlePoll);
      clearTimeout(window.__itsmIdleTimer);
      resolve(true);
    }, 400);
  });
};
const setPageSize = async (label, size) => {
  const want = '每页' + size + '条';
  const hit = await waitFor(() => pagerOf(label) ?? undefined, 15000);
  if (!hit) return no('locator', { pager: label, item: !!byLabel(label) });
  // 判断以组件状态为准：文本只是渲染结果，props.pageSize 才是真相。
  const applied = async () => {
    const now = pagerOf(label);
    return now && Number(now.props.pageSize) === size ? { size: now.select.textContent.trim() } : undefined;
  };
  const already = await applied();
  if (already && !busy()) return { ...already, skipped: true };
  if (!already) hit.props.onShowSizeChange(hit.props.current, size);
  const settled = await waitFor(applied, 20000);
  if (!settled) return no('locator', { pager: want, props: pagerOf(label)?.props.pageSize });
  // 分页只改本地 state，不重拉数据；真正要等的是这一轮渲染/表单重算落地。
  return (await idle()) ? settled : no('locator', { pager: want, loading: true });
};
// 有些按钮被同层遮罩盖住，真实指针点不到；派发完整鼠标序列可以触发同一套处理器。
const tapEvent = (el) => {
  const rect = el.getBoundingClientRect();
  const opts = { bubbles: true, cancelable: true, composed: true, clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2, button: 0 };
  el.dispatchEvent(new PointerEvent('pointerdown', { ...opts, pointerId: 1, isPrimary: true }));
  el.dispatchEvent(new MouseEvent('mousedown', opts));
  el.dispatchEvent(new PointerEvent('pointerup', { ...opts, pointerId: 1, isPrimary: true }));
  el.dispatchEvent(new MouseEvent('mouseup', opts));
  el.dispatchEvent(new MouseEvent('click', opts));
};
`

/**
 * 每个浏览器动作前检查一次停止。正在跑的那一个会走完（Playwright 无法中途掐断一个已经发出的动作），
 * 但后面的一个都不会再发出去；页面里正在轮询的 waitFor 由 `__itsmStop` 标记提前结束。
 */
export function guarded(drive: Drive, signal?: AbortSignal): Drive {
  if (!signal) return drive
  return new Proxy(drive, {
    get(target, key) {
      const value = Reflect.get(target, key)
      if (typeof value !== "function") return value
      return (...args: unknown[]) => {
        if (signal.aborted) throw new Error("run stopped")
        return value.apply(target, args)
      }
    },
  }) as Drive
}

export async function page<T>(drive: Drive, tabID: number, body: string, limit = 60000): Promise<T> {
  const script = `(async () => {${PRELUDE}${body}})()`
  // 页面主线程被它自己的长任务占住时，evaluate 会一直排队；没有超时的话调用方就永远等下去。
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const result = await Promise.race([
      drive.evaluate(tabID, script),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`page busy: evaluate exceeded ${limit}ms`)), limit)
      }),
    ])
    return result.value as T
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export type Picked<T> = T | { err: string; detail?: unknown }
/**
 * 页面自己在跑长任务（打开抽屉后的整表重渲染、表单重算）时，主线程被占满，
 * 这时候调 setState 或点按钮就是往着火的房子里扔柴火。等连续 10 帧都顺了再动手。
 * rAF 在页面空闲时 16ms 一帧；被长任务卡住时帧间隔会直接飙到几百毫秒。
 */
export async function quiet(drive: Drive, tabID: number, limit = 20000) {
  const deadline = Date.now() + limit
  while (Date.now() < deadline) {
    const hit = await page<{ maxGap: number }>(
      drive,
      tabID,
      `
    const maxGap = await new Promise((resolve) => {
      let count = 0, max = 0, prev = performance.now();
      const step = (now) => { max = Math.max(max, now - prev); prev = now; if (++count >= 10) resolve(max); else requestAnimationFrame(step); };
      requestAnimationFrame(step);
    });
    return { maxGap };
  `,
      8000,
    ).catch(() => undefined)
    if (hit && hit.maxGap < 120) return true
  }
  return false
}

export function unwrap<T>(step: string, value: Picked<T>): T {
  if (value !== null && typeof value === "object" && "err" in (value as object)) {
    const failure = value as { err: string; detail?: unknown }
    throw new NeedsHuman(failure.err === "option" ? "FIELD_AMBIGUOUS" : "LOCATOR_MISMATCH", step, failure.detail ?? {})
  }
  return value as T
}
