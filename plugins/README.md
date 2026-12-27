# Official plugins

Each directory is an Vulkara plugin. Plugins can be installed from Git URLs, not npm; the URL can omit a branch name to use the repository's default branch.

Most of these packages are not loaded automatically from a checkout. Do not add them to Core's dependencies, its built-in plugin registry, or the repository's `.vulkara/plugins/` directory.

**DBRO ships as a `.vkx`.** Its server entry (`server/main.ts`) declares identity, display and configuration in code;
`METAINF` carries the same metadata for the bundle form, and `bun run pack` builds and packs it like every other
plugin. The database drivers are bundled into `server/main.js`, so it ships no file assets and needs no interpreter on
the machine.

**Webright is not a plugin.** It is a Core tool at `packages/kernel/src/tool/plugin/webright.ts`, registered in the `pre` group of `packages/kernel/src/plugin/internal.ts`. Its skill body compiles into the sidecar; `packages/desktop/script/builtin.ts` ships only Playwright's driver under `resources/builtin/webright/playwright-core`.

Every other package here is built into an `.vkx` with `bun run pack` (see `plugins/script/pack.ts`); it writes the
bundle to `~/.distribution/plugins/<id>/<version>/<id>-<version>.vkx` (or `VKX_OUT`), where Explore lists it. Plugins
are not bundled into the desktop app and ship independently.

| Plugin                       | Directory                 | Form         |
| ---------------------------- | ------------------------- | ------------ |
| [DBRO](dbro/README.md)       | `plugins/dbro`   | `.vkx` |
| [Orchestrator](orchestrator/README.md) | `plugins/orchestrator` | `.vkx` |
