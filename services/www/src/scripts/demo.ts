type Segment = { text: string } | { code: string }

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function find<T extends Element>(root: ParentNode, selector: string): T {
  const el = root.querySelector<T>(selector)
  if (!el) throw new Error(`演示缺少节点：${selector}`)
  return el
}

const segmentText = (segment: Segment) => ("text" in segment ? segment.text : segment.code)

function query() {
  const root = document.querySelector<HTMLElement>("[data-demo]")
  if (!root) return null
  const typed = find<HTMLElement>(root, "[data-typed]")
  const wrap = find<HTMLElement>(root, "[data-typed-wrap]")
  const send = find<HTMLElement>(root, '[data-hit="send"]')
  const cursor = find<SVGElement>(root, "[data-cursor]")
  const ripple = find<HTMLElement>(root, "[data-ripple]")
  return {
    root,
    typed,
    wrap,
    send,
    cursor,
    ripple,
    composer: find<HTMLElement>(root, "[data-composer]"),
    scroll: find<HTMLElement>(root, "[data-scroll]"),
    chat: find<HTMLElement>(root, '[data-screen="chat"]'),
    knowledge: find<HTMLElement>(root, '[data-screen="knowledge"]'),
    turns: [1, 2, 3].map((n) => find<HTMLElement>(root, `[data-turn="${n}"]`)),
    answers: [2, 3].map((n) => find<HTMLElement>(root, `[data-turn="${n}"] .answer`)),
    streams: [2, 3].map((n) => find<HTMLElement>(root, `[data-stream="${n}"]`)),
    statusMain: find<HTMLElement>(root, "[data-status-main]"),
    statusUsage: find<HTMLElement>(root, "[data-status-usage]"),
    usageTokens: find<HTMLElement>(root, "[data-usage-tokens]"),
    usageCost: find<HTMLElement>(root, "[data-usage-cost]"),
    navLibrary: find<HTMLElement>(root, '[data-nav="library"]'),
    navChat: find<HTMLElement>(root, '[data-hit="nav-chat"]'),
    shelfNote: find<HTMLElement>(root, "[data-shelf-note]"),
    newCard: find<HTMLElement>(root, "[data-new-card]"),
    newTag: find<HTMLElement>(root, "[data-new-tag]"),
    newCount: find<HTMLElement>(root, "[data-new-count]"),
    reader: find<HTMLElement>(root, '[data-kb="reader"]'),
    toc: find<HTMLElement>(root, "[data-toc]"),
    tocEmpty: find<HTMLElement>(root, "[data-toc-empty]"),
    tocStats: find<HTMLElement>(root, "[data-toc-stats]"),
    tocFoot: find<HTMLElement>(root, "[data-toc-foot]"),
    importBar: find<HTMLElement>(root, "[data-import]"),
    importCount: find<HTMLElement>(root, "[data-import-count]"),
    importing: find<HTMLElement>(root, "[data-importing]"),
    counts: [
      find<HTMLElement>(root, "[data-count-all]"),
      find<HTMLElement>(root, "[data-count-ready]"),
      find<HTMLElement>(root, "[data-count-failed]"),
    ],
    docEmpty: find<HTMLElement>(root, "[data-doc-empty]"),
    doc: find<HTMLElement>(root, "[data-doc]"),
    docSpec: find<HTMLElement>(root, "[data-doc-spec]"),
    layer: find<HTMLElement>(root, "[data-dialog-layer]"),
    newDialog: find<HTMLElement>(root, '[data-dialog="new-library"]'),
    accessDialog: find<HTMLElement>(root, '[data-dialog="access"]'),
    nameInput: find<HTMLInputElement>(root, '[data-hit="name-input"]'),
    createButton: find<HTMLButtonElement>(root, '[data-hit="create-library"]'),
    accessSwitch: find<HTMLElement>(root, '[data-hit="access-switch"]'),
    closeAccess: find<HTMLElement>(root, '[data-hit="close-access"]'),
    toast: find<HTMLElement>(root, "[data-toast]"),
    addressText: find<HTMLElement>(root, "[data-address]"),
    browserEmpty: find<HTMLElement>(root, "[data-browser-empty]"),
    browserPage: find<HTMLElement>(root, "[data-browser-page]"),
    review: find<HTMLElement>(root, "[data-review]"),
  }
}

type Demo = NonNullable<ReturnType<typeof query>>

function setShelfNote(demo: Demo, libraries: number, documents: number, chunks: number, vectors: number) {
  const values = [libraries, documents, chunks, vectors]
  demo.shelfNote.querySelectorAll("b").forEach((node, index) => {
    node.textContent = String(values[index])
  })
}

