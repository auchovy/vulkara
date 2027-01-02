import type { Plugin } from "vite"

// Vite's bundled dev has no hook for its first-paint document: until the initial bundle lands it answers every
// HTML document request with a plain "Bundling in progress" page. The middleware that serves it is registered
// after every configureServer hook, so a post hook here runs in front of it and only has to answer while the
// bundle is missing; once it has output, the request falls through to Vite and the real app index.html.
//
// The page follows the scheme the app already stores (`vulkara-color-scheme`) the same way the real index.html
// does, so a light-mode window never flashes dark while it compiles.
const FALLBACK_PAGE = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Vulkara · 正在编译</title>
    <script>
      (function () {
        var scheme = localStorage.getItem("vulkara-color-scheme") || "system"
        var isDark = scheme === "dark" || (scheme === "system" && matchMedia("(prefers-color-scheme: dark)").matches)
        document.documentElement.dataset.colorScheme = isDark ? "dark" : "light"
      })()
    </script>
    <style>
      :root {
        --page-bg: #f7f7f8;
        --text-color: #1d1d1f;
        --muted-color: rgba(29, 29, 32, 0.5);
        --hairline: rgba(29, 29, 32, 0.08);
        --accent: #c2791c;
        --accent-glow: rgba(194, 121, 28, 0.35);
        --orbit: rgba(29, 29, 32, 0.55);
      }

      :root[data-color-scheme="dark"] {
        --page-bg: #0b0c0e;
        --text-color: #e8e9ec;
        --muted-color: rgba(232, 233, 236, 0.5);
        --hairline: rgba(232, 233, 236, 0.08);
        --accent: #e8a23b;
        --accent-glow: rgba(232, 162, 59, 0.55);
        --orbit: rgba(232, 233, 236, 0.7);
      }

      * {
        box-sizing: border-box;
      }

      html,
      body {
        block-size: 100%;
        margin: 0;
      }

      body {
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
        background: var(--page-bg);
        color: var(--text-color);
        font-family: "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif;
      }

      main {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 28px;
        padding: 48px;
        text-align: center;
      }

      .stage {
        position: relative;
        display: flex;
        align-items: center;
        justify-content: center;
        block-size: 176px;
        inline-size: 176px;
      }

      .ring {
        position: absolute;
        inset: 0;
        border-radius: 50%;
        border: 1px solid var(--hairline);
      }

      .ring::after {
        content: "";
        position: absolute;
        inset: -1px;
        border-radius: 50%;
        border: 1px solid transparent;
        border-block-start-color: var(--accent);
        filter: drop-shadow(0 0 12px var(--accent-glow));
        animation: orbit 2.4s cubic-bezier(0.65, 0, 0.35, 1) infinite;
      }

      .ring:nth-child(2) {
        inset: 18px;
      }

      .ring:nth-child(2)::after {
        border-block-start-color: var(--orbit);
        animation-duration: 1.6s;
        animation-direction: reverse;
      }

      .ring:nth-child(3) {
        inset: 36px;
      }

      .ring:nth-child(3)::after {
        border-block-start-color: var(--accent);
        animation-duration: 3.2s;
      }

      .spark {
        inline-size: 10px;
        block-size: 10px;
        border-radius: 50%;
        background: var(--accent);
        box-shadow:
          0 0 0 6px var(--accent-glow),
          0 0 32px var(--accent-glow);
        animation: pulse 1.8s ease-in-out infinite;
      }

      .orbit-dot {
        position: absolute;
        inset-block-start: 50%;
        inset-inline-start: 50%;
        inline-size: 6px;
        block-size: 6px;
        margin: -3px;
        border-radius: 50%;
        background: var(--text-color);
        animation: spin 3.6s linear infinite;
      }

      .orbit-dot:nth-of-type(2) {
        inline-size: 4px;
        block-size: 4px;
        margin: -2px;
        opacity: 0.45;
        animation-duration: 5.2s;
        animation-direction: reverse;
      }

      h1 {
        margin: 0;
        font-size: 20px;
        font-weight: 500;
        letter-spacing: 0.04em;
      }

      p {
        margin: 0;
        max-inline-size: 26ch;
        color: var(--muted-color);
        font-size: 13px;
        line-height: 22px;
      }

      .bar {
        inline-size: 220px;
        block-size: 2px;
        overflow: hidden;
        border-radius: 2px;
        background: var(--hairline);
      }

      .bar::after {
        content: "";
        display: block;
        inline-size: 40%;
        block-size: 100%;
        border-radius: inherit;
        background: linear-gradient(90deg, transparent, var(--accent));
        animation: slide 1.8s cubic-bezier(0.45, 0, 0.25, 1) infinite;
      }

      @keyframes orbit {
        to {
          transform: rotate(360deg);
        }
      }

      @keyframes spin {
        from {
          transform: rotate(0deg) translateX(60px);
        }
        to {
          transform: rotate(360deg) translateX(60px);
        }
      }

      @keyframes pulse {
        0%,
        100% {
          transform: scale(1);
          opacity: 1;
        }
        50% {
          transform: scale(0.72);
          opacity: 0.55;
        }
      }

      @keyframes slide {
        from {
          transform: translateX(-100%);
        }
        to {
          transform: translateX(350%);
        }
      }

      @media (prefers-reduced-motion: reduce) {
        .ring::after,
        .spark,
        .orbit-dot,
        .bar::after {
          animation: none;
        }
      }
    </style>
  </head>
  <body>
    <main>
      <div class="stage" aria-hidden="true">
        <span class="ring"></span>
        <span class="ring"></span>
        <span class="ring"></span>
        <span class="orbit-dot"></span>
        <span class="orbit-dot"></span>
        <span class="spark"></span>
      </div>
      <h1>编译这份代码，值得它认真一点。</h1>
      <p>第一次打包会慢一些 —— 它在把所有模块拆散、重组、压进浏览器能读的形状。</p>
      <div class="bar" aria-hidden="true"></div>
    </main>
  </body>
