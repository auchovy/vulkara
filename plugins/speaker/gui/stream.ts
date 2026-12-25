/**
 * 输入框溶解后浮出的竖条声波。
 *
 * 每 30ms 从实时麦克风采一个音量样本插到左端，整条波形从左向右滚动、右侧渐隐；
 * 说话时竖条随音节起伏，安静时保留一层低底噪，不会塌成一条直线。
 * 颜色跟随宿主的正文色：深色主题是浅灰，浅色主题是深灰。
 */
export type StreamStage = "listening" | "recognizing"

export interface StreamView {
  setStage(stage: StreamStage): void
  setText(text: string, replay?: boolean): void
  dispose(): void
}

const SAMPLE_EVERY = 0.03
const BAR_WIDTH = 3
const BAR_GAP = 4
const BAR_PITCH = BAR_WIDTH + BAR_GAP
const MAX_BAR_RATIO = 0.7
const HALO = 0.11
/** 进入时波形振幅渐起的时长。 */
const ENTER_MS = 460

interface Sample {
  level: number
  jitter: number
}

export function createStreamView(stage: HTMLElement, analyser: AnalyserNode): StreamView {
  const canvas = stage.querySelector<HTMLCanvasElement>(".speaker-canvas")
  const textEl = stage.querySelector<HTMLElement>(".speaker-text")
  const context = canvas?.getContext("2d") ?? undefined
  if (!canvas || !context || !textEl) {
    return {
      setStage() {},
      setText() {},
      dispose() {},
    }
  }

  // 等待连接期间外部会直接写占位文案；视图接管后先清掉，否则不属于字符渲染的文本会一直残留。
  textEl.textContent = ""
  textEl.dataset.empty = "true"

  const wave = new Uint8Array(analyser.fftSize)
  let width = 0
  let height = 0
  let tone = ""
  let frame = 0
  let disposed = false
  let stageName: StreamStage = "listening"
  let samples: Sample[] = []
  let speech = 0
  let lastSampleAt = 0
  let rendered: string[] = []
  let chars: HTMLSpanElement[] = []
  const liveStart = performance.now()

  const maxSamples = () => Math.max(8, Math.ceil(width / BAR_PITCH) + 3)

  const fillSamples = () => {
    samples = Array.from({ length: maxSamples() }, () => ({
      level: 0.05 + Math.random() * 0.06,
      jitter: 0.86 + Math.random() * 0.28,
    }))
  }

  const resize = () => {
    const rect = canvas.getBoundingClientRect()
    if (rect.width < 8 || rect.height < 8) {
      width = 0
      height = 0
      return
    }
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    width = rect.width
    height = rect.height
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    context.setTransform(dpr, 0, 0, dpr, 0, 0)
    if (samples.length === 0) fillSamples()
  }

  const observer = new ResizeObserver(resize)
  observer.observe(canvas)
  resize()

  // 主题切换后正文色会变，清掉缓存让下一帧重新读取。
  const toneObserver = new MutationObserver(() => {
    tone = ""
  })
  toneObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-color-scheme", "data-theme", "class", "style"],
  })

  const draw = (now: number) => {
    if (disposed) return
    frame = requestAnimationFrame(draw)
    const time = now / 1000
    if (width === 0 || height === 0) {
      lastSampleAt = time
      return
    }

    if (!tone) {
      const computed = getComputedStyle(canvas).color
      if (computed) tone = computed
    }

    analyser.getByteTimeDomainData(wave)
    let sum = 0
    for (let index = 0; index < wave.length; index++) {
      const value = ((wave[index] ?? 128) - 128) / 128
      sum += value * value
    }
    const rms = Math.sqrt(sum / wave.length)
    const target = Math.min(1, rms * 7)
    // 起音快、回落慢：说话时跳得利落，停下后余韵缓缓退去。
    speech += (target - speech) * (target > speech ? 0.55 : 0.12)
    const idle = 0.045 + 0.045 * (0.5 + 0.5 * Math.sin(time * 2.1))
    const sampleLevel = Math.max(speech, idle)

    // 每 30ms 采样一次当前音量，新样本插在最左边，旧样本向右推进。
    if (lastSampleAt === 0) lastSampleAt = time
    let guard = 0
    while (time - lastSampleAt >= SAMPLE_EVERY && guard++ < 12) {
      lastSampleAt += SAMPLE_EVERY
      samples.unshift({ level: sampleLevel, jitter: 0.86 + Math.random() * 0.28 })
      if (samples.length > maxSamples()) samples.length = maxSamples()
    }
    const progress = Math.min(1, Math.max(0, (time - lastSampleAt) / SAMPLE_EVERY))

    const enter = Math.min(1, Math.max(0, (now - liveStart) / ENTER_MS))
    const entryEase = 1 - Math.pow(1 - enter, 3)
    const centerY = height * 0.5
    const maxHeight = Math.max(8, height * MAX_BAR_RATIO)

    context.clearRect(0, 0, width, height)
    context.fillStyle = tone || "#f5f5f5"

    for (let index = 0; index < samples.length; index++) {
      const sample = samples[index]!
      const x = (index + progress) * BAR_PITCH
      if (x < -BAR_WIDTH || x > width) continue

      const level = Math.min(1, sample.level * sample.jitter)
      const barHeight = (2 + Math.pow(level, 0.82) * maxHeight) * entryEase
      const fadeRight = Math.min(1, Math.max(0, (width - x - BAR_WIDTH) / 88))
      const fadeLeft = index === 0 ? Math.max(0, progress) : 1
      const alpha = (0.15 + level * 0.85) * fadeRight * fadeLeft
      if (alpha <= 0.004) continue

      const top = centerY - barHeight / 2
      if (level > 0.45) {
        // 高峰的短条带一点柔光，保持参考图那种“亮起来的柱子”质感。
        context.globalAlpha = alpha * HALO
        context.beginPath()
        context.roundRect(x - 1.5, top - 1.5, BAR_WIDTH + 3, barHeight + 3, (BAR_WIDTH + 3) / 2)
        context.fill()
      }
      context.globalAlpha = alpha
      context.beginPath()
      context.roundRect(x, top, BAR_WIDTH, barHeight, BAR_WIDTH / 2)
      context.fill()
    }
    context.globalAlpha = 1
  }

  frame = requestAnimationFrame(draw)

  /** 两次渲染的公共前缀长度：按码点比较，避免把代理对拆成两个半字符。 */
  const sharedPrefix = (a: readonly string[], b: readonly string[]) => {
    const max = Math.min(a.length, b.length)
    let index = 0
    while (index < max && a[index] === b[index]) index += 1
    return index
  }

  /**
   * 逐字渲染：保留公共前缀，公共前缀之后新增或改写的字符全部重建并播放飞入。
   * 识别结果改写前缀、换到下一句或最终修正传 replay 时，新出现的文字都会重新飞入。
   */
  const renderText = (value: string, replay: boolean) => {
    const next = Array.from(value)
    if (!replay && next.length === rendered.length && next.every((char, index) => char === rendered[index])) return
    textEl.dataset.empty = value ? "false" : "true"
    if (next.length === 0) {
      rendered = []
      textEl.textContent = ""
      chars = []
      return
    }
    const common = replay ? 0 : sharedPrefix(rendered, next)
    rendered = next
    while (chars.length > common) chars.pop()?.remove()
    for (let index = common; index < next.length; index++) {
      const char = next[index] === " " ? "\u00A0" : next[index]!
      const created = document.createElement("span")
      created.className = "speaker-char"
      created.style.animationDelay = `${Math.min(index - common, 6) * 16}ms`
      created.textContent = char
      textEl.append(created)
      chars.push(created)
    }
  }

  return {
    setStage(next) {
      stageName = next
      stage.dataset.stage = next
    },
    setText(text, replay = false) {
      renderText(text.trim() || (stageName === "recognizing" ? "正在识别…" : ""), replay)
    },
    dispose() {
      disposed = true
      cancelAnimationFrame(frame)
      observer.disconnect()
      toneObserver.disconnect()
    },
  }
}