function setComposer(demo: Demo, text: string) {
  demo.typed.textContent = text
  const filled = text.length > 0
  demo.wrap.classList.toggle("has-text", filled)
  demo.composer.classList.toggle("has-text", filled)
}

function setRow(row: HTMLElement, label: string, tone: string, state: string) {
  row.dataset.state = state
  const dot = find<HTMLElement>(row, ".kb-toc-state")
  dot.dataset.state = state
  const status = find<HTMLElement>(row, "[data-toc-status]")
  status.textContent = label
  status.dataset.tone = tone
}

const addressFinal =
  '<span class="scheme">https://</span><span class="host">docs.vulkara.dev</span><span class="rest">/upload</span>'

function reset(demo: Demo, tocRows: HTMLElement[]) {
  const { root } = demo
  root.classList.remove("is-live")
  root.dataset.panel = "closed"
  demo.review.setAttribute("aria-hidden", "true")

  demo.chat.hidden = false
  demo.knowledge.hidden = true
  demo.navLibrary.classList.remove("is-active")
  demo.navChat.classList.add("is-active")

  demo.turns[1].hidden = true
  demo.turns[2].hidden = true
  demo.answers[0].hidden = true
  demo.answers[1].hidden = true
  demo.streams[0].innerHTML = ""
  demo.streams[1].innerHTML = ""
  setComposer(demo, "")
  demo.statusMain.textContent = "1 轮 1 步 · 84.5 tok/s"
  demo.statusUsage.textContent = "1.1万 tok · 缓存命中 30%"
  demo.usageTokens.textContent = "1万"
  demo.usageCost.textContent = "CNY ¥0.0163"

  demo.newCard.hidden = true
  demo.newTag.textContent = "02"
  demo.newCount.textContent = "0 个文件 · 0 个片段"
  setShelfNote(demo, 1, 6, 32, 32)

  demo.reader.hidden = true
  demo.reader.dataset.state = "open"
  demo.toc.replaceChildren()
  demo.tocEmpty.hidden = false
  demo.tocStats.textContent = "0 个文件 · 0 个片段 · 0 条向量"
  demo.tocFoot.textContent = "显示 0 / 0"
  demo.counts.forEach((node) => {
    node.textContent = "0"
  })
  demo.importBar.hidden = true
  demo.importing.hidden = true
  demo.importCount.textContent = "0 / 2"
  demo.docEmpty.hidden = false
  demo.doc.hidden = true
  demo.docSpec.hidden = true
  for (const row of tocRows) {
    row.removeAttribute("aria-current")
    setRow(row, "已就绪", "ready", "ready")
  }

  demo.layer.hidden = true
  demo.newDialog.hidden = true
  demo.accessDialog.hidden = true
  demo.nameInput.value = ""
  demo.createButton.disabled = true
  demo.accessSwitch.setAttribute("aria-checked", "false")

  demo.toast.hidden = true
  demo.toast.dataset.show = "false"
  demo.toast.textContent = ""

  demo.addressText.textContent = "搜索或输入 URL"
  demo.browserEmpty.hidden = false
  demo.browserPage.hidden = true
}

function start() {
  const demo = query()
  if (!demo) return
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return
  if (!("IntersectionObserver" in window)) return

  const tocRows = [...demo.toc.querySelectorAll<HTMLElement>(".kb-toc-item")]
  reset(demo, tocRows)

  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      observer.disconnect()
      void play(demo, tocRows).catch(() => undefined)
    },
    { threshold: 0.2 },
  )
  observer.observe(demo.root)
}

