import { Database } from "bun:sqlite"
import { spawnSync } from "node:child_process"
import { homedir } from "node:os"
import { join } from "node:path"

import { page } from "./browser.js"
import type { Code, Drive, Event } from "./model.js"

type PageState = "ready" | "login" | "other"

/** 页面自己找、自己开、自己等。浏览器被关掉、OA 掉登录、页面没渲染，都在这里判。 */
export async function ensurePage(
  template: Record<string, any>,
  profile: Record<string, any>,
  drive: Drive,
  emit: (event: Event) => void,
): Promise<number | undefined> {
  const prefix = String(template.target.urlPrefix)
  const createUrl = String(template.source.createUrl)
  const fail = (code: Code, detail: unknown) => {
    emit({ t: "needs_human", id: "page", code, detail })
    return undefined
  }

  // 浏览器由 webright 负责找和起；它连不上时给出的原因（比如拒绝另起 Chrome）要原样带出去。
  const listed = await drive.tabs().catch((error: unknown) => {
    fail("PAGE_UNAVAILABLE", { message: error instanceof Error ? error.message : String(error) })
    return undefined
  })
  if (listed === undefined) return undefined
  const baseline = new Set(listed.tabs.map((item) => item.id))
  let landed: number | undefined

  try {
    // 已经有 ITSM 标签页且会话还在，就直接接着用。标签页被关掉不代表会话过期：
    // 没有标签页也先直接开一次 ITSM，能落到表单就不用再去碰 OA。
    const existing = listed.tabs.find((tab) => tab.url.startsWith(prefix))
    const probe =
      existing?.id ?? (await drive.open({ url: `${itsmOrigin(template)}/docp/` }).catch(() => undefined))?.id
    const reuse = probe === undefined ? undefined : await landOnForm(drive, probe, createUrl)
    if (reuse !== undefined) emit({ t: "run.enter", via: "reuse" })
    const tab = reuse ?? (await enterFromOa(drive, template, profile, emit))
    if (tab === undefined) return undefined

    // 创建页没提交就可丢弃：上一次运行留下的资源和草稿一并清掉，重新来。
    const stale = await page<{ count: number }>(
      drive,
      tab,
      `
    const area = document.querySelector('.com-TABLE_FORM');
    const count = area ? Number((area.innerText.match(/共\\s*(\\d+)\\s*条/) || [])[1] ?? 0) : 0;
    return { count };
  `,
    ).catch(() => ({ count: 0 }))
    if (stale.count > 0) {
      if (String(template.guard?.onExisting ?? "reset") === "stop")
        return fail("LOCATOR_MISMATCH", { existing: stale.count })
      emit({ t: "run.reset", reason: "resources", count: stale.count })
      await drive.navigate(tab, createUrl).catch(() => undefined)
      const again = await state(drive, tab, 20000)
      if (again !== "ready") return fail("PAGE_UNAVAILABLE", { state: again })
    }

    landed = tab
    return tab
  } finally {
    await release(drive, template, baseline, landed)
  }
}

/**
 * 本次运行自己打开的标签（探测用的 ITSM 页、换票用的 OA 页）用完就收掉：用户原本开着的标签
 * 和最终落脚的 ITSM 标签都不动。失败退出时同样收——否则下次运行会把它当成用户自己开的标签
 * 复用，白白留下一个停在登录页的 OA 窗口。
 */
async function release(drive: Drive, template: Record<string, any>, baseline: Set<number>, landed: number | undefined) {
  const now = await drive.tabs().catch(() => undefined)
  if (now === undefined) return
  const oaHost = template.source.oaUrl === undefined ? undefined : new URL(String(template.source.oaUrl)).host
  const prefix = String(template.target.urlPrefix)
  for (const item of now.tabs) {
    if (baseline.has(item.id) || item.id === landed) continue
    const oa = oaHost !== undefined && item.url.includes(oaHost)
    if (oa || item.url.startsWith(prefix)) await drive.close(item.id).catch(() => undefined)
  }
}

type OaState = "home" | "login" | "other"

type Ref = { ref: string; role: string; name: string; extra: string }

