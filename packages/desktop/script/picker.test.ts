import { expect, test } from "bun:test"
import { loadConfigFromFile, RendererConfigFactory } from "electron-vite"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { createServer } from "vite"
import { pickerPlugin } from "./picker"

test.each([true, false])(
  "serves browser-loadable picker scripts with bundled dev = %s",
  async (bundledDev) => {
    const loaded = await loadConfigFromFile(
      { command: "serve", mode: "development" },
      fileURLToPath(new URL("../electron.vite.config.ts", import.meta.url)),
    )

    if (!loaded.config.renderer) throw new Error("Missing renderer configuration")

    const config = await new RendererConfigFactory(
      loaded.config.renderer,
      { configFile: false, mode: "development" },
      { root: fileURLToPath(new URL("..", import.meta.url)) },
    ).build()

    const server = await createServer({
      ...config,
      configFile: false,
      root: fileURLToPath(new URL("./fixtures/picker", import.meta.url)),
      build: {
        ...config.build,
        rolldownOptions: { input: { main: fileURLToPath(new URL("./fixtures/picker/index.html", import.meta.url)) } },
      },
      experimental: { bundledDev },
      server: { host: "127.0.0.1", port: 0 },
      logLevel: "silent",
    })

    await server.listen()
    const url = server.resolvedUrls?.local[0]

    if (!url) throw new Error("Missing fixture server URL")

    const socket = bundledDev
      ? new WebSocket(`${url.replace("http:", "ws:")}?token=${server.config.webSocketToken}`, "vite-hmr")
      : undefined

    try {
      if (socket && !server.environments.client.bundledDev?.hasBuildOutput) {
        await new Promise<void>((resolve, reject) => {
          socket.addEventListener("error", reject, { once: true })
          socket.addEventListener("message", (event) => {
            const message: { type: string } = JSON.parse(String(event.data))

            if (message.type === "full-reload") resolve()
          })
        })
      }

      for (const path of ["/", "/index.html", "/server/example/session/example", "/new-session?draftId=example"]) {
        const html = await fetch(new URL(path, url)).then((response) => response.text())
        const sources = [...html.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)].map((match) => match[1])

        const scripts = await Promise.all(
          sources.map((source) => fetch(new URL(source, url)).then((response) => response.text())),
        )

        expect(scripts.length).toBeGreaterThan(0)

        const joined = [html, ...scripts].join("\n")

        // Bundled dev inlines the client into the page bundle, unbundled dev loads the URL, so the
        // picker has to be present either way and no virtual module may reach the browser.
        expect(joined).toContain("data-vulkara-picker-source")
        expect(joined).not.toMatch(/\bimport(?:\s*\(\s*|\s*)["']virtual:/)
      }

      const direct = await fetch(new URL("/__vite_vulkara_picker_client.js", url))

      if (!direct.ok) throw new Error("The picker client is missing")

      expect(direct.headers.get("content-type")).toContain("text/javascript")

      const client = await direct.text()

      expect(client).toContain("data-vulkara-picker-source")
      expect(client).toContain("navigator.clipboard.writeText")
      expect(client).toContain('event.code === "KeyK"')
      // The picker copies a source marker and nothing else, so the client must never reach the network.
      expect(client).not.toContain("fetch(")
      new Bun.Transpiler({ loader: "js" }).transformSync(client)
    } finally {
      socket?.close()
      await server.close()
    }
  },
  30_000,
)

test("tags jsx elements with their source path and line", () => {
  const plugin = pickerPlugin()

  plugin.configResolved({ root: fileURLToPath(new URL("./fixtures/picker", import.meta.url)) })

  const file = fileURLToPath(new URL("./fixtures/picker/Widget.tsx", import.meta.url))
  const output = plugin.transform(readFileSync(file, "utf8"), file)

  // The picker copies exactly this marker, so the path must be repo-relative and the line must be the
  // line of the opening tag.
  expect(output?.code).toContain('data-vulkara-picker-source="packages/desktop/script/fixtures/picker/Widget.tsx:3"')
  expect(output?.code).toContain('data-vulkara-picker-source="packages/desktop/script/fixtures/picker/Widget.tsx:5"')
  expect(plugin.transform("<div />", "/example/node_modules/pkg/Widget.tsx")).toBeUndefined()
})
