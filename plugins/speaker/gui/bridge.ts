import type { MainContext } from "@vulkara/vkx/gui/main"
import { spawn, type ChildProcess } from "node:child_process"
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs"
import { copyFile, mkdir } from "node:fs/promises"
import { homedir } from "node:os"
import { createServer } from "node:net"
import { dirname, join } from "node:path"
import { SpeakerBridge } from "./ipc.js"
import type { SpeakerStatus } from "./ipc.js"

const READY = /READY\s+(\S+)/

const MODEL_FILES = ["model.int8.onnx", "tokens.txt", "silero_vad.onnx"]

/** 模型目录带插件版本号：不同版本和不同插件之间互不覆盖。 */
function modelName(script: string): string {
  const manifest = JSON.parse(readFileSync(join(dirname(script), "..", "METAINF"), "utf8")) as { version?: unknown }
  if (typeof manifest.version !== "string") throw new Error("插件 METAINF 缺少 version")
  return `spk-sensevoice-small-v${manifest.version}`
}

/** 首次加载时把随包分发的模型复制到用户模型目录；已存在且大小一致的文件跳过。 */
async function prepareModels(source: string, target: string): Promise<void> {
  if (!existsSync(source)) return
  await mkdir(target, { recursive: true })
  for (const name of MODEL_FILES) {
    const from = join(source, name)
    if (!existsSync(from)) throw new Error(`随包模型缺少 ${name}`)
    const to = join(target, name)
    if (existsSync(to) && statSync(to).size === statSync(from).size) continue
    await copyFile(from, to)
  }
}

function resolvePython(): string {
  const explicit = process.env.SPEAKER_PYTHON
  if (explicit) return explicit
  const venv = join(homedir(), ".vulkara", "speaker", ".venv", process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? "python.exe" : "python")
  return existsSync(venv) ? venv : process.platform === "win32" ? "python" : "python3"
}

/**
 * 安装后的插件根是 `~/.vulkara/vkx/<id>`；开发时从仓库根运行则回退到工作区路径。
 *
 * 不能用 `__dirname`：GUI 以 CJS 打包后由宿主 `new Function` 执行，Bun 会在构建时把它静态内联成构建机的绝对路径。
 */
function resolveBridge(): string | undefined {
  const configured = process.env.SPEAKER_BRIDGE
  const candidates = [
    ...(configured ? [configured] : []),
    join(homedir(), ".vulkara", "vkx", "speaker", "bridge", "server.py"),
    join(process.cwd(), "plugins", "speaker", "bridge", "server.py"),
  ]
  return candidates.find((path) => existsSync(path))
}

