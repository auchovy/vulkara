---
name: Plugin Creator
category: developer-tools
description: "Use when the user wants to create, change, or package a Vulkara plugin (.vkx) or a skill that ships inside one. Covers finding the bundled SDK, the project skeleton, METAINF, server and GUI entries, builds, packing, and icons."
icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="7" fill="#6d4fd6"/><rect x="7.8" y="5.8" width="3.6" height="3.4" rx="1.5" fill="#e6dcff" stroke="#3d2790" stroke-width="1.2" stroke-linejoin="round"/><rect x="12.6" y="5.8" width="3.6" height="3.4" rx="1.5" fill="#e6dcff" stroke="#3d2790" stroke-width="1.2" stroke-linejoin="round"/><rect x="5.6" y="9.2" width="12.8" height="9" rx="2.2" fill="#f4efff" stroke="#3d2790" stroke-width="1.3" stroke-linejoin="round"/><path d="M8.2 11.8c1-.6 2.3-.8 3.4-.5" stroke="#c9b8ff" stroke-width="1.1" stroke-linecap="round" fill="none"/></svg>'
---

<!--
  Built-in skill package. The frontmatter above is parsed by SkillPackage; the body below is what the model loads.
  Written in English on purpose: it is prompt-side material, and the plugin manual it points at is the authority.
-->

# Build a Vulkara plugin

A plugin extends Vulkara with tools, skills, commands, hooks, agents, configuration, or a desktop GUI. Deliver a
project that installs, builds and runs — not a sketch of one.

The authoritative reference is the online manual: **https://vulk.auchovy.com/vkx/**. Read it whenever this skill does
not cover a field or a behavior, and never invent manifest keys.

## The SDK

The app ships the packages a plugin builds against. They are not published to npm, so this tree is the only source:

```bash
echo "$VULKARA_SDK_ROOT"
ls "$VULKARA_SDK_ROOT/npm"
```

The app sets `VULKARA_DIR_ROOT` and `VULKARA_SDK_ROOT` for every process it starts, including terminals opened
inside the app, and always points them at its own installation so several channels can coexist. Persistent shell
variables are not guaranteed on every platform: the Windows installer writes both to `HKCU\Environment` and adds
the install root to `PATH`; Linux deb/rpm write `/etc/profile.d` (loaded by login shells only) and link
`/usr/bin/vkx`; Linux AppImage runs no install scripts and writes nothing; macOS `.app` bundles never modify `PATH`
or a shell profile. `vkx` itself resolves the SDK from its own install root first — `/Applications/Vulkara.app/Contents/Resources/sdk`
on macOS, `resources\sdk` inside the installation directory on Windows, `resources/sdk` beside the executable on
Linux — and only falls back to `VULKARA_SDK_ROOT` and `VULKARA_DIR_ROOT/resources/sdk` (empty values are ignored).
If none holds `sdk.json`, this build has no SDK: tell the user and stop. Do not pull `@vulkara/*` from the network.

The tree holds tarballs for `@vulkara/vkx`, `@vulkara/schema`, `@vulkara/protocol`, `@vulkara/client`,
`@vulkara/ai` and `@vulkara/util`. `$VULKARA_SDK_ROOT/README.md` lists their exact versions; they match the running
app, so never substitute a version of your own.

`effect`, `@vulkara/vkx` and `@vulkara/schema` are host modules: the app runs them and the plugin shares those
instances. They belong in `METAINF.externals` and must never be bundled — a second copy breaks fibers, schemas and
layers.

## Quick start

Check `bun --version` first. When Bun is missing, install it with the official installer
(`curl -fsSL https://bun.sh/install | bash` on macOS and Linux, or the platform command on https://bun.sh), then
start a new shell so `bun` is on `PATH`.

```bash
vkx init acme-notes --template server --name "Acme Notes"
cd acme-notes
```

`--template` accepts `server`, `gui` or `tui`. Where `vkx` lives: the Windows installer adds a `vkx.exe` hard link
in the install root to `PATH`, Linux deb/rpm link `/usr/bin/vkx` to the app's shim (login shells also get the
environment variables), macOS carries it at `/Applications/Vulkara.app/Contents/vkx` without touching `PATH`, and
AppImage runs no install scripts. When `vkx` is not on `PATH`, invoke that full path or create the project from the
templates below instead. The command writes the manifest, package files, entries, and build/pack scripts, and
copies the SDK tree into `sdk/` so `package.json` can use relative `file:./sdk/npm/...` paths.