/** snapshot 的每一行就是 `[e12] role "名字" 其余属性`，按角色和名字就够定位了。 */
function refsOf(content: string): Ref[] {
  return content.split("\n").flatMap((line) => {
    const match = /^\[(e\d+)\] (\w+)(?: "(.*?)")?(.*)$/u.exec(line)
    if (match === null) return []
    return [{ ref: match[1]!, role: match[2]!, name: match[3] ?? "", extra: match[4]! }]
  })
}

/**
 * OA 的登录态只活在那个标签页的内存里：另开一个标签页就是未登录。
 * 所以登录和「点 IT服务 跳 ITSM」必须在同一个标签页里完成。
 */
/**
 * 拿到一张用于 ITSM 的票据：拿 OA 的 JWT 去 singleLoginServlet 换，返回一段自动提交的表单。
 * 这条路不碰页面，登录态在 localStorage 里就够。
 */
async function ticketFromOa(drive: Drive, tabID: number, token: string, service: string, itsm: string) {
  const authUrl = `${itsm}/douc_support/sso/proxy/authenticationUrl`
  const asked = await page<{ ticket: string | null }>(
    drive,
    tabID,
    `
    // servlet 和 OA 同源，直接走相对路径。
    const res = await fetch('/api1/singleLoginServlet', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        op: 'getLoginData',
        token: ${JSON.stringify(token)},
        root: { sys: 'itsmnew', url: ${JSON.stringify(authUrl)} + '?service=' + encodeURIComponent(${JSON.stringify(service)}) },
      }),
    });
    const html = await res.text();
    return { ticket: (html.match(/value='([^']+)'/) ?? [])[1] ?? null };
  `,
  ).catch(() => undefined)
  return asked?.ticket ?? undefined
}

/**
 * 把票据换成 ITSM 会话。响应不是直接落地，而是一串 302 经过 proxy.html 中转，
 * 所以必须让浏览器真的提交表单并等它跳完，用 fetch 跟不过去。
 */
async function authenticate(drive: Drive, tabID: number, ticket: string) {
  // 表单一提交，当前文档就被销毁，evaluate 的回包很可能直接抛错；这不是失败，别拿它当判据。
  await page<boolean>(
    drive,
    tabID,
    `
    const form = document.createElement('form');
    form.method = 'POST';
    form.action = location.origin + '/docp/douc_support/sso/proxy/authentication';
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = 'token';
    input.value = ${JSON.stringify(ticket)};
    form.appendChild(input);
    document.body.appendChild(form);
    form.submit();
    return true;
  `,
  ).catch(() => undefined)
  return (await waitApp(drive, tabID, 20000)) !== undefined
}