/** script.py 的版本指纹：插件重载后脚本变化时据此重启桥接，保证最新阈值生效。 */
function scriptStamp(script: string | undefined): string | undefined {
  if (!script) return undefined
  try {
    const stat = statSync(script)
    return `${script}|${stat.mtimeMs}|${stat.size}`
  } catch {
    return undefined
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      const port = typeof address === "object" && address !== null ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

function describe(cause: unknown): string {
  if (cause instanceof Error) return cause.message
  return String(cause)
}

/**
 * 主进程半：按需拉起常驻 Python 转写服务，并把 WS 端点经 Ipc 推给窗口。
 *
 * 模型随包分发，首次加载时复制到用户模型目录（`SPEAKER_MODEL_DIR`，默认 `~/.vulkara/models/spk-sensevoice-small-v<插件版本>`）；
 * 服务启动时预热模型，所以用户点麦克风时不用再等加载。
 */
export function provideSpeakerBridge(ctx: MainContext) {
  let status: SpeakerStatus = { phase: "starting" }
  let child: ChildProcess | undefined
  let launching: Promise<SpeakerStatus> | undefined
  let runningStamp: string | undefined
  let alive = true

  const update = (next: SpeakerStatus) => {
    status = next
    provider.changed()
  }

  const logFile = join(homedir(), ".vulkara", "speaker-usage.log")

  const provider = ctx.provide(SpeakerBridge, {
    state: () => status,
    ensure: () => ensure(),
    restart: async () => {
      kill()
      runningStamp = undefined
      return ensure()
    },
    log: (entry) => {
      try {
        mkdirSync(dirname(logFile), { recursive: true })
        appendFileSync(logFile, `${JSON.stringify(entry)}\n`)
      } catch (cause) {
        ctx.log.write("warn", "speaker usage log failed", { error: describe(cause) })
      }
      return entry
    },
  })

  function kill() {
    const proc = child
    child = undefined
    if (!proc || proc.exitCode !== null) return
    proc.kill()
  }

  function ensure(): Promise<SpeakerStatus> {
    const script = resolveBridge()
    // 脚本没变化才复用已就绪的服务；插件重载更新了 server.py 就重启，避免旧进程继续用旧阈值。
    if (status.phase === "ready" && status.url && scriptStamp(script) === runningStamp) return Promise.resolve(status)
    if (launching) return launching
    launching = launch(script).finally(() => {
      launching = undefined
    })
    return launching
  }

  async function launch(script: string | undefined): Promise<SpeakerStatus> {
    kill()
    runningStamp = undefined
    update({ phase: "starting" })

    if (!script) {
      update({ phase: "failed", error: "找不到语音桥接脚本 bridge/server.py" })
      return status
    }
    runningStamp = scriptStamp(script)

    let port: number
    try {
      port = await freePort()
    } catch (cause) {
      update({ phase: "failed", error: `无法分配端口：${describe(cause)}` })
      return status
    }

    const name = modelName(script)
    const modelDir = process.env.SPEAKER_MODEL_DIR || join(homedir(), ".vulkara", "models", name)
    try {
      await prepareModels(join(dirname(script), "..", "models", name), modelDir)
    } catch (cause) {
      update({ phase: "failed", error: `语音模型准备失败：${describe(cause)}` })
      return status
    }
    const language = process.env.SPEAKER_LANGUAGE || "zh"
    const args = [
      "-u",
      script,
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--model-dir",
      modelDir,
      "--language",
      language,
    ]

    let proc: ChildProcess
    try {
      proc = spawn(resolvePython(), args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] })
    } catch (cause) {
      update({ phase: "failed", error: `无法启动 Python：${describe(cause)}` })
      return status
    }
    child = proc

    return new Promise<SpeakerStatus>((resolve) => {
      let settled = false
      let stderr = ""
      const timer = setTimeout(() => {
        settle(undefined, new Error("语音模型启动超时（45 秒）"))
      }, 45_000)

      const settle = (url: string | undefined, failure?: Error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (failure) {
          if (child === proc) kill()
          update({ phase: "failed", error: failure.message })
        } else {
          update({ phase: "ready", url })
        }
        resolve(status)
      }

      proc.stdout?.on("data", (chunk: Buffer) => {
        const match = READY.exec(chunk.toString())
        if (match?.[1]) settle(match[1].replace("http://", "ws://"))
      })

      proc.stderr?.on("data", (chunk: Buffer) => {
        const text = chunk.toString()
        stderr = (stderr + text).slice(-2000)
        ctx.log.write("warn", "speaker bridge stderr", { text })
      })

      proc.once("error", (error) => settle(undefined, new Error(`无法启动 Python：${error.message}`)))

      proc.once("exit", (code) => {
        if (child === proc) child = undefined
        const reason = stderr.trim().split(/\r?\n/).filter(Boolean).pop() ?? `语音服务退出（${code ?? "?"}）`
        if (!settled) {
          settle(undefined, new Error(reason))
          return
        }
        if (alive) {
          update({ phase: "failed", error: reason })
          child = undefined
        }
      })
    })
  }

  ctx.onCleanup(() => {
    alive = false
    kill()
    provider.dispose()
  })

  // 插件加载即预热模型，用户第一次点麦克风时只等连接。
  void ensure().catch((cause) => ctx.log.write("warn", "speaker bridge preheat failed", { error: describe(cause) }))

  return provider
}
