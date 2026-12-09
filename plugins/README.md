# Official plugins

Each directory is an Vulkara plugin. Plugins can be installed from Git URLs, not npm; the URL can omit a branch name to use the repository's default branch.

Most of these packages are not loaded automatically from a checkout. Do not add them to Core's dependencies, its built-in plugin registry, or the repository's `.vulkara/plugins/` directory.

**DBRO is built in.** Its server entry is registered in `packages/core/src/plugin/internal.ts`, so it loads with the app instead of being installed. Its identity, display, interpreter requirement and configuration live in code (`server/main.ts`), not in `METAINF`; `METAINF` and the pack scripts remain build metadata for the bundle form. Only its file assets ship as files: `packages/desktop/script/distribution.ts` copies `assets/dbro` (Python executors) into `resources/builtin`, the sidecar reads them through `VULKARA_BUILTIN_ASSETS`, and a worktree run reads them relative to the module.

**Webright is not a plugin.** It is a Core tool at `packages/core/src/tool/plugin/webright.ts`, registered in the `pre` group of `packages/core/src/plugin/internal.ts`. Its skill body compiles into the sidecar; `distribution.ts` ships only Playwright's driver under `resources/builtin/webright/playwright-core`.

Every other package here is built into an `.vix`: `packages/desktop/script/distribution.ts` builds it, copies it, together with every directory under `skills/`, into the app's resources. On first launch the desktop copies that tree into the user's `~/.distribution/`, where Explore lists it, and never overwrites a file that already exists.

| Plugin                       | Directory                 | Form         |
| ---------------------------- | ------------------------- | ------------ |
| [DBRO](dbro/README.md)       | `plugins/dbro`   | built-in |
| [Orchestrator](orchestrator/README.md) | `plugins/orchestrator` | `.vix` |
