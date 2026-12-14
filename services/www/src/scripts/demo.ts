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
    turns: [1, 2].map((n) => find<HTMLElement>(root, `[data-turn="${n}"]`)),
    answers: [2].map((n) => find<HTMLElement>(root, `[data-turn="${n}"] .answer`)),
    streams: [2].map((n) => find<HTMLElement>(root, `[data-stream="${n}"]`)),
    statusMain: find<HTMLElement>(root, "[data-status-main]"),
    statusUsage: find<HTMLElement>(root, "[data-status-usage]"),
    usageTokens: find<HTMLElement>(root, "[data-usage-tokens]"),
    usageCost: find<HTMLElement>(root, "[data-usage-cost]"),
    toggles: [...root.querySelectorAll<HTMLElement>("[data-sidebar-toggle]")],
    back: find<HTMLButtonElement>(root, '[data-hit="back"]'),
    title: find<HTMLElement>(root, ".tb-title"),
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
    docFile: find<HTMLElement>(root, "[data-doc-file]"),
    docFolio: find<HTMLElement>(root, "[data-doc-folio]"),
    docFolioFoot: find<HTMLElement>(root, "[data-doc-folio-foot]"),
    layer: find<HTMLElement>(root, "[data-dialog-layer]"),
    newDialog: find<HTMLElement>(root, '[data-dialog="new-library"]'),
    accessDialog: find<HTMLElement>(root, '[data-dialog="access"]'),
    nameInput: find<HTMLInputElement>(root, '[data-hit="name-input"]'),
    createButton: find<HTMLButtonElement>(root, '[data-hit="create-library"]'),
    accessSwitch: find<HTMLElement>(root, '[data-hit="access-switch"]'),
    closeAccess: find<HTMLElement>(root, '[data-hit="close-access"]'),
    toast: find<HTMLElement>(root, "[data-toast]"),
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

function setSidebar(demo: Demo, collapsed: boolean) {
  demo.root.dataset.sidebar = collapsed ? "collapsed" : "expanded"
  for (const toggle of demo.toggles) toggle.setAttribute("aria-expanded", String(!collapsed))
}

function setBack(demo: Demo, enabled: boolean) {
  demo.back.disabled = !enabled
  demo.back.toggleAttribute("data-disabled", !enabled)
}

function setView(demo: Demo, view: "chat" | "knowledge") {
  const knowledge = view === "knowledge"
  demo.root.dataset.view = view
  demo.chat.hidden = knowledge
  demo.knowledge.hidden = !knowledge
  demo.navLibrary.classList.toggle("is-active", knowledge)
  demo.navChat.classList.toggle("is-active", !knowledge)
  demo.title.textContent = knowledge ? "知识库" : "流式上传改造"
  setBack(demo, knowledge)
}

function reset(demo: Demo, tocRows: HTMLElement[]) {
  const { root } = demo
  root.classList.remove("is-live")
  root.classList.remove("is-finished")
  setSidebar(demo, false)
  setView(demo, "chat")

  demo.turns[0].hidden = false
  demo.turns[1].hidden = true
  demo.answers[0].hidden = true
  demo.streams[0].innerHTML = ""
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
  demo.docFile.textContent = "接口约定"
  demo.docFolio.textContent = ""
  demo.docFolioFoot.textContent = ""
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

  // 布局切换后手动失效缓存；同一阶段里多个目标复用已测的 rect，避免逐帧触发布局计算。
  let appBox = demo.root.getBoundingClientRect()
  let boxes = new WeakMap<HTMLElement, DOMRect>()
  const invalidate = () => {
    appBox = demo.root.getBoundingClientRect()
    boxes = new WeakMap()
  }
  const boxOf = (target: HTMLElement) => {
    let box = boxes.get(target)
    if (!box) {
      box = target.getBoundingClientRect()
      boxes.set(target, box)
    }
    return box
  }

  const toBottom = () => {
    demo.scroll.scrollTop = demo.scroll.scrollHeight
  }

  const moveTo = async (target: HTMLElement, duration = 420) => {
    const box = boxOf(target)
    const to = {
      x: box.left - appBox.left + box.width / 2,
      y: box.top - appBox.top + box.height / 2,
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
    let pending = 0
    for (const segment of segments) {
      const piece = "code" in segment ? document.createElement("code") : paragraph
      if (piece !== paragraph) paragraph.append(piece)
      active = piece
      for (const char of segmentText(segment)) {
        active.textContent = (active.textContent ?? "") + char
        pending++
        if (pending >= 14) {
          pending = 0
          toBottom()
        }
        await wait(15)
      }
      toBottom()
    }
    toBottom()
  }

  await wait(620)

  // 1. 点击侧栏「知识库」进入书架；知识库页面铺满窗口，隐藏侧栏与会话视图条。
  await click(demo.navLibrary)
  setView(demo, "knowledge")
  invalidate()
  await wait(480)

  // 2. 新建知识库。
  await click(find<HTMLElement>(demo.knowledge, '[data-hit="new-library"]'))
  demo.layer.hidden = false
  demo.newDialog.hidden = false
  invalidate()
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
  invalidate()
  await wait(220)
  demo.layer.hidden = false
  demo.accessDialog.hidden = false
  invalidate()
  await wait(420)

  await click(demo.accessSwitch)
  demo.accessSwitch.setAttribute("aria-checked", "true")
  toast("接口约定 已授权给 vulkara", 1600)
  await wait(420)
  await click(demo.closeAccess)
  demo.accessDialog.hidden = true
  demo.layer.hidden = true
  invalidate()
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
  demo.docFile.textContent = "upload-api.md"
  demo.docFolio.textContent = "1"
  demo.docFolioFoot.textContent = "1"
  await wait(620)

  // 4. 回到对话：侧栏展开后自动折叠到 0，标题栏按钮同步，对话区占满全宽。
  await click(demo.back)
  setView(demo, "chat")
  invalidate()
  await wait(520)
  setSidebar(demo, true)
  invalidate()
  await wait(340)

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
  await wait(560)
  demo.root.classList.add("is-finished")
  demo.root.classList.remove("is-live")
}

start()