/** 跳转是浏览器自己走的，页面里没有可观察的 DOM；只能在标签页列表上等它落到应用路由。 */
async function waitApp(drive: Drive, tabID: number, limit: number) {
  const deadline = Date.now() + limit
  while (Date.now() < deadline) {
    const hit = (await drive.tabs()).tabs.find((tab) => tab.id === tabID && /\/docp\/#\//u.test(tab.url))
    if (hit !== undefined) return hit.url
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  return undefined
}

/**
 * OA 的 JWT 不是页面一打开就有的：应用会用会话 cookie 在后台换一次，几秒后才写进 localStorage。
 * 这里等一会儿再判，否则会把一个刚恢复的登录态当成未登录，白跑一遍验证码。
 */
async function oaToken(drive: Drive, tabID: number, wait = 0) {
  const deadline = Date.now() + wait
  for (;;) {
    const token = await page<{ token: string | null }>(
      drive,
      tabID,
      "return { token: localStorage.getItem('xm-accessToken') };",
    )
      .then((value) => value.token)
      .catch(() => null)
    if (token) return token
    if (Date.now() >= deadline) return undefined
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
}

function itsmOrigin(template: Record<string, any>) {
  return new URL(String(template.target.urlPrefix)).origin
}

/** OA 那一侧：优先读已有的 JWT，读不到才真的登一次页面。 */
async function oaSession(
  drive: Drive,
  oaUrl: string,
  profile: Record<string, any>,
  emit: (event: Event) => void,
): Promise<number | undefined> {
  const host = new URL(oaUrl).host
  const live = (await drive.tabs()).tabs.find((tab) => tab.url.includes(host))
  let tab: number
  if (live !== undefined) {
    tab = live.id
  } else {
    // 换票只需要 OA 这个源（localStorage 里的 JWT 和同源 servlet），不需要用户盯着登录页。
    // 放后台开，换完票就关；已经有 OA 标签页时直接复用，不碰用户自己的窗口。
    const created = await drive.open({ url: oaUrl, active: false }).catch(() => undefined)
    if (created === undefined) {
      emit({ t: "needs_human", id: "enter", code: "PAGE_UNAVAILABLE", detail: { open: oaUrl } })
      return undefined
    }
    tab = created.id
  }

  if ((await oaToken(drive, tab, 6000)) !== undefined) return tab
  const phase = await oaPhase(drive, tab, 20000)
  if (phase === "other") {
    emit({ t: "needs_human", id: "enter", code: "PAGE_UNAVAILABLE", detail: { oa: phase } })
    return undefined
  }
  if (phase === "login" && !(await oaLogin(drive, tab, profile, emit))) return undefined
  return tab
}

/** 页面路径只做兜底：工作台上的「IT服务」会带着 OA 会话开出一个已登录的 ITSM 标签页。 */
async function clickItsm(
  drive: Drive,
  template: Record<string, any>,
  oa: number,
  emit: (event: Event) => void,
): Promise<number | undefined> {
  if ((await oaPhase(drive, oa, 20000)) !== "home") {
    emit({ t: "needs_human", id: "enter", code: "NEED_LOGIN", detail: { oa: "workbench" } })
    return undefined
  }
  const seen = new Set((await drive.tabs()).tabs.map((tab) => tab.id))
  if (!(await clickText(drive, oa, "IT服务"))) {
    emit({ t: "needs_human", id: "enter", code: "LOCATOR_MISMATCH", detail: { entry: "IT服务" } })
    return undefined
  }
  const itsm = await waitTab(drive, seen, String(template.target.urlPrefix), 20000)
  if (itsm === undefined) {
    emit({ t: "needs_human", id: "enter", code: "PAGE_UNAVAILABLE", detail: { entry: "IT服务", why: "no-tab" } })
    return undefined
  }
  return itsm
}

/**
 * 必须真的拉到创建页再判：标签页停在上一次的旧文档上时状态照样是 ready，
 * 但服务端会话可能已经过期，只有重新加载才看得出来。
 */
async function landOnForm(drive: Drive, tabID: number, createUrl: string) {
  await drive.navigate(tabID, createUrl).catch(() => undefined)
  // 未登录会很快落到密码框或登录路由；还在 sso 中转/加载中时不能当成过期，
  // 否则会白白多开一个 OA 登录页。只有明确 login 才交给 OA。
  for (let left = 2; left > 0; left--) {
    const result = await state(drive, tabID, 20000)
    if (result === "ready") return tabID
    if (result === "login") return undefined
  }
  return undefined
}

async function enterFromOa(
  drive: Drive,
  template: Record<string, any>,
  profile: Record<string, any>,
  emit: (event: Event) => void,
): Promise<number | undefined> {
  const oaUrl = String(template.source.oaUrl)
  const createUrl = String(template.source.createUrl)
  const prefix = String(template.target.urlPrefix)

  const oa = await oaSession(drive, oaUrl, profile, emit)
  if (oa === undefined) return undefined

  // 换票优先：不点页面、不开新标签、不要验证码，看起来就像直接打开了表单页。
  const ticketOf = async (token: string | undefined) =>
    token === undefined ? undefined : ticketFromOa(drive, oa, token, createUrl, itsmOrigin(template))
  let ticket = await ticketOf(await oaToken(drive, oa))
  // 页面上残留的 JWT 有效期可能还没到，但服务端会话已经失效：换不出票就说明它是死的，
  // 必须真的登一次，不能因为「看到了 token」就当已登录。
  if (ticket === undefined) {
    if ((await oaPhase(drive, oa, 5000)) !== "login") {
      // 停在首页时先把登录页拉出来，否则登录表单根本找不到。
      await drive.navigate(oa, `${oaUrl}#/sd-login?redirect=%2F`).catch(() => undefined)
      await oaPhase(drive, oa, 15000)
    }
    if (!(await oaLogin(drive, oa, profile, emit))) return undefined
    ticket = await ticketOf(await oaToken(drive, oa, 15000))
  }
  if (ticket !== undefined) {
    const liveTab = (await drive.tabs()).tabs.find((item) => item.url.startsWith(prefix))?.id
    const tab = liveTab ?? (await drive.open({ url: `${itsmOrigin(template)}/docp/` }).catch(() => undefined))?.id
    if (tab !== undefined && (await authenticate(drive, tab, ticket))) {
      const landed = await landOnForm(drive, tab, createUrl)
      if (landed !== undefined) {
        emit({ t: "run.enter", via: "sso" })
        return landed
      }
    }
  }

  const itsm = await clickItsm(drive, template, oa, emit)
  if (itsm === undefined) return undefined
  const landed = await landOnForm(drive, itsm, createUrl)
  if (landed !== undefined) {
    emit({ t: "run.enter", via: "page" })
    return landed
  }
  emit({ t: "needs_human", id: "enter", code: "NEED_LOGIN", detail: { url: oaUrl, why: "itsm-sso" } })
  return undefined
}

async function oaLogin(drive: Drive, tabID: number, profile: Record<string, any>, emit: (event: Event) => void) {
  const login = (profile.login ?? {}) as { account?: string; password?: string; keychain?: string }
  const account = login.account
  if (account === undefined) {
    emit({ t: "needs_human", id: "login", code: "FIELD_AMBIGUOUS", detail: { field: "profile.login.account" } })
    return false
  }
  const password = login.password ?? readPassword(login.keychain ?? "changhong-oa")
  if (password === undefined) {
    emit({
      t: "needs_human",
      id: "login",
      code: "NEED_LOGIN",
      detail: {
        account,
        why: "password",
        hint: `security add-generic-password -a ${account} -s ${login.keychain ?? "changhong-oa"} -w`,
      },
    })
    return false
  }

  const db = join(homedir(), "Documents", "CHFile", `cs${account}`, "chatmsg.db")

  const form = refsOf((await drive.snapshot(tabID, 3000)).content)
  const accountRef = form.find((item) => item.role === "input" && item.extra.includes("type=text"))?.ref
  const passwordRef = form.find((item) => item.role === "input" && item.extra.includes("type=password"))?.ref
  if (accountRef === undefined || passwordRef === undefined) {
    emit({ t: "needs_human", id: "login", code: "LOCATOR_MISMATCH", detail: { field: "登录表单" } })
    return false
  }
  // 这两个框必须走真实输入：合成 input 事件在这个页面上改不动它的表单状态，提交时会说"请先输入账号"。
  await drive.fill(tabID, accountRef, account).catch(() => undefined)
  await drive.fill(tabID, passwordRef, password).catch(() => undefined)

  // 验证码是按风控给的：认过的设备上这一格是藏着的，藏着的就别去要。
  if ((await codeVisible(drive, tabID)) && !(await solveCode(drive, tabID, db, account, emit))) return false

  if (!(await clickText(drive, tabID, "登录"))) {
    emit({ t: "needs_human", id: "login", code: "LOCATOR_MISMATCH", detail: { field: "登录" } })
    return false
  }

  // 也有设备是点了登录之后才把验证码这一格亮出来，所以结果要看提交之后。
  const outcome = await loginOutcome(drive, tabID, 20000)
  if (outcome === "home") return true
  if (outcome === "code") {
    if (!(await solveCode(drive, tabID, db, account, emit))) return false
    if (!(await clickText(drive, tabID, "登录"))) {
      emit({ t: "needs_human", id: "login", code: "LOCATOR_MISMATCH", detail: { field: "登录" } })
      return false
    }
    if (await waitHome(drive, tabID, 25000)) return true
  }
  emit({ t: "needs_human", id: "login", code: "NEED_LOGIN", detail: { why: "rejected", phase: outcome } })
  return false
}

/** 验证码这一格要真的露出来才算数：它一直在 DOM 里，只是被风控藏着。 */
function codeVisible(drive: Drive, tabID: number) {
  return page<boolean>(
    drive,
    tabID,
    `return Array.from(document.querySelectorAll('input')).some((i) => (i.placeholder ?? '').includes('虹云通验证码') && i.offsetParent !== null);`,
  ).catch(() => false)
}

/** 提交之后等结果：进工作台，或者页面把验证码亮出来。 */
async function loginOutcome(drive: Drive, tabID: number, limit: number): Promise<"home" | "code" | "other"> {
  const deadline = Date.now() + limit
  for (;;) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) return "other"
    const hit = await page<"home" | "code" | null>(
      drive,
      tabID,
      `
      const hit = await waitFor(() => {
        if (/#\\/sd-frame/u.test(location.href)) return 'home';
        const input = Array.from(document.querySelectorAll('input')).find((i) => (i.placeholder ?? '').includes('虹云通验证码'));
        if (input && input.offsetParent !== null) return 'code';
        return undefined;
      }, ${Math.min(3000, remaining)});
      return hit ?? null;
    `,
    ).catch(() => null)
    if (hit !== null) return hit
  }
}

/** 要一次验证码并填进那一格；拿不到就停下等人。 */
async function solveCode(drive: Drive, tabID: number, db: string, account: string, emit: (event: Event) => void) {
  const before = latestCodeId(db)
  const spot = await page<{ x: number; y: number } | null>(
    drive,
    tabID,
    `
    const el = Array.from(document.querySelectorAll('span, div, a, button'))
      .filter((e) => e.innerText.trim() === '获取虹云通验证码' && e.offsetParent !== null && e.getBoundingClientRect().width > 0)
      .pop();
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
  `,
  )
  if (spot === null) {
    emit({ t: "needs_human", id: "login", code: "LOCATOR_MISMATCH", detail: { field: "获取虹云通验证码" } })
    return false
  }
  // 这一下要真的点：合成事件在 OA 上不生效。
  await drive.clickAt(tabID, spot.x, spot.y, {})

  const code = await waitCode(db, before, 60_000)
  if (code === undefined) {
    emit({
      t: "needs_human",
      id: "login",
      code: "NEED_LOGIN",
      detail: { why: "code", hint: "虹云通没收到新验证码（页面可能还在重发倒计时里）" },
    })
    return false
  }

  const after = refsOf((await drive.snapshot(tabID, 3000)).content)
  // 验证码框是账号之外那个 type=text：snapshot 里 input 的名字是框里的值，认不出来。
  const codeRef = after
    .filter((item) => item.role === "input" && item.extra.includes("type=text") && item.name !== account)
    .map((item) => item.ref)
    .pop()
  if (codeRef === undefined) {
    emit({ t: "needs_human", id: "login", code: "LOCATOR_MISMATCH", detail: { field: "验证码" } })
    return false
  }
  await drive.fill(tabID, codeRef, code).catch(() => undefined)
  return true
}

/** 等 OA 从登录页落到工作台：跳转会换文档，观察要分段重来。 */
async function waitHome(drive: Drive, tabID: number, limit: number) {
  const deadline = Date.now() + limit
  for (;;) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) return false
    const hit = await page<boolean>(
      drive,
      tabID,
      `
      const ok = await waitFor(() => (/#\\/sd-frame/u.test(location.href) ? true : undefined), ${Math.min(3000, remaining)});
      return ok === true;
    `,
    ).catch(() => false)
    if (hit) return true
  }
}

