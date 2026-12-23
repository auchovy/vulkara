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
 * A development-only element picker: press Cmd/Ctrl+K to pick one element or Cmd/Ctrl+Shift+K to
 * pick several, type a note, and copy each selected element's source path and line with that note
 * to the clipboard.
 *
 * Every lowercase JSX element is tagged with its source path and line, so the client never needs the
 * dev service. The upstream OpenCode picker this replaced created agent sessions from a floating
 * card; this fork only ever copied source markers, so the card, its endpoint and its session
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

const popupStyle = document.createElement("style");
popupStyle.textContent = \`
[data-vulkara-picker-note] {
  position: fixed;
  display: none;
  z-index: 2147483647;
  box-sizing: border-box;
  width: 320px;
  max-width: calc(100vw - 16px);
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border: 0;
  border-radius: var(--radius-popover, 12px);
  background: var(--v2-material-surface-strong, #1d1b23);
  backdrop-filter: var(--v2-material-blur-thick, blur(30px) saturate(180%));
  -webkit-backdrop-filter: var(--v2-material-blur-thick, blur(30px) saturate(180%));
  box-shadow:
    0 0 0 var(--hairline, 0.5px) var(--v2-border-border-base, rgba(255, 255, 255, 0.1)),
    var(--v2-elevation-floating, 0 8px 16px rgba(0, 0, 0, 0.24));
  color: var(--v2-text-text-base, #eeeaf5);
  font-family: var(--font-family-sans, sans-serif);
  pointer-events: auto;
  cursor: default;
  transform-origin: top left;
  animation: vulkaraPickerNoteIn 150ms cubic-bezier(0.22, 1, 0.36, 1);
}
[data-vulkara-picker-note][data-open] {
  display: flex;
}
[data-vulkara-picker-note] [data-slot="source"] {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-family: var(--font-family-mono, monospace);
  font-size: 11px;
  line-height: 16px;
  color: var(--v2-text-text-muted, #9b96a6);
}
[data-vulkara-picker-note] [data-slot="source"]::before {
  content: "";
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: var(--radius-pill, 999px);
  background: var(--v2-text-text-accent, #7c5cff);
}
[data-vulkara-picker-note] [data-slot="source-text"] {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
[data-vulkara-picker-note] [data-slot="input"] {
  box-sizing: border-box;
  display: block;
  width: 100%;
  height: 28px;
  margin: 0;
  padding: 0 10px;
  border: 0;
  border-radius: var(--radius-lg, 12px);
  background: var(--v2-background-bg-base, #141217);
  box-shadow: var(--v2-elevation-input, 0 0 0 0.5px rgba(255, 255, 255, 0.16));
  outline: 1px solid transparent;
  outline-offset: -1px;
  appearance: none;
  color: var(--v2-text-text-base, #eeeaf5);
  font-family: var(--font-family-sans, sans-serif);
  font-size: 13px;
  line-height: 20px;
  transition:
    outline-color 85ms ease-out,
    box-shadow 85ms ease-out;
}
[data-vulkara-picker-note] [data-slot="input"]::placeholder {
  color: var(--v2-text-text-faint, #6f6a79);
}
[data-vulkara-picker-note] [data-slot="input"]:focus {
  outline-color: var(--v2-border-border-focus, #7c5cff);
  box-shadow: none;
}
[data-vulkara-picker-note] [data-slot="footer"] {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--v2-text-text-faint, #6f6a79);
  font-size: 11px;
  line-height: 16px;
}
[data-vulkara-picker-note] [data-slot="status"]:empty {
  display: none;
}
[data-vulkara-picker-note] [data-slot="hints"] {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-inline-start: auto;
}
[data-vulkara-picker-note] kbd {
  display: inline-block;
  margin-inline-end: 4px;
  padding: 0 4px;
  border-radius: var(--radius-xs, 4px);
  background: var(--v2-background-bg-layer-02, rgba(255, 255, 255, 0.08));
  color: var(--v2-text-text-muted, #9b96a6);
  font-family: var(--font-family-mono, monospace);
  font-size: 11px;
  line-height: 16px;
}
@keyframes vulkaraPickerNoteIn {
  from {
    opacity: 0;
    transform: translateY(-4px) scale(0.98);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}
@media (prefers-reduced-motion: reduce) {
  [data-vulkara-picker-note] {
    animation: none;
  }
}
\`;
document.head.append(popupStyle);

const kbd = (text) => {
  const el = document.createElement("kbd");
  el.textContent = text;
  return el;
};

const popup = document.createElement("div");
popup.setAttribute("data-vulkara-picker-note", "");
// Modal dialogs trap focus to their content; a top-layer marker keeps the note field focusable above them.
popup.setAttribute("data-kb-top-layer", "");

const sourceText = document.createElement("span");
sourceText.setAttribute("data-slot", "source-text");

const sourceRow = document.createElement("div");
sourceRow.setAttribute("data-slot", "source");
sourceRow.append(sourceText);

const input = document.createElement("input");
input.setAttribute("data-slot", "input");
input.placeholder = "添加说明…";

const status = document.createElement("span");
status.setAttribute("data-slot", "status");

const enterHint = document.createElement("span");
enterHint.append(kbd("Enter"), "复制");
const escHint = document.createElement("span");
escHint.append(kbd("Esc"), "取消");
const hints = document.createElement("div");
hints.setAttribute("data-slot", "hints");
hints.append(enterHint, escHint);

const footer = document.createElement("div");
footer.setAttribute("data-slot", "footer");
footer.append(status, hints);

popup.append(sourceRow, input, footer);
document.body.append(popup);

const cursor = document.createElement("style");
cursor.textContent = "* { cursor: none !important; }";

let active = false;
let mode = null;
let pending = null;
let entries = [];
let suppressClick = false;

const marker = (target) =>
  target instanceof Element ? target.closest("[" + attribute + "]") : undefined;

const hide = () => {
  outline.style.display = "none";
  label.style.display = "none";
};

const showPointer = () => {
  host.style.display = "block";
  pointer.style.display = "block";
  if (!cursor.isConnected) document.head.append(cursor);
};

const hidePointer = () => {
  pointer.style.display = "none";
  cursor.remove();
};

const closePopup = () => {
  popup.removeAttribute("data-open");
};

const deactivate = () => {
  active = false;
  mode = null;
  pending = null;
  entries = [];
  closePopup();
  host.style.display = "none";
  pointer.style.display = "none";
  cursor.remove();
  hide();
};

const activate = (nextMode) => {
  active = true;
  mode = nextMode;
  pending = null;
  entries = [];
  closePopup();
  hide();
  showPointer();
};

const resumePicking = () => {
  pending = null;
  closePopup();
  hide();
  showPointer();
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

  if (pending === null) track(event);
}, true);

const ask = (event, source) => {
  pending = source;
  hidePointer();
  host.style.display = "block";
  sourceText.textContent = source;
  status.textContent = mode === "batch" && entries.length > 0 ? "已选 " + entries.length + " 项" : "";
  input.value = "";
  popup.setAttribute("data-open", "");

  const x = event.clientX || window.innerWidth / 2;
  const y = event.clientY || window.innerHeight / 2;
  const width = popup.offsetWidth;
  const height = popup.offsetHeight;
  let top = y + 14;
  if (top + height > window.innerHeight - 8) top = y - height - 10;
  popup.style.left = Math.max(8, Math.min(x, window.innerWidth - width - 8)) + "px";
  popup.style.top = Math.max(8, Math.min(top, window.innerHeight - height - 8)) + "px";
  input.focus();
};

const pick = (event) => {
  event.preventDefault();
  event.stopImmediatePropagation();

  const target = marker(event.target);
  const source = target?.getAttribute(attribute);

  if (!target || !source) {
    if (mode === "single") deactivate();
    toast("No source marker on this element");
    return;
  }

  track(event);
  ask(event, source);
};

const copy = async (text, path) => {
  try {
    await navigator.clipboard.writeText(text);
    toast("Copied " + path);
  } catch {
    toast("Could not copy " + path);
  }
};

const commit = async () => {
  if (pending === null) return;

  const source = pending;
  const single = mode === "single";

  entries.push({ source, note: input.value });

  const line = (entry) => "\`" + entry.source + "\`" + (entry.note ? ": " + entry.note : "");
  const text =
    entries.length === 1
      ? line(entries[0])
      : entries.map((entry, index) => index + 1 + ". " + line(entry)).join("\\n");
  if (single) deactivate();
  else resumePicking();

  await copy(text, source);
};

const cancelPending = () => {
  if (pending === null) return;

  if (mode === "single") deactivate();
  else resumePicking();
};

// Picking on pointerdown also reaches disabled controls, which receive pointer events but no click.
window.addEventListener("pointerdown", (event) => {
  if (!active) return;

  if (event.target instanceof Node && popup.contains(event.target)) {
    event.stopImmediatePropagation();
    if (event.target !== input) {
      event.preventDefault();
      input.focus();
    }
    return;
  }

  if (pending !== null) {
    event.preventDefault();
    event.stopImmediatePropagation();
    input.focus();
    return;
  }

  suppressClick = true;
  pick(event);
}, true);

// An enabled control's click still dispatches after its pointerdown was canceled, so swallow it
// once; a disabled control sends no click, and the timer drops the stale guard.
window.addEventListener("pointerup", () => {
  if (!suppressClick) return;

  setTimeout(() => {
    suppressClick = false;
  }, 0);
}, true);

window.addEventListener("click", (event) => {
  if (active && event.target instanceof Node && popup.contains(event.target)) {
    event.stopImmediatePropagation();
    return;
  }

  if (suppressClick) {
    suppressClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
    return;
  }

  if (!active) return;

  if (pending !== null) {
    event.preventDefault();
    event.stopImmediatePropagation();
    return;
  }

  // Keyboard activation fires click without pointerdown.
  pick(event);
}, true);

input.addEventListener("keydown", (event) => {
  event.stopPropagation();

  if (event.isComposing) return;

  if (event.key === "Enter") {
    event.preventDefault();
    void commit();
    return;
  }

  if (event.key === "Escape") {
    event.preventDefault();
    cancelPending();
  }
});

window.addEventListener("keydown", (event) => {
  if (pending !== null && event.target instanceof Node && popup.contains(event.target)) {
    if (!event.isComposing && event.key === "Enter") {
      event.preventDefault();
      event.stopImmediatePropagation();
      void commit();
      return;
    }
  }

  if ((event.metaKey || event.ctrlKey) && !event.altKey && event.code === "KeyK") {
    event.preventDefault();
    event.stopImmediatePropagation();

    const next = event.shiftKey ? "batch" : "single";

    if (active && mode === next) deactivate();
    else activate(next);

    return;
  }

  if (event.key === "Escape" && active && !event.isComposing) {
    event.preventDefault();
    event.stopImmediatePropagation();

    if (pending !== null) cancelPending();
    else deactivate();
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