Write the project from the templates below when scaffolding by hand: start with
`mkdir -p acme-notes/{server,script} && cd acme-notes`, then copy the SDK tree into the project:
`SDK="${VULKARA_SDK_ROOT:?}"; cp -R "$SDK" ./sdk && ls ./sdk/npm`. `package.json` depends on every workspace tarball
through relative `file:./sdk/npm/...` paths, and repeats them under `overrides`: without the overrides, Bun resolves
the tarballs' transitive `@vulkara/*` requirements from npm and fails, because those versions were never published.

```json
{
  "name": "acme.notes",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "bun run script/build.ts",
    "pack": "bun run script/pack.ts"
  },
  "dependencies": {
    "@vulkara/vkx": "file:./sdk/npm/vulkara-vkx-<version>.tgz",
    "@vulkara/schema": "file:./sdk/npm/vulkara-schema-<version>.tgz",
    "@vulkara/protocol": "file:./sdk/npm/vulkara-protocol-<version>.tgz",
    "@vulkara/client": "file:./sdk/npm/vulkara-client-<version>.tgz",
    "@vulkara/ai": "file:./sdk/npm/vulkara-ai-<version>.tgz",
    "@vulkara/util": "file:./sdk/npm/vulkara-util-<version>.tgz",
    "effect": "<effect version>"
  },
  "overrides": {
    "@vulkara/vkx": "file:./sdk/npm/vulkara-vkx-<version>.tgz",
    "@vulkara/schema": "file:./sdk/npm/vulkara-schema-<version>.tgz",
    "@vulkara/protocol": "file:./sdk/npm/vulkara-protocol-<version>.tgz",
    "@vulkara/client": "file:./sdk/npm/vulkara-client-<version>.tgz",
    "@vulkara/ai": "file:./sdk/npm/vulkara-ai-<version>.tgz",
    "@vulkara/util": "file:./sdk/npm/vulkara-util-<version>.tgz"
  }
}
```

Replace every `<version>` with the names `ls ./sdk/npm` printed. On Windows, write those `file:` values with forward
slashes (`file:./sdk/...`), or Bun misreads the path. Then:

```bash
bun install
bun run build
bun run pack
```

`bun install` also fetches third-party packages (`effect`, `@ai-sdk/*`, `gray-matter`, …) from npm; the vendored
`@vulkara/*` tarballs cover everything else. Keeping the `sdk/` copy in the project means upgrading or uninstalling
the app later does not break `bun install`.

## Develop without building

The host loads a directory that carries a `METAINF`, and `.ts` is a valid server entry. Point a config at the project
and every save reloads the plugin:

```json
{
  "plugins": ["./plugins/acme-notes"]
}
```

Put that in the workspace `vulkara.json`; the path resolves relative to that file. The host watches the directory
recursively, so editing `server/main.ts` or adding a skill takes effect without an install. `bun install` must have
run at least once, because direct `@vulkara/schema/*` imports resolve from the project's `node_modules`.

The same plugin can later be packed and installed as a `.vkx`; nothing about the source changes.

## Project layout

```
<plugin-dir>/
├── METAINF                 # required: the manifest
├── README.md               # required: user-facing introduction, shown on the plugin page
├── package.json            # required: dependencies and scripts
├── sdk/                    # vendored @vulkara/* tarballs used by file: dependencies
├── tsconfig.json           # recommended: editor and typechecking
├── vite.config.ts          # only when there is a GUI
├── server/
│   └── main.ts             # required: server entry
├── gui/
│   └── main.tsx            # optional: GUI entry, builds to gui/main.cjs
├── skills/
│   └── <skill-id>/
│       └── SKILL.md        # optional: bundled skill body
├── script/
│   ├── build.ts            # required: build script
│   └── pack.ts             # required: pack script
└── dist/                   # build output, never committed
```

One rule decides every entry, and `METAINF.entry` is its only authority:

- The path is relative to the plugin root, has no extension, and ends in `/main`, for example `server/main`.
- Each part has its own directory, named after the part: `server/`, `gui/`, `tui/`, `rpc/`.
- `server`, `rpc` and `tui` are found as `.ts → .tsx → .js → .mjs`.
- `gui` accepts a CommonJS build only (`.js` / `.cjs`); TypeScript sources and ESM cannot be a GUI entry.
- Do not rely on the legacy fallbacks (`server/index`, `src/index`, `index`, `gui/index`, `gui-experimental`): they
  load, but log a deprecation warning every time.

## METAINF

```json
{
  "apiVersion": 1,
  "id": "acme.notes",
  "version": "0.1.0",
  "requires": { "vulkara": "^2.2.0" },
  "entry": {
    "server": "server/main",
    "gui": "gui/main"
  },
  "externals": ["effect", "@vulkara/vkx", "@vulkara/schema"],
  "display": {
    "name": "Acme Notes",
    "description": "Collects project notes into a searchable panel.",
    "category": "productivity",
    "tools": ["acme.notes.*"],
    "icon": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\">…</svg>"
  },
  "skills": [
    {
      "id": "acme-notes",
      "name": "Acme Notes",
      "description": "Read and write project notes with the acme.notes tools.",
      "path": "skills/acme-notes/SKILL.md"
    }
  ],
  "assets": []
}
```

Field rules:

- `apiVersion` accepts `1` only.
- `id` is also the install directory name. It must not equal a built-in plugin id or prefix-overlap one.
- `requires.vulkara` is a minimum check only: `^2.2.0` behaves like `>= 2.2.0`, with no upper bound.
- `entry.server` is required. The GUI loads only when `entry.gui` is declared.
- `externals` are provided by the host and stay out of the build; the runtime serves them to the plugin, and the
  installer links an on-disk copy into the plugin's `node_modules` when this install has one. A server entry lists at
  least `effect`, `@vulkara/vkx` and `@vulkara/schema`. Each entry must be a package name, never a subpath: a link
  names the package root, and a subpath such as `@vulkara/schema/plugin-manifest` has no directory to link.
- `display.name` and `display.description` are required and validated on install.
- `display.tools` is display-only, e.g. `acme.notes.*`.
- `display.icon` is an optional inline SVG; see "Icons".
- `skills[].path` must point at a file inside the package, and the skill still has to be registered in `activate`.
- `files` is written by the pack script; never hand-write it.

A Python runtime is declared with `runtime` (the templates here do not generate one):

```json
"runtime": { "python": ">=3.10", "dependencies": ["pymysql>=1.0"] }
```

## server/main.ts

The default export is `Plugin.define`; its `id` must equal the manifest's. `activate` runs on every load.

```ts
import { Plugin } from "@vulkara/vkx"
import { PluginManifest } from "@vulkara/schema/plugin-manifest"
import { Schema } from "effect"

const manifest = PluginManifest.decode(
  await Bun.file(new URL("../METAINF", import.meta.url)).json(),
)

export default Plugin.define({
  id: manifest.id,
  // The Explore card reads METAINF.display; the installed page reads this display. Reusing the manifest keeps the
  // two from drifting.
  display: manifest.display,

  async activate(ctx) {
    await ctx.tool.transform((tools) => {
      tools.namespace({ name: "acme.notes", description: "Project notes" })
      tools.add({
        name: "search",
        description: "Search project notes.",
        input: Schema.Struct({ query: Schema.String }),
        output: Schema.Struct({ hits: Schema.Array(Schema.String) }),
        execute: async ({ query }) => ({ output: { hits: [] }, content: query }),
      })
    })
  },
})
```

Display data has two sources, and both must be present or the icon shows in Explore and disappears after install:

- `METAINF.display` drives the pre-install discovery card.
- `Plugin.define`'s `display` drives the installed plugin page.
- Reusing the manifest's `display`, as above, is the simplest way to keep them identical.

Tool notes:

- `input` is an Effect Schema. The model's arguments are validated against it; mark optional fields with
  `Schema.optional`.
- `execute` returns `{ output, content }`; `content` is what the timeline renders.
- `options.namespace` sets the tool-name prefix; `options.permission` feeds permission rules; `options.codemode`
  decides whether the tool enters the Code Mode catalog.

The server `ctx` domains:

| Domain | Purpose |
| --- | --- |
| `ctx.tool` | Register tools; `hook("execute.before" / "execute.after")` |
| `ctx.skill` | Register skills |
| `ctx.agent` | Add, change or remove agents |
| `ctx.command` | Server-side commands |
| `ctx.session` | Session operations plus `prompt` / `context` / `retry` hooks; use events such as `session.execution.succeeded` to detect a finished run |
| `ctx.event` | Subscribe to server events; always filter with `types` |
| `ctx.config` | User-level configuration declared by the manifest's `configuration` |
| `ctx.storage` | The plugin's own JSON state |
| `ctx.memory` | The plugin's own long-term memory, isolated per plugin |
| `ctx.secrets` | Encrypted credentials |
| `ctx.paths` | `data` / `cache` / `log` directories for the plugin |
| `ctx.inbox` | Deliver items to the app inbox |
| `ctx.rpc` | Register or call cross-process RPC contracts |

Subscribe only to the event types you handle. `session.text.delta` and `session.reasoning.delta` arrive dozens of
times a second; never subscribe to them wholesale.

## Bundled skills

`skills/<skill-id>/SKILL.md` carries frontmatter plus a body:

```markdown
---
name: Acme Notes
description: Read and write project notes with the acme.notes tools.
---

# Acme Notes

When the user wants to look through or tidy project notes, use `acme.notes.search`.
```

Read and register it in `activate`:

```ts
import { AbsolutePath } from "@vulkara/schema/schema"
import { Skill } from "@vulkara/schema/skill"

const file = new URL("../skills/acme-notes/SKILL.md", import.meta.url)
const content = await Bun.file(file).text()

await ctx.skill.transform((skills) =>
  skills.add(
    Skill.Info.make({
      id: Skill.ID.make("acme-notes"),
      name: Skill.Name.make("Acme Notes"),
      description: "Read and write project notes with the acme.notes tools.",
      path: AbsolutePath.make(file.pathname),
      content,
    }),
  ),
)
```

## GUI (optional)

`gui/main.tsx` default-exports a GUI `Plugin.define`, and `setup` must be synchronous.

```tsx
import { Command, Plugin, Slot } from "@vulkara/vkx/gui"

export default Plugin.define({
  setup(ctx) {
    ctx.add(Slot, {
      at: "window.bottom",
      render: () => <div>Acme Notes</div>,
    })
    ctx.add(Command, {
      id: "open",
      title: "Acme: open notes",
      run: () => ctx.toast.show({ title: "Acme Notes" }),
    })
  },
})
```

`vite.config.ts` uses the preset:

```ts
import { defineConfig } from "vite"
import { gui } from "@vulkara/vkx/gui/vite"

export default defineConfig({ plugins: [gui()] })
```

Install the build toolchain in the project when there is a GUI:

```bash
bun add -d vite vite-plugin-solid solid-js
```

The preset rejects anything outside its module allowlist, so a GUI bundle may only import `effect`,
`@vulkara/vkx/gui`, `@vulkara/vkx/gui/main`, `@vulkara/vkx/rpc`, `@vulkara/schema/rpc`, `@vulkara/client`,
`@vulkara/client/effect`, the `solid-js` family, `@vulkara/client/solid`, and `@vulkara/vkx/gui/{file,review,browser}`.
Everything else fails the build.

GUI constraints:

- The build output is `dist/gui/main.cjs` and must be CommonJS, with no `import` / `export` statements.
- Third-party GUIs load in the desktop app only, never in the web client.
- Built-in component rendering cannot be replaced. New registry entries, slot content, CSS and themes are allowed.
- A GUI that reuses a built-in plugin id is rejected as a conflict and never loads.

## Build

`script/build.ts`:

```ts
import { existsSync } from "node:fs"
import { cp, mkdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

const root = join(import.meta.dir, "..")
const dist = join(root, "dist")
const manifest = await Bun.file(join(root, "METAINF")).json()

await rm(dist, { recursive: true, force: true })
await mkdir(join(dist, "server"), { recursive: true })

const build = await Bun.build({
  entrypoints: [join(root, "server/main.ts")],
  target: "bun",
  format: "esm",
  outdir: join(dist, "server"),
  naming: "main.js",
  external: [...manifest.externals, "node:*"],
})

if (!build.success) {
  for (const log of build.logs) console.error(log)
  process.exit(1)
}

// Only copy skills when the directory exists; permission or disk errors must fail the build.
if (existsSync(join(root, "skills"))) {
  await cp(join(root, "skills"), join(dist, "skills"), { recursive: true })
}
await cp(join(root, "METAINF"), join(dist, "METAINF"))

await writeFile(
  join(dist, "package.json"),
  JSON.stringify(
    {
      name: manifest.id,
      version: manifest.version,
      type: "module",
      main: "./server/main.js",
      exports: { ".": "./server/main.js" },
    },
    null,
    2,
  ) + "\n",
)

console.log(`built ${manifest.id} ${manifest.version} -> ${dist}`)
```