</html>
`

// SAFETY: `bundledDev` is Vite's internal BundledDev instance; the public type does not expose `hasBuildOutput`.
interface BundledDevProbe {
  hasBuildOutput?: boolean
}

export function bundlingFallback(): Plugin {
  return {
    name: "vulkara-desktop:bundling-fallback",
    apply: "serve",
    configureServer(server) {
      const bundledDev = server.environments.client?.bundledDev

      if (!bundledDev) return

      const candidate: unknown = bundledDev
      // SAFETY: Vite's BundledDev instance keeps hasBuildOutput internally even though its public type omits it.
      const probe = candidate as BundledDevProbe

      // A post hook runs after Vite's own middlewares, i.e. right before its indexHtmlMiddleware serves the
      // fallback. Answering here only while the initial bundle is missing leaves the real document untouched.
      return () => {
        server.middlewares.use((req, res, next) => {
          if (probe.hasBuildOutput) return next()

          if (req.method !== "GET") return next()

          const pathname = new URL(req.url ?? "/", "http://vite.local").pathname

          if (pathname !== "/" && !pathname.endsWith(".html")) return next()

          const accept = req.headers.accept ?? ""

          // Vite answers a document navigation, which browsers announce with `text/html`; a fetch for the bare
          // document without that header is not a page and keeps its normal 404 path.
          if (!accept.includes("text/html")) return next()

          res.statusCode = 200
          res.setHeader("Content-Type", "text/html; charset=utf-8")
          res.setHeader("Cache-Control", "no-store")
          // PMT [270102]: 用小窗可识别的结构化响应头标记打包占位页，避免依赖页面文案。
          res.setHeader("X-Vulkara-Bundling", "1")
          res.end(FALLBACK_PAGE)
        })
      }
    },
  }
}
