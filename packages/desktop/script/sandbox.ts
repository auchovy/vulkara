import { randomBytes } from "node:crypto"
import { mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { main } from "./dev"

// A sandbox is a throwaway world, so several scenarios can run side by side and never touch the user's dev
// world: its own userData (which scopes Electron's single-instance lock), its own XDG roots (the service and
// its database never touch the real profile), its own home for `~/.vulkara` and `~/.distribution`, its own
// embedding port (a shared one would let several runs adopt each other's vector server), its own service
// port (a shared one would let `heldServicePid` stop another run's service as if it were a stray of its
// own), its own remote debugging port (the dev default 9222 is taken by the first window) and its own build
// directory (see VULKARA_DESKTOP_OUT_DIR in electron.vite.config.ts).
const id = `${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`

const build = join(import.meta.dirname, "..", `out-${id}`)

const root = join(tmpdir(), `vulkara-sandbox-${id}`)

// The app reads an existing `vulkara` directory as a profile that has been used. A sandbox starts used:
// onboarding is a flow to test on purpose, not a gate in front of every scenario. It is also where the
// isolated service writes its registration. The XDG roots and temp directory are created up front so
// tooling started before Electron (the bundler, build scripts) already sees a complete world.
const temporary = join(root, "tmp")

await Promise.all(
  ["data", "config", "cache", "state", "desktop/vulkara", "session", "tmp"].map((name) =>
    mkdir(join(root, name), { recursive: true }),
  ),
)

// Nothing inherited from the developer's shell may point the sandbox at the real profile: an exported
// VULKARA_CONFIG_DIR, VULKARA_DB or VULKARA_EMBEDDING_URL would make this world reuse the dev one.
for (const key of Object.keys(process.env)) if (key.startsWith("VULKARA_")) delete process.env[key]

// The launcher only needs a port nothing holds; the service binds it right after this returns. Bun reports
// the port only while the listener is open.
const ports = new Set<number>()

function freePort() {
  while (true) {
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(null) })
    const port = server.port

    server.stop(true)

    if (ports.has(port)) continue
    ports.add(port)

    return port
  }
}

// The bundle identity has to match the name: macOS reads the Dock and app-switcher label from `Info.plist`
// and ignores `app.setName()`. electron-vite launches the `main` field of package.json unless `ELECTRON_ENTRY`
// names the sandbox's own bundle.
Object.assign(process.env, {
  VULKARA_DESKTOP_APP_NAME: "Vulkara Sandbox",
  VULKARA_DESKTOP_APP_ID: "changhong.vulkara.desktop.sandbox",
  VULKARA_DESKTOP_TEST_ROOT: root,
  VULKARA_TEST_HOME: root,
  XDG_DATA_HOME: join(root, "data"),
  XDG_CONFIG_HOME: join(root, "config"),
  XDG_CACHE_HOME: join(root, "cache"),
  XDG_STATE_HOME: join(root, "state"),
  TMPDIR: temporary,
  TMP: temporary,
  TEMP: temporary,
  VULKARA_DESKTOP_ISOLATED_PORT: String(freePort()),
  VULKARA_DESKTOP_REMOTE_DEBUGGING_PORT: String(freePort()),
  VULKARA_EMBED_PORT: String(freePort()),
  VULKARA_DESKTOP_OUT_DIR: build,
  ELECTRON_ENTRY: join(build, "main", "index.js"),
  // A sandbox never registers itself as the system's `vulkara://` handler; that would steal links from dev.
  VULKARA_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: "1",
  // A sandbox is driven over CDP: it opens no detached DevTools window and its window stays in the
  // background while it keeps drawing when covered (see windows/index.ts and lifecycle/configure.ts).
  VULKARA_DESKTOP_SANDBOX: "1",
})

console.log(
  [
    `sandbox ${id}`,
    `  data    ${root}`,
    `  service ${process.env.VULKARA_DESKTOP_ISOLATED_PORT}`,
    `  embed   ${process.env.VULKARA_EMBED_PORT}`,
    `  cdp     http://127.0.0.1:${process.env.VULKARA_DESKTOP_REMOTE_DEBUGGING_PORT}`,
    `  build   ${build}`,
  ].join("\n"),
)

await main()