With a GUI the order is fixed: `bun run script/build.ts` first, then `bunx vite build`. Reversing it drops the GUI
output. The build never rewrites `METAINF`; `entry.server` stays `server/main`.

## Pack

`script/pack.ts`:

```ts
#!/usr/bin/env bun
import { pack } from "@vulkara/vkx/pack"

const result = await pack()

console.log(
  `packed ${result.archive} (${result.entries} entries, ${(result.tarBytes / 1024 / 1024).toFixed(1)} MiB of tar)`,
)
```

`pack()` is the shared deterministic packer from `@vulkara/vkx/pack`, used by repository plugins and generated
projects alike: it sorts paths, writes zero-mtime ustar headers, rejects non-regular files and a duplicate
`README.md` in `dist/`, and honours `VKX_OUT` for the output directory.

Packing rules:

- A `.vkx` is a gzip-compressed tar whose root must contain `METAINF`.
- The pack script rewrites `files` with the sha256 of every file; `METAINF` lists itself only in the archive.
- The root must contain `README.md`: it is the plugin introduction, shown on the detail page, so write it for the
  user and keep build commands and directory trees out of it.
- Paths are sorted and mtimes are zeroed, so packing the same build twice yields the same archive and sha256.
- One version directory holds exactly one `.vkx`.
- Output: `~/.distribution/plugins/<id>/<version>/<id>-<version>.vkx`, or `VKX_OUT` when set.
- The installer verifies sha256 for integrity only; there is no signature and no origin check.

## Icons

`display.icon` is the plugin's identity mark on the Explore cards. It is a brand mark exception (colors and
gradients allowed), unlike the monochrome functional-icon rules.

1. `viewBox="0 0 24 24"`, no fixed `width` / `height`; the container decides the size.
2. A full-bleed background: `<rect width="24" height="24" rx="7" fill="…"/>`. Do not inset it and do not add padding:
   `x="3" y="3" width="18" height="18" rx="5"` renders smaller than the baseline and looks like a second spec.
3. One subject, two or three hues. Never stack unrelated shapes.
4. Center the subject's bounding box on `(12, 12)` on both axes, strokes included. A rounded background plus one
   white or light stroke symbol is allowed.
5. No drop shadows, glows, blur filters, bitmaps, `<image>`, external fonts, `<style>` blocks or scripts.
6. No text, including initials as the subject, and no emoji.
7. The mark must read on both light and dark `bg-layer-02`: never pure black or a gray close to the background.
8. Every `id` (gradients, clips) carries the plugin id as a prefix, e.g. `acme-notes-a`. Multiple plugin icons share
   one page, so ids must be globally unique.
9. Write the result as one JSON string on a single line, with quotes escaped.

Template:

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
  <defs>
    <linearGradient id="acme-notes-body" x1="4" y1="4" x2="20" y2="20" gradientUnits="userSpaceOnUse">
      <stop stop-color="#38BDF8"/>
      <stop offset="1" stop-color="#4F46E5"/>
    </linearGradient>
  </defs>
  <rect width="24" height="24" rx="7" fill="url(#acme-notes-body)"/>
  <path d="M8 10h8M8 14h5" stroke="#fff" stroke-width="1.75" stroke-linecap="round"/>
