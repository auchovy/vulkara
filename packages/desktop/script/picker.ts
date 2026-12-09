import MagicString from "magic-string"
import { existsSync } from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"
import { parseSync, Visitor, type ViteDevServer } from "vite"

const attribute = "data-vulkara-picker-source"

const clientPath = "/__vite_vulkara_picker_client.js"

// Bundled dev resolves the injected HTML script as a module, so the client also exists as a virtual
// module; the URL itself is served by middleware for unbundled dev.
const virtualClient = "virtual:vulkara-picker/client"

/**
 * A development-only element picker: press Cmd/Ctrl+Shift+K, hover any component, and copy the
 * selected element's source path and line to the clipboard.
 *
 * Every lowercase JSX element is tagged with its source path and line, so the client never needs the
 * dev service. The upstream OpenCode picker this replaced created agent sessions from a floating
 * card; this fork only ever copied the source marker, so the card, its endpoint and its session
 * bookkeeping are gone and nothing here talks to the network.
 */
export function pickerPlugin() {
  let workspaceRoot = ""

  return {
    name: "vulkara-picker",
    apply: "serve" as const,
    enforce: "pre" as const,
    configResolved(config: { root: string }) {
      workspaceRoot = gitRoot(config.root)
    },
    resolveId(id: string) {
      if (id === clientPath || id === virtualClient) return virtualClient
    },
    load(id: string) {
      if (id === virtualClient) return client()
    },
    configureServer(server: ViteDevServer) {
      server.middlewares.use(clientPath, (_request, response) => {
        response.setHeader("content-type", "text/javascript")
        response.setHeader("cache-control", "no-store")
        response.end(client())
      })
    },
    transformIndexHtml: {
      order: "pre" as const,
      handler() {
        // A real URL stays loadable if bundled dev leaves the HTML import unbundled.
        return [{ tag: "script", attrs: { type: "module", src: clientPath }, injectTo: "body" as const }]
      },
    },
    // The package upstream tagged elements through a Babel parse and print of every component, a
    // second Babel pass on top of Solid's. Inserting the attribute where Oxc finds each element gives
    // the same tags at about a quarter of the cost, which the first renderer bundle waits on.
    transform(code: string, id: string) {
      const file = id.split("?", 1)[0]

      if (!/\.[jt]sx$/.test(file) || file.includes("/node_modules/")) return

      const source = relative(workspaceRoot, file).replaceAll(sep, "/")

      if (source.startsWith("../")) return

      const parsed = parseSync(file, code)

      if (parsed.errors.length) return

      const lines = [0, ...Array.from(code.matchAll(/\n/g), (match) => match.index + 1)]
      const output = new MagicString(code)

      new Visitor({
        JSXOpeningElement(node) {
          if (node.name.type !== "JSXIdentifier" || !/^[a-z]/.test(node.name.name)) return

          if (node.attributes.some((item) => item.type === "JSXAttribute" && item.name.name === attribute)) return

          const line = lines.findLastIndex((start) => start <= node.start) + 1

          output.appendLeft(node.selfClosing ? node.end - 2 : node.end - 1, ` ${attribute}="${source}:${line}"`)
        },
      }).visit(parsed.program)

      if (!output.hasChanged()) return

      return { code: output.toString(), map: output.generateMap({ hires: "boundary", source: file }) }
    },
  }

  function client() {
    return `const attribute = ${JSON.stringify(attribute)};

const host = document.createElement("div");
Object.assign(host.style, {
  position: "fixed",
  inset: "0",
  zIndex: "2147483646",
  display: "none",
  pointerEvents: "none",
});

const outline = document.createElement("div");
Object.assign(outline.style, {
  position: "absolute",
  display: "none",
  border: "1px solid #7c5cff",
  background: "rgba(124, 92, 255, 0.14)",
  borderRadius: "2px",
});

const label = document.createElement("div");
Object.assign(label.style, {
  position: "absolute",
  display: "none",
  padding: "2px 6px",
  borderRadius: "4px",
  background: "#1d1b23",
  color: "#eeeaf5",
  font: "11px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace",
  whiteSpace: "nowrap",
});

// The picker's own pointer, as the upstream picker drew it: a purple teardrop that follows the mouse,
// with the system cursor hidden while picking.
const pointer = document.createElement("div");
Object.assign(pointer.style, {
  position: "absolute",
  display: "none",
  zIndex: "2147483647",
  width: "22px",
  height: "22px",
  pointerEvents: "none",
  border: "2px solid #f1e8ff",
  borderRadius: "2px 50% 50% 50%",
  background: "#a968ffcc",
  boxShadow: "0 2px 9px #0009, inset 0 0 0 3px #cda8ff55",
  transform: "translate(3px, 3px) rotate(-8deg)",
  transformOrigin: "top left",
});

const pointerDot = document.createElement("div");
Object.assign(pointerDot.style, {
  position: "absolute",
  inset: "6px",
  borderRadius: "50%",
  background: "#fff",
});

pointer.append(pointerDot);
host.append(outline, label, pointer);
document.body.append(host);

const cursor = document.createElement("style");
cursor.textContent = "* { cursor: none !important; }";

let active = false;

const marker = (target) =>
  target instanceof Element ? target.closest("[" + attribute + "]") : undefined;

const hide = () => {
  outline.style.display = "none";
  label.style.display = "none";
};

const deactivate = () => {
  active = false;
  host.style.display = "none";
  pointer.style.display = "none";
  cursor.remove();
  hide();
};

const activate = () => {
  active = true;
  host.style.display = "block";
  pointer.style.display = "block";
  document.head.append(cursor);
};

const toast = (text) => {
  const note = document.createElement("div");
  note.textContent = text;
  Object.assign(note.style, {
    position: "fixed",
    left: "16px",
    bottom: "16px",
    zIndex: "2147483647",
    padding: "6px 10px",
    borderRadius: "6px",
    background: "#1d1b23",
    color: "#eeeaf5",
    font: "12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace",
    boxShadow: "0 4px 12px #0008",
    pointerEvents: "none",
    whiteSpace: "nowrap",
  });
  document.body.append(note);
  setTimeout(() => note.remove(), 1600);
};

const track = (event) => {
  const target = marker(event.target);
  const source = target?.getAttribute(attribute);

  if (!target || !source) {
    hide();
    return;
  }

  const rect = target.getBoundingClientRect();

  Object.assign(outline.style, {
    display: "block",
    left: rect.left + "px",
    top: rect.top + "px",
    width: rect.width + "px",
    height: rect.height + "px",
  });
  label.textContent = source;
  label.style.display = "block";
  label.style.left = Math.max(8, rect.left) + "px";
  label.style.top = Math.max(8, rect.top - 22) + "px";
};

window.addEventListener("pointermove", (event) => {
  if (!active) return;

  pointer.style.left = event.clientX + "px";
  pointer.style.top = event.clientY + "px";
  track(event);
}, true);

window.addEventListener("click", async (event) => {
  if (!active) return;

  event.preventDefault();
  event.stopImmediatePropagation();

  const target = marker(event.target);
  const source = target?.getAttribute(attribute);

  deactivate();

  if (!source) {
    toast("No source marker on this element");
    return;
  }

  try {
    await navigator.clipboard.writeText(source);
    toast("Copied " + source);
  } catch {
    toast("Could not copy " + source);
  }
}, true);

window.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.code === "KeyK") {
    event.preventDefault();
    event.stopImmediatePropagation();

    if (active) deactivate();
    else activate();

    return;
  }

  if (event.key === "Escape" && active) {
    event.preventDefault();
    event.stopImmediatePropagation();
    deactivate();
  }
}, true);
`
  }
}

// The package's own root: the nearest directory with a .git entry, so tags name the same paths.
function gitRoot(root: string) {
  for (let dir = resolve(root); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir

    if (dirname(dir) === dir) return resolve(root)
  }
}
