import path from "node:path"
import { existsSync } from "node:fs"
import http from "node:http"
import { getCACertificates, setDefaultCACertificates } from "node:tls"
import { app } from "electron"
import { Effect, Path } from "effect"
import { REGISTRY_TOKEN, REGISTRY_URL } from "../constants"
import { DesktopPaths } from "../paths"
import { bundledEmbeddingEnv, embeddingTarget, FALLBACK_MODEL_FILE, MODEL_FILE, serverFileName } from "../service/embedding"
import { getUserShell, loadShellEnv } from "../service/shell-env"
import { pluginEnvironment } from "../service/plugin-environment"
import { registerRendererProtocol, setDockIcon, setProtocolReporter } from "../windows"
import { scoped } from "../native/logging"
import { applySpellcheck, spellcheckMenuItems } from "../native/spellcheck"

// electron-context-menu attaches to every existing and future window, so it can load once the first
// window is up instead of holding up startup with its dependency tree.
export const installContextMenu = Effect.gen(function* () {
  const { default: contextMenu } = yield* Effect.promise(() => import("electron-context-menu"))
  contextMenu({
    showSaveImageAs: true,
    showLookUpSelection: false,
    showSearchWithGoogle: false,
    append: (_actions, params) => (params.isEditable ? spellcheckMenuItems() : []),
  })
})

export const prepareApplicationEnvironment = Effect.gen(function* () {
  yield* loadSystemCertificates
  yield* loadProxyEnvironment
})

export const preferApplicationEnvironment = Effect.gen(function* () {
  const shell = process.platform === "win32" ? null : getUserShell()
  const shellEnv = shell ? yield* loadShellEnv(shell) : null
  // A packaged app reads beside the bundled CLI; a development run reads the repository's resources directory, so
  // `bun run dev:desktop` sees whatever `bun run sdk` last built.
  const resources = app.isPackaged ? process.resourcesPath : (yield* DesktopPaths.resolve).developmentResourcesRoot
  const plugin = pluginEnvironment({ resources, exists: existsSync })
  // A sandbox is a closed world: the developer's shell must not point it back at the real profile or ports
  // through an exported VULKARA_* or XDG_* variable. Everything else from the shell (PATH, proxies) still applies.
  const sandbox = process.env.VULKARA_DESKTOP_SANDBOX === "1"

  const inheritedEnv =
    shellEnv && sandbox
      ? Object.fromEntries(
          Object.entries(shellEnv).filter(([name]) => !name.startsWith("VULKARA_") && !name.startsWith("XDG_")),
        )
      : shellEnv

  yield* Effect.sync(() => {
    if (!sandbox && !shellEnv?.XDG_STATE_HOME) delete process.env.XDG_STATE_HOME

    // 插件 SDK 随应用发布，因为 `@vulkara/vkx` 不在 npm 上。侧车继承这个环境，
    // 插件作者按 creator 技能说明就能找到本机的 tarball。自身安装根始终优先于继承的 shell / 进程环境，
    // 否则多个 channel 并存时会拿到另一个 channel 的 SDK。
    const environment = {
      ...inheritedEnv,
      ...plugin,
      VULKARA_EXPERIMENTAL_ICON_DISCOVERY: "true",
      VULKARA_EXPERIMENTAL_FILEWATCHER: "true",
      VULKARA_CLIENT: "desktop",
    }

    // 自身安装没有 SDK 时也不能退回继承的值，否则会指向另一个 channel 的 SDK。
    if (plugin.VULKARA_SDK_ROOT === undefined) {
      delete environment.VULKARA_SDK_ROOT
      delete process.env.VULKARA_SDK_ROOT
    }

    // Built-in plugins live in the binary; their file assets (skills, Python scripts) ship beside it.
    const builtin = path.join(process.resourcesPath, "builtin")

    if (app.isPackaged && existsSync(builtin)) Object.assign(environment, { VULKARA_BUILTIN_ASSETS: builtin })

    Object.assign(process.env, environment)
  })

  // The store ships with the app. Assigned after the shell merge so a value from the user's shell still wins, and
  // before any sidecar spawn so the server inherits it.
  yield* Effect.sync(() => {
    process.env.VULKARA_REGISTRY_URL ??= REGISTRY_URL
    process.env.VULKARA_REGISTRY_TOKEN ??= REGISTRY_TOKEN
  })

  // After the shell env merge, so a user's own pairing survives; before any sidecar spawn, so the
  // inherited environment is already complete.
  const embedding = bundledEmbeddingEnv({
    platform: process.platform,
    cpu: process.arch,
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    exists: existsSync,
    env: process.env,
  })

  yield* Effect.sync(() => Object.assign(process.env, embedding))

  // A packaged installer that should carry the runtime but has neither a bundle nor an override is a
  // packaging fault. Leaving it silent is how an app runs with no vector channel and nobody notices.
  const target = embeddingTarget(process.platform, process.arch)

  const overridden =
    process.env.VULKARA_LLAMA_SERVER !== undefined ||
    process.env.VULKARA_EMBED_MODEL !== undefined ||
    process.env.VULKARA_EMBEDDING_URL !== undefined

  if (app.isPackaged && target !== undefined && !overridden && Object.keys(embedding).length === 0)
    yield* Effect.logError("embedding runtime is missing from the installer; the vector channel stays disabled", {
      target,
      server: path.join(process.resourcesPath, "embedding", target, serverFileName(process.platform)),
      models: [MODEL_FILE, FALLBACK_MODEL_FILE].map((name) => path.join(process.resourcesPath, "embedding", name)),
    })
})

export const prepareDesktop = Effect.gen(function* () {
  const path = yield* Path.Path
  const paths = yield* DesktopPaths.resolve

  if (app.isPackaged || process.env.VULKARA_DESKTOP_DISABLE_PROTOCOL_REGISTRATION !== "1")
    app.setAsDefaultProtocolClient("vulkara")
  const runFork = Effect.runForkWith(yield* Effect.context())
  setProtocolReporter((level, message, data) =>
    runFork(scoped("protocol", level === "error" ? Effect.logError(message, data) : Effect.logWarning(message, data))),
  )
  registerRendererProtocol(paths.rendererRoot)
  setDockIcon(path, paths)
  applySpellcheck()
})

export const loadProxyEnvironment = Effect.gen(function* () {
  yield* Effect.try(() => {
    ensureLoopbackNoProxy()
    // SAFETY: Electron 41.2 ships a Node with http.setGlobalProxyFromEnv, which the current @types/node lacks.
    const proxyAwareHttp = http as typeof http & { setGlobalProxyFromEnv(): void }
    proxyAwareHttp.setGlobalProxyFromEnv()
  }).pipe(Effect.catch((error) => Effect.logWarning("failed to load proxy environment", { error })))
})

const loadSystemCertificates = Effect.try({
  try: () => {
    setDefaultCACertificates([...new Set([...getCACertificates("default"), ...getCACertificates("system")])])
  },
  catch: (error) => error,
}).pipe(Effect.catch((error) => Effect.logWarning("failed to load system certificates", { error })))

// Bun reads lowercase `no_proxy` alone whenever it is set, so both spellings get the same merged list.
function ensureLoopbackNoProxy() {
  const noProxy = [
    ...new Set(
      [process.env.NO_PROXY, process.env.no_proxy, "127.0.0.1,localhost,::1"].flatMap((value) =>
        (value ?? "").split(",").flatMap((entry) => entry.trim() || []),
      ),
    ),
  ].join(",")

  process.env.NO_PROXY = noProxy
  process.env.no_proxy = noProxy
}