</svg>
```

Icon self-check:

- [ ] `viewBox` is `0 0 24 24` and there is no fixed width or height.
- [ ] The background is a full-bleed `<rect width="24" height="24" rx="7">`.
- [ ] The subject's bounding box is centered on `(12, 12)`.
- [ ] Every gradient and clip id carries the plugin id prefix.
- [ ] No shadow, glow, filter, image, text or script.
- [ ] One subject is still recognizable at 16px.
- [ ] It reads on both light and dark backgrounds.
- [ ] The string is escaped correctly and placed in `display.icon`.

## Self-check before delivering

- [ ] `METAINF.id` equals the `id` in `server/main.ts`.
- [ ] `entry.server` is `server/main`; `entry.gui`, if present, is `gui/main`.
- [ ] `externals` contains `effect`, `@vulkara/vkx` and `@vulkara/schema`.
- [ ] `sdk/` contains the copied SDK tree and `package.json` points every `@vulkara/*` dependency at
      `file:./sdk/npm/...`, repeats them under `overrides`, and uses the app's `effect` version.
- [ ] `bun install` succeeds without reaching npm for `@vulkara/*`, even after the app is upgraded or uninstalled.
- [ ] `display.name` and `display.description` are non-empty.
- [ ] `skills[].path` points at a real file and the skill is registered in `activate`.
- [ ] `bun run build` produces `dist/server/main.js`.
- [ ] With a GUI, `dist/gui/main.cjs` is CommonJS and contains no `import` / `export`.
- [ ] `bun run pack` produces `~/.distribution/plugins/<id>/<version>/<id>-<version>.vkx`.
- [ ] The archive's `METAINF` lists every file under `files`, with matching sha256 values.
- [ ] The icon passes its self-check.

## Common errors

| Error | Cause |
| --- | --- |
| `This is not a plugin bundle: METAINF is missing.` | The archive root has no `METAINF` |
| `This plugin bundle has no <kind> entry. Expected …; tried …` | That part's entry file is not in the bundle; add the files listed under `Expected` |
| `This plugin bundle has a display without a name and description.` | `display` is missing `name` or `description` |
| `This plugin bundle is incomplete: <path> is missing.` | A `skills[].path` target is not in the bundle |
| `This bundle is damaged: <path> does not match its checksum.` | Files changed after packing; pack again |
| `This bundle is <id>, not <requested id>.` | The manifest `id` differs from the install request |
| `This plugin needs Vulkara >= x.y.z; this app is a.b.c.` | `requires.vulkara` is above the running app version |
| `A plugin's GUI must have a window setup, a main setup, or both` | The GUI definition has neither `setup` nor `main` |
| `<module> is not a module the Vulkara app provides to plugin GUIs` | The GUI bundle imports outside the allowlist |
| `Plugin activation did not finish within 30s` | `activate` awaits something that never settles |
| `Plugin load timed out after 15s` | Module loading or resolution took longer than 15 seconds |
| `failed to resolve @vulkara/schema@x.y.z` | `overrides` is missing from `package.json`, so the transitive workspace requirement went to npm |

## Paths

| Path | Purpose |
| --- | --- |
| `$VULKARA_SDK_ROOT` | The plugin SDK; `npm/*.tgz` are the `@vulkara/*` packages |
| `~/.vulkara/vkx/<id>/` | Installed plugins; dropping a directory here loads it |
| `~/.vulkara/plugin-data/<id>/` | `ctx.paths.data`; kept after uninstall |
| `~/.vulkara/plugin-cache/<id>/` | `ctx.paths.cache`; removed on uninstall |
| `~/.vulkara/logs/plugin/<id>.log` | `ctx.paths.log`; kept after uninstall |
| `~/.distribution/plugins/<id>/<version>/` | Local discovery directory; Explore lists installable versions here |
| `vulkara.json` → `plugins` | Explicit plugin packages or local directories, including projects under development |

When a hot update does not apply, confirm you replaced `~/.vulkara/vkx/<id>/` and not the project's `dist/`, then
touch the directory to trigger a reload. A plugin that entered load-failure backoff can be retried immediately with
`POST /api/experimental/plugin/reload` or the "Retry" action on its page.

## Capability limits

- Public APIs cover reading existing windows (`ctx.windows`) and page embeds (`ctx.embeds`). Creating a separate
  window needs `require("electron")`, which is not a public path and may break across upgrades.
- Built-in component rendering cannot be replaced; only registry entries, slot content, CSS and themes can be added.
- The manifest has no permission field and the installer shows no per-capability consent.
- `configuration` does not render a settings page by itself; add one with `ctx.add(SettingsPage)`.
- `ctx.inbox` is a user-facing list of items, not a session message queue; the user may delete any entry at any time.
