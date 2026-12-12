import { randomBytes } from "node:crypto"
import { mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { main } from "./dev"

// A sandbox is a throwaway world, so several scenarios can run side by side: its own userData (which scopes
// Electron's single-instance lock), its own XDG roots (the service and its database never touch the real
// profile), its own service port (a shared one would let `heldServicePid` stop another run's service as if
// it were a stray of its own), its own remote debugging port (the dev default 9222 is taken by the first
// window) and its own build directory (see VULKARA_DESKTOP_OUT_DIR in electron.vite.config.ts).
const id = `${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`

const build = join(import.meta.dirname, "..", `out-${id}`)

const root = join(tmpdir(), `vulkara-sandbox-${id}`)

// The app reads an existing `vulkara` directory as a profile that has been used. A sandbox starts used:
// onboarding is a flow to test on purpose, not a gate in front of every scenario. It is also where the
// isolated service writes its registration.
await mkdir(join(root, "desktop", "vulkara"), { recursive: true })

// The bundle identity has to match the name: macOS reads the Dock and app-switcher label from `Info.plist`
// and ignores `app.setName()`. electron-vite launches the `main` field of package.json unless `ELECTRON_ENTRY`
// names the sandbox's own bundle.
Object.assign(process.env, {
  VULKARA_DESKTOP_APP_NAME: "Vulkara Sandbox",
  VULKARA_DESKTOP_APP_ID: "changhong.vulkara.desktop.sandbox",
  VULKARA_DESKTOP_TEST_ROOT: root,
  VULKARA_DESKTOP_ISOLATED_PORT: String(freePort()),
  VULKARA_DESKTOP_REMOTE_DEBUGGING_PORT: String(freePort()),
  VULKARA_DESKTOP_OUT_DIR: build,
  ELECTRON_ENTRY: join(build, "main", "index.js"),
  // A sandbox is driven over CDP: it keeps its window in front and keeps drawing while something covers
  // it, and it opens no detached DevTools window — that window would hide the page from a driver and
  // stall every animation it waits on.
  VULKARA_DESKTOP_SANDBOX: "1",
})

console.log(
  [
    `sandbox ${id}`,
    `  data    ${root}`,
    `  service ${process.env.VULKARA_DESKTOP_ISOLATED_PORT}`,
    `  cdp     http://127.0.0.1:${process.env.VULKARA_DESKTOP_REMOTE_DEBUGGING_PORT}`,
    `  build   ${build}`,
  ].join("\n"),
)

await main()

// The launcher only needs a port nothing holds; the service binds it right after this returns. Bun reports
// the port only while the listener is open.
function freePort() {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(null) })
  const port = server.port

  server.stop(true)

  return port
}
