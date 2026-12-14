type Segment = { text: string } | { code: string }

type Scene = "knowledge" | "memory" | "diff" | "terminal"

type View = "chat" | "knowledge" | "memory" | "diff" | "terminal"

type Motion = ReturnType<typeof createMotion>

const abort = () => new DOMException("演示已切换", "AbortError")

const wait = (signal: AbortSignal, ms: number) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(abort())
      return
    }

    let timer = 0
    const onAbort = () => {
      window.clearTimeout(timer)
      reject(abort())
    }

    timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    signal.addEventListener("abort", onAbort, { once: true })
  })

const settle = (signal: AbortSignal, animation: Animation) =>
  new Promise<void>((resolve, reject) => {
    let done = false

    const finish = (error?: unknown) => {
      if (done) return
      done = true
      signal.removeEventListener("abort", onAbort)
      if (error === undefined) resolve()
      else reject(error)
    }

    const onAbort = () => {
      animation.cancel()
      finish(abort())
    }

    if (signal.aborted) {
      onAbort()
      return
    }

    animation.finished.then(() => finish()).catch(() => finish(abort()))
    signal.addEventListener("abort", onAbort, { once: true })
  })

function find<T extends Element>(root: ParentNode, selector: string): T {
  const el = root.querySelector<T>(selector)
  if (!el) throw new Error(`演示缺少节点：${selector}`)
  return el
}

const segmentText = (segment: Segment) => ("text" in segment ? segment.text : segment.code)

function query() {
  const root = document.querySelector<HTMLElement>("[data-demo]")
  if (!root) return null
  const surface = root.closest<HTMLElement>(".window") ?? root
  const typed = find<HTMLElement>(root, "[data-typed]")
  const wrap = find<HTMLElement>(root, "[data-typed-wrap]")
  const send = find<HTMLElement>(root, '[data-hit="send"]')
  const cursor = find<SVGElement>(root, "[data-cursor]")
  const ripple = find<HTMLElement>(root, "[data-ripple]")
  return {
    root,
    sceneButtons: [...surface.querySelectorAll<HTMLButtonElement>("[data-scene]")],
    typed,
    wrap,
    send,
    cursor,
    ripple,
    work: find<HTMLElement>(root, ".work"),
    composer: find<HTMLElement>(root, "[data-composer]"),
    scroll: find<HTMLElement>(root, "[data-scroll]"),
    chat: find<HTMLElement>(root, '[data-screen="chat"]'),
    knowledge: find<HTMLElement>(root, '[data-screen="knowledge"]'),
    memory: find<HTMLElement>(root, '[data-screen="memory"]'),
    memScroll: find<HTMLElement>(root, ".mem-scroll"),
    panel: find<HTMLElement>(root, '[data-screen="panel"]'),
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
    memAdd: find<HTMLElement>(root, '[data-hit="mem-add"]'),
    memLayer: find<HTMLElement>(root, "[data-mem-layer]"),
    memInput: find<HTMLTextAreaElement>(root, '[data-hit="mem-input"]'),
    memSave: find<HTMLButtonElement>(root, '[data-hit="mem-save"]'),
    memNew: find<HTMLElement>(root, "[data-mem-new]"),
    memNewText: find<HTMLElement>(root, "[data-mem-new-text]"),
    memGlobalCount: find<HTMLElement>(root, "[data-mem-global-count]"),
    memProjectCount: find<HTMLElement>(root, "[data-mem-project-count]"),
    memSummary: find<HTMLElement>(root, "[data-mem-summary]"),
    paneTabs: [...root.querySelectorAll<HTMLElement>("[data-pane-tab]")],
    paneTabReview: find<HTMLElement>(root, '[data-pane-tab="review"]'),
    paneTabBrowser: find<HTMLElement>(root, '[data-pane-tab="browser"]'),
    paneTabTerminal: find<HTMLElement>(root, '[data-pane-tab="terminal"]'),
    paneViews: [...root.querySelectorAll<HTMLElement>("[data-pane]")],
    diffFiles: [...root.querySelectorAll<HTMLElement>("[data-file]")],
    diffViews: [...root.querySelectorAll<HTMLElement>("[data-diff-file]")],
    diffName: find<HTMLElement>(root, "[data-diff-name]"),
    diffMeta: find<HTMLElement>(root, "[data-diff-meta]"),
    termCmd: find<HTMLElement>(root, "[data-term-cmd]"),
    termOut: find<HTMLElement>(root, "[data-term-out]"),
    termSession: find<HTMLElement>(root, ".term-session"),
    toast: find<HTMLElement>(root, "[data-toast]"),
  }
}

