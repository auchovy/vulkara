/**
 * 输入框溶解后浮出的声波。
 *
 * 每 30ms 从实时麦克风采一个音量样本插到左端，作为振幅包络驱动几条相位错开的正弦流线：
 * 整条波从左向右流动、两端渐隐；说话时随音节涌起，安静时保留一层低底噪，不会塌成直线。
 * 颜色跟随宿主的正文色：深色主题是浅灰，浅色主题是深灰。
 */
export type StreamStage = "listening" | "recognizing"

export interface StreamView {
  setStage(stage: StreamStage): void
  setText(text: string, replay?: boolean): void
  dispose(): void
}

const SAMPLE_EVERY = 0.03
/** 相邻样本在画布上占据的水平距离，同时决定整条波形的流动速度。 */
const SAMPLE_PITCH = 7
/** 路径采样步长，越小曲线越顺滑。 */
const STEP = 2
const MAX_AMP_RATIO = 0.34
const FADE_RIGHT = 88
/** 进入时波形振幅渐起的时长。 */
const ENTER_MS = 460

interface Flow {
  readonly weight: number
  readonly freq: number
  readonly speed: number
  readonly phase: number
}

interface Wave extends Flow {
  readonly width: number
  readonly alpha: number
}

/** 三条描边流线：频率、方向与相位错开，叠出流体的层次。 */
const WAVES: readonly Wave[] = [
  { weight: 1, freq: 0.043, speed: -2.2, phase: 0.4, width: 2, alpha: 0.9 },
  { weight: 0.66, freq: 0.03, speed: 1.5, phase: 2.1, width: 1.3, alpha: 0.4 },
  { weight: 0.42, freq: 0.061, speed: -1.4, phase: 3.7, width: 1, alpha: 0.22 },
]

/** 流体丝带：两条相位错开的同频曲线围成的扭转带。 */
const RIBBON: Flow & { readonly shift: number } = { weight: 0.82, freq: 0.04, speed: -2.2, phase: 0.7, shift: 0.85 }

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
  let samples: number[] = []
  let speech = 0
  let lastSampleAt = 0
  let rendered: string[] = []
  let chars: HTMLSpanElement[] = []
  const liveStart = performance.now()

  const maxSamples = () => Math.max(8, Math.ceil(width / SAMPLE_PITCH) + 3)

  const fillSamples = () => {
    samples = Array.from({ length: maxSamples() }, () => 0.05 + Math.random() * 0.06)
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
      samples.unshift(sampleLevel)
      if (samples.length > maxSamples()) samples.length = maxSamples()
    }
    const progress = Math.min(1, Math.max(0, (time - lastSampleAt) / SAMPLE_EVERY))

    const enter = Math.min(1, Math.max(0, (now - liveStart) / ENTER_MS))
    const entryEase = 1 - Math.pow(1 - enter, 3)
    const centerY = height * 0.5
    const maxAmp = Math.max(8, height * MAX_AMP_RATIO)

    /** 画布 x 处插值出的瞬时音量；样本越靠左对应的时刻越新。 */
    const envelopeAt = (x: number) => {
      if (samples.length === 0) return 0
      const position = Math.max(0, x / SAMPLE_PITCH - progress)
      const index = Math.min(samples.length - 1, Math.floor(position))
      const next = Math.min(samples.length - 1, index + 1)
      const blend = Math.min(1, position - index)
      return samples[index]! * (1 - blend) + samples[next]! * blend
    }

    const yAt = (flow: Flow, shift: number, x: number) => {
      const theta = x * flow.freq + time * flow.speed + flow.phase + shift
      return (
        centerY +
        maxAmp * entryEase * flow.weight * envelopeAt(x) *
          (0.67 * Math.sin(theta) + 0.33 * Math.sin(theta * 2.17 + flow.phase))
      )
    }

    const steps = Math.max(1, Math.ceil(width / STEP))
    const trace = (flow: Flow, shift = 0, reverse = false, move = true) => {
      for (let step = 0; step <= steps; step++) {
        const x = Math.min(width, (reverse ? steps - step : step) * STEP)
        const y = yAt(flow, shift, x)
        if (step === 0 && move) context.moveTo(x, y)
        else context.lineTo(x, y)
      }
    }

    context.clearRect(0, 0, width, height)
    const ink = tone || "#f5f5f5"
    context.lineCap = "round"
    context.lineJoin = "round"

    // 先铺一条淡色的扭转丝带，再叠三条方向、相位各异的流线。
    context.beginPath()
    trace(RIBBON, 0)
    trace(RIBBON, RIBBON.shift, true, false)
    context.closePath()
    context.fillStyle = ink
    context.globalAlpha = 0.13
    context.fill()

    context.strokeStyle = ink
    for (const layer of WAVES) {
      context.beginPath()
      trace(layer)
      context.globalAlpha = layer.alpha * 0.28
      context.lineWidth = layer.width + 5
      context.stroke()
      context.globalAlpha = layer.alpha
      context.lineWidth = layer.width
      context.stroke()
    }

    // 两端渐隐：左端从麦克风旁淡入，右端让流走的波形散开。
    const left = Math.min(18, width * 0.15)
    const right = Math.min(FADE_RIGHT, width * 0.35)
    const fade = context.createLinearGradient(0, 0, width, 0)
    fade.addColorStop(0, "rgba(0, 0, 0, 1)")
    fade.addColorStop(left / width, "rgba(0, 0, 0, 0)")
    fade.addColorStop(1 - right / width, "rgba(0, 0, 0, 0)")
    fade.addColorStop(1, "rgba(0, 0, 0, 1)")
    context.globalCompositeOperation = "destination-out"
    context.globalAlpha = 1
    context.fillStyle = fade
    context.fillRect(0, 0, width, height)
    context.globalCompositeOperation = "source-over"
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
