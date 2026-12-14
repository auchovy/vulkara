const message = "把上传改成流式，顺手核对知识库里的接口约定。"

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

type Stage = {
  root: HTMLElement
  typed: HTMLElement
  send: HTMLElement
  cursor: SVGElement
  ripple: HTMLElement
}

function query(): Stage | null {
  const root = document.querySelector<HTMLElement>("[data-demo]")
  if (!root) return null
  const typed = root.querySelector<HTMLElement>("[data-typed]")
  const send = root.querySelector<HTMLElement>("[data-send]")
  const cursor = root.querySelector<SVGElement>("[data-cursor]")
  const ripple = root.querySelector<HTMLElement>("[data-ripple]")
  if (!typed || !send || !cursor || !ripple) return null
  return { root, typed, send, cursor, ripple }
}

// 滚到窗口才演一次；演完停在结果上，不循环。
function start(stage: Stage) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    for (const step of stage.root.querySelectorAll<HTMLElement>("[data-step]")) {
      step.classList.add("is-on", "is-done")
    }
    stage.root.classList.add("is-sent", "is-done")
    return
  }

  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      observer.disconnect()
      void play(stage)
    },
    { threshold: 0.35 },
  )
  observer.observe(stage.root)
}

async function play({ root, typed, send, cursor, ripple }: Stage) {
  await wait(420)

  root.classList.add("is-typed")
  for (const char of message) {
    typed.textContent += char
    await wait(char === " " ? 22 : 42)
  }

  await wait(240)
  await approach(root, send, cursor)
  await press(root, send, ripple)
  root.classList.add("is-clicked")

  typed.textContent = ""
  root.classList.remove("is-typed")
  root.classList.add("is-sent")

  await wait(340)
  root.classList.add("is-working")

  // 工具一条条跑，跑完再开始流式输出。
  for (const step of root.querySelectorAll<HTMLElement>("[data-step]")) {
    step.classList.add("is-on")
    await wait(280)
    step.classList.add("is-done")
    await wait(100)
  }

  const answer = root.querySelector<HTMLElement>("[data-answer]")
  if (answer) {
    const reply = answer.textContent ?? ""
    answer.textContent = ""
    root.classList.add("is-streaming")
    for (const char of reply) {
      answer.textContent += char
      await wait(18)
    }
  }

  root.classList.remove("is-streaming")
  root.classList.add("is-done")
}

// 指针只负责发送那一下：从按钮左下淡入，短距离移上去，点完就退场。
async function approach(root: HTMLElement, send: HTMLElement, cursor: SVGElement) {
  const app = root.getBoundingClientRect()
  const box = send.getBoundingClientRect()
  const to = {
    x: box.left - app.left + box.width / 2 - 2,
    y: box.top - app.top + box.height / 2 - 1,
  }
  const from = { x: to.x - 44, y: to.y + 26 }

  cursor.style.transform = `translate(${from.x}px, ${from.y}px)`
  root.classList.add("is-live")
  await wait(160)

  await cursor.animate(
    [
      { transform: `translate(${from.x}px, ${from.y}px)` },
      { transform: `translate(${to.x}px, ${to.y}px)` },
    ],
    { duration: 380, easing: "cubic-bezier(.4,.1,.2,1)", fill: "forwards" },
  ).finished
}

async function press(root: HTMLElement, send: HTMLElement, ripple: HTMLElement) {
  const app = root.getBoundingClientRect()
  const box = send.getBoundingClientRect()
  ripple.style.left = `${box.left - app.left + box.width / 2}px`
  ripple.style.top = `${box.top - app.top + box.height / 2}px`

  ripple.animate(
    [
      { opacity: 0.9, transform: "scale(0.35)" },
      { opacity: 0, transform: "scale(2.6)" },
    ],
    { duration: 520, easing: "cubic-bezier(.2,.7,.2,1)" },
  )

  await send.animate(
    [{ transform: "scale(1)" }, { transform: "scale(0.82)" }, { transform: "scale(1)" }],
    { duration: 260, easing: "ease-out" },
  ).finished
}

const demo = query()
if (demo) start(demo)