/** 登录页和登录后的工作台都靠 hash 路由区分，登录页没有 .dosm-form-item，不能复用 ITSM 那套判断。 */
async function oaPhase(drive: Drive, tabID: number, limit = 20000): Promise<OaState> {
  const deadline = Date.now() + limit
  for (;;) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) return "other"
    const result = await page<{ state: OaState }>(
      drive,
      tabID,
      `
    const hit = await waitFor(() => {
      if (/#\\/sd-frame/u.test(location.href)) return 'home';
      // 登录页的账号框文案不固定，但密码框一定在；只看 placeholder 会漏判成 other。
      if (document.querySelector('input[type=password]')) return 'login';
      if (Array.from(document.querySelectorAll('input')).some((item) => item.placeholder === '请输入您的账号')) return 'login';
      if (/#\\/sd-login/u.test(location.href)) return 'login';
      return undefined;
    }, ${Math.min(3000, remaining)});
    return { state: hit ?? 'other' };
  `,
    ).catch(() => ({ state: "other" as OaState }))
    if (result.state !== "other") return result.state
  }
}

/** OA 的按钮和输入框都认真实点击/输入，合成事件在那边不生效，所以走 ref。 */
function clickText(drive: Drive, tabID: number, text: string) {
  return drive.snapshot(tabID, 3000).then((snap) => {
    const item = refsOf(snap.content).find((entry) => entry.name === text)
    if (item === undefined) return false
    return drive
      .click(tabID, item.ref, {})
      .then(() => true)
      .catch(() => false)
  })
}

