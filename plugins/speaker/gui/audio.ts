/**
 * 麦克风采集：16kHz 单声道 float32，每 32ms（512 样本）回调一帧。
 *
 * 音频不落盘也不回放：worklet 只取输入并送出一帧帧 PCM，输出接零增益节点保证处理链活跃。
 */
export interface VoiceCapture {
  readonly analyser: AnalyserNode
  stop(): void
}

const WORKLET = `
class SpeakerCollector extends AudioWorkletProcessor {
  constructor() {
    super()
    this.frame = new Float32Array(512)
    this.offset = 0
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (channel) {
      for (let index = 0; index < channel.length; index++) {
        this.frame[this.offset++] = channel[index]
        if (this.offset === this.frame.length) {
          this.port.postMessage(this.frame.slice(0))
          this.offset = 0
        }
      }
    }
    return true
  }
}

registerProcessor("speaker-collector", SpeakerCollector)
`

export async function startCapture(onFrame: (frame: Float32Array) => void): Promise<VoiceCapture> {
  const media = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      sampleRate: 16000,
    },
  })

  let context: AudioContext | undefined
  let moduleURL: string | undefined
  try {
    context = new AudioContext({ sampleRate: 16000 })
    if (context.state === "suspended") await context.resume()

    const source = context.createMediaStreamSource(media)

    const analyser = context.createAnalyser()
    analyser.fftSize = 512
    analyser.smoothingTimeConstant = 0.6
    source.connect(analyser)
    const silent = context.createGain()
    silent.gain.value = 0
    analyser.connect(silent)
    silent.connect(context.destination)

    moduleURL = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }))
    await context.audioWorklet.addModule(moduleURL)

    const collector = new AudioWorkletNode(context, "speaker-collector", {
      channelCount: 1,
      channelCountMode: "explicit",
      numberOfInputs: 1,
      numberOfOutputs: 1,
    })
    collector.port.onmessage = (event: MessageEvent<Float32Array>) => {
      if (event.data instanceof Float32Array) onFrame(event.data)
    }

    const sink = context.createGain()
    sink.gain.value = 0
    source.connect(collector)
    collector.connect(sink)
    sink.connect(context.destination)

    let stopped = false
    const audioContext = context
    return {
      analyser,
      stop() {
        if (stopped) return
        stopped = true
        collector.port.onmessage = null
        try {
          source.disconnect()
          collector.disconnect()
          sink.disconnect()
          analyser.disconnect()
          silent.disconnect()
        } catch {
          // 已经断开的节点再次断开不影响收尾
        }
        for (const track of media.getTracks()) track.stop()
        void audioContext.close().catch(() => undefined)
        if (moduleURL) URL.revokeObjectURL(moduleURL)
      },
    }
  } catch (cause) {
    for (const track of media.getTracks()) track.stop()
    if (moduleURL) URL.revokeObjectURL(moduleURL)
    if (context) void context.close().catch(() => undefined)
    throw cause
  }
}