async function play(demo: Demo, tocRows: HTMLElement[]) {
  let toastTimer: number | undefined
  const toast = (text: string, ms = 1800) => {
    window.clearTimeout(toastTimer)
    demo.toast.hidden = false
    demo.toast.textContent = text
    demo.toast.dataset.show = "true"
    toastTimer = window.setTimeout(() => {
      demo.toast.dataset.show = "false"
      toastTimer = window.setTimeout(() => {
        demo.toast.hidden = true
      }, 220)
    }, ms)
  }

  const toBottom = () => {
    demo.scroll.scrollTop = demo.scroll.scrollHeight
  }

  // 桌面端 .app 用了 CSS zoom，坐标要除回去才能对齐光标和涟漪。
  const zoom = Number(getComputedStyle(demo.root).zoom) || 1

  const moveTo = async (target: HTMLElement, duration = 420) => {
    const app = demo.root.getBoundingClientRect()
    const box = target.getBoundingClientRect()
    const to = {
      x: (box.left - app.left + box.width / 2) / zoom,
      y: (box.top - app.top + box.height / 2) / zoom,
    }
    const from = { x: to.x - 58, y: to.y + 34 }
    demo.root.classList.add("is-live")
    demo.cursor.style.transform = `translate(${from.x - 4}px, ${from.y - 2}px)`
    await demo.cursor.animate(
      [
        { transform: `translate(${from.x - 4}px, ${from.y - 2}px)` },
        { transform: `translate(${to.x - 4}px, ${to.y - 2}px)` },
      ],
      { duration, easing: "cubic-bezier(.4,.1,.2,1)", fill: "forwards" },
    ).finished
    demo.cursor.style.transform = `translate(${to.x - 4}px, ${to.y - 2}px)`
    return to
  }

  const click = async (target: HTMLElement) => {
    const point = await moveTo(target)
    target.classList.add("demo-hover")
    await wait(100)
    demo.ripple.style.left = `${point.x}px`
    demo.ripple.style.top = `${point.y}px`
    demo.ripple.animate(
      [
        { opacity: 0.9, transform: "scale(0.35)" },
        { opacity: 0, transform: "scale(2.6)" },
      ],
      { duration: 520, easing: "cubic-bezier(.2,.7,.2,1)" },
    )
    await target
      .animate([{ transform: "scale(1)" }, { transform: "scale(0.94)" }, { transform: "scale(1)" }], {
        duration: 240,
        easing: "ease-out",
      })
      .finished
    target.classList.remove("demo-hover")
    await wait(90)
  }

  const streamRich = async (container: HTMLElement, segments: Segment[]) => {
    const paragraph = document.createElement("p")
    container.replaceChildren(paragraph)
    let active: HTMLElement | null = null
    for (const segment of segments) {
      const piece = "code" in segment ? document.createElement("code") : paragraph
      if (piece !== paragraph) paragraph.append(piece)
      active = piece
      for (const char of segmentText(segment)) {
        active.textContent = (active.textContent ?? "") + char
        if (paragraph.textContent && paragraph.textContent.length % 6 === 0) toBottom()
        await wait(15)
      }
    }
    toBottom()
  }

  await wait(620)

  // 1. 点击侧栏「知识库」进入书架。
  await click(demo.navLibrary)
  demo.navLibrary.classList.add("is-active")
  demo.navChat.classList.remove("is-active")
  demo.chat.hidden = true
  demo.knowledge.hidden = false
  await wait(480)

  // 2. 新建知识库。
  await click(find<HTMLElement>(demo.knowledge, '[data-hit="new-library"]'))
  demo.layer.hidden = false
  demo.newDialog.hidden = false
  await wait(420)

  await click(demo.nameInput)
  demo.nameInput.value = ""
  for (const char of "接口约定") {
    demo.nameInput.value += char
    await wait(78)
  }
  demo.createButton.disabled = false
  await wait(220)
  await click(demo.createButton)

  demo.newDialog.hidden = true
  demo.layer.hidden = true
  demo.newCard.hidden = false
  demo.newTag.textContent = "02"
  demo.newCount.textContent = "0 个文件 · 0 个片段"
  setShelfNote(demo, 2, 6, 32, 32)
  toast("已新建知识库 接口约定")
  await wait(240)

  // 打开新书并弹出项目授权。
  demo.reader.hidden = false
  demo.reader.dataset.state = "open"
  demo.tocEmpty.hidden = false
  demo.docEmpty.hidden = false
  demo.doc.hidden = true
  demo.docSpec.hidden = true
  await wait(220)
  demo.layer.hidden = false
  demo.accessDialog.hidden = false
  await wait(420)

  await click(demo.accessSwitch)
  demo.accessSwitch.setAttribute("aria-checked", "true")
  toast("接口约定 已授权给 vulkara", 1600)
  await wait(420)
  await click(demo.closeAccess)
  demo.accessDialog.hidden = true
  demo.layer.hidden = true
  await wait(360)

  // 3. 添加资料：读取进度和文档状态。
  await click(find<HTMLElement>(demo.knowledge, '[data-hit="add-files"]'))
  demo.importBar.hidden = false
  demo.importing.hidden = false
  demo.importCount.textContent = "0 / 2"
  demo.tocEmpty.hidden = true
  demo.counts[0].textContent = "2"
  demo.counts[1].textContent = "0"
  demo.counts[2].textContent = "0"
  demo.toc.append(tocRows[0], tocRows[1])
  for (const row of tocRows) {
    setRow(row, "排队中", "busy", "pending")
  }
  await wait(360)
  demo.importCount.textContent = "1 / 2"
  setRow(tocRows[0], "解析中", "busy", "parsing")
  await wait(360)
  setRow(tocRows[0], "索引中", "busy", "indexing")
  setRow(tocRows[1], "解析中", "busy", "parsing")
  await wait(360)
  demo.importCount.textContent = "2 / 2"
  setRow(tocRows[0], "已就绪", "ready", "ready")
  setRow(tocRows[1], "索引中", "busy", "indexing")
  await wait(360)
  setRow(tocRows[1], "已就绪", "ready", "ready")
  demo.importBar.hidden = true
  demo.importing.hidden = true
  demo.tocStats.textContent = "2 个文件 · 10 个片段 · 10 条向量"
  demo.tocFoot.textContent = "显示 1–2 / 2"
  demo.counts[1].textContent = "2"
  demo.newCount.textContent = "2 个文件 · 10 个片段"
  demo.newTag.textContent = "02 · 接口约定"
  setShelfNote(demo, 2, 8, 42, 42)
  await wait(360)

  await click(tocRows[0])
  tocRows[0].setAttribute("aria-current", "true")
  demo.docEmpty.hidden = true
  demo.doc.hidden = false
  demo.docSpec.hidden = true
  await wait(620)

  // 4. 回到对话，提问并得到知识库检索回答。
  await click(demo.navChat)
  demo.knowledge.hidden = true
  demo.chat.hidden = false
  demo.navLibrary.classList.remove("is-active")
  demo.navChat.classList.add("is-active")
  await wait(360)

  const question2 = "上传接口对请求体大小和冲突状态码有什么约定？"
  await click(demo.wrap)
  for (const char of question2) {
    setComposer(demo, (demo.typed.textContent ?? "") + char)
    await wait(char === " " ? 22 : 42)
  }
  await wait(220)
  await click(demo.send)
  setComposer(demo, "")

  demo.turns[1].hidden = false
  demo.answers[0].hidden = true
  demo.statusMain.textContent = "2 轮 2 步 · 84.5 tok/s"
  demo.statusUsage.textContent = "2.2万 tok · 缓存命中 34%"
  demo.usageTokens.textContent = "2.2万"
  demo.usageCost.textContent = "CNY ¥0.0328"
  toBottom()
  await wait(340)
  demo.answers[0].hidden = false
  toBottom()
  await streamRich(demo.streams[0], [
    { text: "请求体上限 " },
    { code: "20 MB" },
    { text: "，超出时返回 " },
    { code: "413" },
    { text: "。分片上传用 " },
    { code: "x-upload-id" },
    { text: " 关联同一份上传，编号冲突时返回 " },
    { code: "409" },
    { text: "。两处约定在《接口约定》里都有记录。" },
  ])
  await wait(520)

  // 5. 打开右侧面板，在内置浏览器输入网址并加载页面。
  await click(find<HTMLElement>(demo.root, '[data-hit="layout-right"]'))
  demo.root.dataset.panel = "open"
  demo.review.setAttribute("aria-hidden", "false")
  await wait(560)

  await click(find<HTMLElement>(demo.root, '[data-hit="address"]'))
  demo.addressText.textContent = ""
  const url = "https://docs.vulkara.dev/upload"
  for (const char of url) {
    demo.addressText.textContent += char
    await wait(34)
  }
  await wait(280)
  demo.addressText.innerHTML = addressFinal
  demo.browserEmpty.hidden = true
  demo.browserPage.hidden = false
  await wait(760)

  // 6. 再次提问，助手访问网页后回答。
  const question3 = "浏览器里的上传文档和知识库里的约定一致吗？"
  await click(demo.wrap)
  for (const char of question3) {
    setComposer(demo, (demo.typed.textContent ?? "") + char)
    await wait(char === " " ? 22 : 42)
  }
  await wait(220)
  await click(demo.send)
  setComposer(demo, "")

  demo.turns[2].hidden = false
  demo.answers[1].hidden = true
  demo.statusMain.textContent = "3 轮 3 步 · 84.5 tok/s"
  demo.statusUsage.textContent = "3.4万 tok · 缓存命中 38%"
  demo.usageTokens.textContent = "3.4万"
  demo.usageCost.textContent = "CNY ¥0.0512"
  toBottom()
  await wait(340)
  demo.answers[1].hidden = false
  toBottom()
  await streamRich(demo.streams[1], [
    { text: "一致。浏览器页面和知识库文档都写明请求体上限 " },
    { code: "20 MB" },
    { text: "、分片上传使用 " },
    { code: "x-upload-id" },
    { text: "、冲突返回 " },
    { code: "409" },
    { text: "。" },
  ])
  await wait(700)
  demo.root.classList.remove("is-live")
}

start()