/** 点「IT服务」是新开标签页：等的是新页面出现这件事，只能按小间隔看标签页列表。 */
async function waitTab(drive: Drive, seen: Set<number>, prefix: string, limit: number) {
  const deadline = Date.now() + limit
  while (Date.now() < deadline) {
    const hit = (await drive.tabs()).tabs.find((tab) => !seen.has(tab.id) && tab.url.startsWith(prefix))
    if (hit !== undefined) return hit.id
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  return undefined
}

/** 密码不进模板：档案里写了就用档案，否则钥匙串，再否则环境变量。 */
function readPassword(keychain: string) {
  const env = process.env.CHANGHONG_OA_PASSWORD
  if (env !== undefined && env.length > 0) return env
  const out = spawnSync("security", ["find-generic-password", "-s", keychain, "-w"], { encoding: "utf8" })
  const value = out.status === 0 ? out.stdout.trim() : ""
  return value.length > 0 ? value : undefined
}

function queryCode(db: string, after: number) {
  try {
    const store = new Database(db, { readonly: true })
    try {
      const row = store
        .query<
          { id: number; data: string },
          [number]
        >("select Id as id, UserData as data from chatmsg where Sender='biz_ch_oa' and MsgType=150 and Id > ? order by Id limit 1")
        .get(after)
      if (row === undefined || row === null) return undefined
      const title = (JSON.parse(row.data) as { main_title?: string }).main_title
      const code = /验证码是(\d{6})/u.exec(String(title))?.[1]
      return code === undefined ? undefined : { id: row.id, code }
    } finally {
      store.close()
    }
  } catch {
    return undefined
  }
}

/** 当前最新一条验证码的 Id：等到比它更大的那条，才是这次新发的。 */
function latestCodeId(db: string) {
  try {
    const store = new Database(db, { readonly: true })
    try {
      const row = store
        .query<{ id: number | null }, []>("select max(Id) as id from chatmsg where Sender='biz_ch_oa' and MsgType=150")
        .get()
      return row?.id ?? 0
    } finally {
      store.close()
    }
  } catch {
    return 0
  }
}

/** 验证码是外部进程（虹云通）推过来的，没有 DOM 可观察，只能小间隔看本机消息库。 */
async function waitCode(db: string, after: number, limit: number) {
  const deadline = Date.now() + limit
  while (Date.now() < deadline) {
    const hit = queryCode(db, after)
    if (hit !== undefined) return hit.code
    await new Promise((resolve) => setTimeout(resolve, 700))
  }
  return undefined
}

async function state(drive: Drive, tabID: number, limit = 20000): Promise<PageState> {
  // 页面一跳转，上一份文档里的 MutationObserver 就死了、等不到任何变化，
  // 所以观察要分段做：每段等不到就重跑一次，落到新的文档上继续等。
  const deadline = Date.now() + limit
  for (;;) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) return "other"
    const result = await page<{ state: PageState }>(
      drive,
      tabID,
      `
    const hit = await waitFor(() => {
      // 表单骨架出来了不代表加载完了：按钮旁还挂着「Loading...」时不能当成就绪。
      if (document.querySelectorAll('.dosm-form-item').length > 5 && !busy()) return 'ready';
      // URL 里的 sso 不能当登录页：未登录时 ITSM 先落到 sso/source 中转页，之后会自己跳回来。
      // 只有真的出现密码框或登录路由才算未登录。
      if (document.querySelector('input[type=password]')) return 'login';
      if (/#\\/sd-login|\\/(login|passport|oauth|signin)(\\/|$|\\?)/i.test(location.href)) return 'login';
      return undefined;
    }, ${Math.min(3000, remaining)});
    return { state: hit ?? 'other' };
  `,
    ).catch(() => ({ state: "other" as PageState }))
    if (result.state !== "other") return result.state
  }
}