type Demo = NonNullable<ReturnType<typeof query>>

let toastTimer: number | undefined

function showToast(demo: Demo, text: string, ms = 2000) {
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

function hideToast(demo: Demo) {
  window.clearTimeout(toastTimer)
  demo.toast.hidden = true
  demo.toast.dataset.show = "false"
  demo.toast.textContent = ""
}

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

function setView(demo: Demo, view: View) {
  const knowledge = view === "knowledge"
  const memory = view === "memory"
  const split = view === "diff" || view === "terminal"
  demo.root.dataset.view = view
  demo.chat.hidden = knowledge || memory
  demo.knowledge.hidden = !knowledge
  demo.memory.hidden = !memory
  demo.panel.hidden = !split
  demo.navLibrary.classList.toggle("is-active", knowledge)
  demo.navChat.classList.toggle("is-active", !knowledge && !memory)
  demo.title.textContent = knowledge ? "知识库" : memory ? "记忆" : "流式上传改造"
  setBack(demo, knowledge || memory)
}

function markScene(demo: Demo, scene: Scene) {
  for (const button of demo.sceneButtons) {
    const active = button.dataset.scene === scene
    button.classList.toggle("is-active", active)
    button.setAttribute("aria-pressed", String(active))
  }
}

function setPane(demo: Demo, pane: "review" | "browser" | "terminal") {
  for (const tab of demo.paneTabs) tab.classList.toggle("is-active", tab.dataset.paneTab === pane)
  for (const view of demo.paneViews) view.hidden = view.dataset.pane !== pane
}

function setDiffFile(demo: Demo, file: "upload" | "test") {
  const test = file === "test"
  for (const row of demo.diffFiles) row.classList.toggle("is-active", row.dataset.file === file)
  for (const view of demo.diffViews) view.hidden = view.dataset.diffFile !== file
  demo.diffName.textContent = test ? "src/upload.test.ts" : "src/upload.ts"
  demo.diffMeta.textContent = test ? "+18 −2" : "+12 −4"
}

function clearCursor(demo: Demo) {
  for (const node of [demo.cursor, demo.ripple]) {
    for (const animation of node.getAnimations()) animation.cancel()
  }
  demo.cursor.style.transform = "translate(-40px, -32px)"
  demo.ripple.style.left = "0px"
  demo.ripple.style.top = "0px"
  for (const hover of demo.root.querySelectorAll(".demo-hover")) hover.classList.remove("demo-hover")
}

function reset(demo: Demo, tocRows: HTMLElement[]) {
  const { root } = demo
  root.classList.remove("is-live")
  root.classList.remove("is-finished")
  clearCursor(demo)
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

  demo.memLayer.hidden = true
  demo.memNew.hidden = true
  demo.memNew.classList.remove("is-new")
  demo.memNewText.textContent = "回复先给结论，需要时再展开细节。"
  demo.memInput.value = ""
  demo.memSave.disabled = true
  demo.memGlobalCount.textContent = "3"
  demo.memProjectCount.textContent = "2"
  demo.memSummary.textContent = "5 条记忆 · 上次更新：2 分钟前"
  demo.memScroll.scrollTop = 0

  setPane(demo, "review")
  setDiffFile(demo, "upload")
  demo.termCmd.textContent = ""
  demo.termOut.replaceChildren()
  demo.termSession.scrollTop = 0

  hideToast(demo)
}

function createMotion(demo: Demo, signal: AbortSignal) {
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

  const pause = (ms: number) => wait(signal, Math.round(ms * 1.55))

  const moveTo = async (target: HTMLElement, duration = 700) => {
    const box = boxOf(target)
    const to = {
      x: box.left - appBox.left + box.width / 2,
      y: box.top - appBox.top + box.height / 2,
    }
    const from = { x: to.x - 58, y: to.y + 34 }
    demo.root.classList.add("is-live")
    demo.cursor.style.transform = `translate(${from.x - 4}px, ${from.y - 2}px)`
    const animation = demo.cursor.animate(
      [
        { transform: `translate(${from.x - 4}px, ${from.y - 2}px)` },
        { transform: `translate(${to.x - 4}px, ${to.y - 2}px)` },
      ],
      { duration, easing: "cubic-bezier(.4,.1,.2,1)", fill: "forwards" },
    )
    await settle(signal, animation)
    demo.cursor.style.transform = `translate(${to.x - 4}px, ${to.y - 2}px)`
    return to
  }

  const click = async (target: HTMLElement) => {
    const point = await moveTo(target)
    target.classList.add("demo-hover")
    await wait(signal, 170)
    demo.ripple.style.left = `${point.x}px`
    demo.ripple.style.top = `${point.y}px`
    demo.ripple.animate(
      [
        { opacity: 0.9, transform: "scale(0.35)" },
        { opacity: 0, transform: "scale(2.6)" },
      ],
      { duration: 620, easing: "cubic-bezier(.2,.7,.2,1)" },
    )
    await settle(
      signal,
      target.animate([{ transform: "scale(1)" }, { transform: "scale(0.94)" }, { transform: "scale(1)" }], {
        duration: 340,
        easing: "ease-out",
      }),
    )
    target.classList.remove("demo-hover")
    await wait(signal, 140)
  }

  return { invalidate, pause, moveTo, click, wait: (ms: number) => wait(signal, ms) }
}

const terminalLines: { text: string; tone?: string }[] = [
  { text: "bun test v1.2.15", tone: "dim" },
  { text: "src/upload.test.ts:", tone: "file" },
  { text: "✓ 分片上传保留编号与序号 [1.20ms]", tone: "pass" },
  { text: "✓ 超过 20 MB 返回 413 [0.55ms]", tone: "pass" },
  { text: "✓ 编号冲突返回 409 [0.48ms]", tone: "pass" },
  { text: "✓ 流式读取请求体 [0.91ms]", tone: "pass" },
  { text: "✓ 失败分片按序号重试 [1.03ms]", tone: "pass" },
  { text: "✓ 合并已到达的分片 [0.62ms]", tone: "pass" },
  { text: " " },
  { text: "12 pass", tone: "pass" },
  { text: "0 fail", tone: "fail" },
  { text: "18 expect() calls · Ran 12 tests across 1 file. [42.00ms]", tone: "metrics" },
]

function appendTerminalLine(demo: Demo, line: { text: string; tone?: string }) {
  const node = document.createElement("div")
  node.className = line.tone ? `term-line term-${line.tone}` : "term-line"
  node.textContent = line.text
  demo.termOut.append(node)
  demo.termSession.scrollTop = demo.termSession.scrollHeight
}

async function streamRich(demo: Demo, motion: Motion, container: HTMLElement, segments: Segment[]) {
  const paragraph = document.createElement("p")
  container.replaceChildren(paragraph)
  let active: HTMLElement | null = null
  let pending = 0
  const toBottom = () => {
    demo.scroll.scrollTop = demo.scroll.scrollHeight
  }

  for (const segment of segments) {
    const piece = "code" in segment ? document.createElement("code") : paragraph
    if (piece !== paragraph) paragraph.append(piece)
    active = piece
    for (const char of segmentText(segment)) {
      active.textContent = (active.textContent ?? "") + char
      pending++
      if (pending >= 10) {
        pending = 0
        toBottom()
      }
      await motion.wait(24)
    }
    toBottom()
  }
  toBottom()
}

async function playKnowledge(demo: Demo, motion: Motion, auto: boolean, tocRows: HTMLElement[]) {
  const toBottom = () => {
    demo.scroll.scrollTop = demo.scroll.scrollHeight
  }

  // 首屏停在初始画面上，足够看清窗口再开始操作。
  await motion.wait(auto ? 2600 : 900)

  // 1. 点击侧栏「知识库」进入书架；知识库页面铺满窗口，隐藏侧栏与会话视图条。
  await motion.click(demo.navLibrary)
  setView(demo, "knowledge")
  motion.invalidate()
  await motion.pause(480)

  // 2. 新建知识库。
  await motion.click(find<HTMLElement>(demo.knowledge, '[data-hit="new-library"]'))
  demo.layer.hidden = false
  demo.newDialog.hidden = false
  motion.invalidate()
  await motion.pause(420)

  await motion.click(demo.nameInput)
  demo.nameInput.value = ""
  for (const char of "接口约定") {
    demo.nameInput.value += char
    await motion.wait(104)
  }
  demo.createButton.disabled = false
  await motion.wait(280)
  await motion.click(demo.createButton)

  demo.newDialog.hidden = true
  demo.layer.hidden = true
  demo.newCard.hidden = false
  demo.newTag.textContent = "02"
  demo.newCount.textContent = "0 个文件 · 0 个片段"
  setShelfNote(demo, 2, 6, 32, 32)
  showToast(demo, "已新建知识库 接口约定")
  await motion.pause(300)

  // 打开新书并弹出项目授权。
  demo.reader.hidden = false
  demo.reader.dataset.state = "open"
  demo.tocEmpty.hidden = false
  demo.docEmpty.hidden = false
  demo.doc.hidden = true
  demo.docSpec.hidden = true
  motion.invalidate()
  await motion.pause(260)
  demo.layer.hidden = false
  demo.accessDialog.hidden = false
  motion.invalidate()
  await motion.pause(480)

  await motion.click(demo.accessSwitch)
  demo.accessSwitch.setAttribute("aria-checked", "true")
  showToast(demo, "接口约定 已授权给 vulkara", 1900)
  await motion.pause(460)
  await motion.click(demo.closeAccess)
  demo.accessDialog.hidden = true
  demo.layer.hidden = true
  motion.invalidate()
  await motion.pause(400)

  // 3. 添加资料：读取进度和文档状态。
  await motion.click(find<HTMLElement>(demo.knowledge, '[data-hit="add-files"]'))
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
  await motion.pause(420)
  demo.importCount.textContent = "1 / 2"
  setRow(tocRows[0], "解析中", "busy", "parsing")
  await motion.pause(460)
  setRow(tocRows[0], "索引中", "busy", "indexing")
  setRow(tocRows[1], "解析中", "busy", "parsing")
  await motion.pause(460)
  demo.importCount.textContent = "2 / 2"
  setRow(tocRows[0], "已就绪", "ready", "ready")
  setRow(tocRows[1], "索引中", "busy", "indexing")
  await motion.pause(460)
  setRow(tocRows[1], "已就绪", "ready", "ready")
  demo.importBar.hidden = true
  demo.importing.hidden = true
  demo.tocStats.textContent = "2 个文件 · 10 个片段 · 10 条向量"
  demo.tocFoot.textContent = "显示 1–2 / 2"
  demo.counts[1].textContent = "2"
  demo.newCount.textContent = "2 个文件 · 10 个片段"
  demo.newTag.textContent = "02 · 接口约定"
  setShelfNote(demo, 2, 8, 42, 42)
  await motion.pause(420)

  await motion.click(tocRows[0])
  tocRows[0].setAttribute("aria-current", "true")
  demo.docEmpty.hidden = true
  demo.doc.hidden = false
  demo.docSpec.hidden = true
  demo.docFile.textContent = "upload-api.md"
  demo.docFolio.textContent = "1"
  demo.docFolioFoot.textContent = "1"
  await motion.pause(780)

  // 4. 回到对话：保持折叠，不先展开侧栏，标题栏按钮同步，对话区占满全宽。
  await motion.click(demo.back)
  setSidebar(demo, true)
  setView(demo, "chat")
  motion.invalidate()
  await motion.pause(400)

  const question = "上传接口对请求体大小和冲突状态码有什么约定？"
  await motion.click(demo.wrap)
  for (const char of question) {
    setComposer(demo, (demo.typed.textContent ?? "") + char)
    await motion.wait(char === " " ? 34 : 58)
  }
  await motion.wait(300)
  await motion.click(demo.send)
  setComposer(demo, "")

  demo.turns[1].hidden = false
  demo.answers[0].hidden = true
  demo.statusMain.textContent = "2 轮 2 步 · 84.5 tok/s"
  demo.statusUsage.textContent = "2.2万 tok · 缓存命中 34%"
  demo.usageTokens.textContent = "2.2万"
  demo.usageCost.textContent = "CNY ¥0.0328"
  toBottom()
  await motion.pause(400)
  demo.answers[0].hidden = false
  toBottom()
  await streamRich(demo, motion, demo.streams[0], [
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
  await motion.pause(780)
  finish(demo)
}

async function playMemory(demo: Demo, motion: Motion) {
  await motion.wait(1000)

  await motion.click(demo.memAdd)
  demo.memLayer.hidden = false
  demo.memInput.value = ""
  demo.memSave.disabled = true
  motion.invalidate()
  await motion.pause(460)

  await motion.click(demo.memInput)
  const text = "回复先给结论，需要时再展开细节。"
  for (const char of text) {
    demo.memInput.value += char
    demo.memSave.disabled = demo.memInput.value.trim().length === 0
    await motion.wait(char === "，" ? 38 : 56)
  }
  await motion.pause(380)
  demo.memSave.disabled = false
  await motion.click(demo.memSave)

  demo.memLayer.hidden = true
  demo.memNew.hidden = false
  demo.memNewText.textContent = text
  demo.memGlobalCount.textContent = "4"
  demo.memSummary.textContent = "6 条记忆 · 上次更新：刚刚"
  showToast(demo, "已保存记忆", 2100)
  motion.invalidate()
  await motion.pause(760)
  demo.memNew.classList.add("is-new")
  await motion.pause(1000)
  finish(demo)
}

async function playDiff(demo: Demo, motion: Motion) {
  await motion.wait(1000)

  await motion.click(demo.diffFiles[1])
  setDiffFile(demo, "test")
  motion.invalidate()
  await motion.pause(1000)

  await motion.click(demo.diffFiles[0])
  setDiffFile(demo, "upload")
  motion.invalidate()
  await motion.pause(900)
  finish(demo)
}

async function playTerminal(demo: Demo, motion: Motion) {
  await motion.wait(1200)

  await motion.click(demo.paneTabTerminal)
  setPane(demo, "terminal")
  motion.invalidate()
  await motion.pause(560)

  await motion.click(demo.termSession)
  const command = "bun test src/upload"
  for (const char of command) {
    demo.termCmd.textContent += char
    await motion.wait(char === " " ? 42 : 58)
  }
  await motion.pause(360)

  for (const line of terminalLines) {
    appendTerminalLine(demo, line)
    await motion.pause(130)
  }
  await motion.pause(900)
  finish(demo)
}

function finish(demo: Demo) {
  demo.root.classList.add("is-finished")
  demo.root.classList.remove("is-live")
}

function applyScene(demo: Demo, scene: Scene) {
  if (scene === "knowledge") {
    setSidebar(demo, false)
    setView(demo, "chat")
    return
  }

  if (scene === "memory") {
    setSidebar(demo, false)
    setView(demo, "memory")
    return
  }

  setSidebar(demo, true)
  setView(demo, scene)
  setPane(demo, scene === "diff" ? "review" : "browser")
  if (scene === "diff") setDiffFile(demo, "upload")
}

function applyStatic(demo: Demo, scene: Scene) {
  if (scene === "knowledge") {
    setSidebar(demo, true)
    setView(demo, "chat")
    demo.turns[0].hidden = false
    demo.turns[1].hidden = false
    return
  }

  setSidebar(demo, true)

  if (scene === "memory") {
    setView(demo, "memory")
    return
  }

  setView(demo, scene)
  demo.turns[1].hidden = true
  if (scene === "diff") {
    setPane(demo, "review")
    setDiffFile(demo, "upload")
    return
  }
  setPane(demo, "terminal")
}

function boot() {
  const demo = query()
  if (!demo) return

  const tocRows = [...demo.toc.querySelectorAll<HTMLElement>(".kb-toc-item")]
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches
  let observer: IntersectionObserver | undefined
  let controller: AbortController | undefined

  const runScene = (scene: Scene, auto: boolean) => {
    observer?.disconnect()
    observer = undefined
    controller?.abort()

    const next = new AbortController()
    controller = next
    markScene(demo, scene)
    reset(demo, tocRows)
    applyScene(demo, scene)

    const motion = createMotion(demo, next.signal)
    const play =
      scene === "knowledge"
        ? playKnowledge(demo, motion, auto, tocRows)
        : scene === "memory"
          ? playMemory(demo, motion)
          : scene === "diff"
            ? playDiff(demo, motion)
            : playTerminal(demo, motion)

    void play
      .catch(() => undefined)
      .finally(() => {
        if (controller === next) controller = undefined
      })
  }

  const select = (scene: Scene) => {
    observer?.disconnect()
    observer = undefined
    if (reduced) {
      markScene(demo, scene)
      applyStatic(demo, scene)
      return
    }
    runScene(scene, false)
  }

  for (const button of demo.sceneButtons) {
    button.addEventListener("click", () => {
      const scene = button.dataset.scene as Scene | undefined
      if (scene) select(scene)
    })
  }

  if (reduced) {
    applyStatic(demo, "knowledge")
    return
  }

  reset(demo, tocRows)
  applyScene(demo, "knowledge")
  markScene(demo, "knowledge")

  if (!("IntersectionObserver" in window)) {
    runScene("knowledge", true)
    return
  }

  observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      observer?.disconnect()
      observer = undefined
      runScene("knowledge", true)
    },
    { threshold: 0.2 },
  )
  observer.observe(demo.root)
}

function start() {
  const root = document.querySelector<HTMLElement>("[data-demo]")
  if (!root) return
  if (matchMedia("(prefers-reduced-motion: reduce)").matches || !("IntersectionObserver" in window)) {
    boot()
    return
  }

  // 首次加载只挂一个观察器，窗口接近视口时才查询节点、重置演示状态。
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      observer.disconnect()
      boot()
    },
    { rootMargin: "400px 0px", threshold: 0 },
  )
  observer.observe(root)
}

start()
