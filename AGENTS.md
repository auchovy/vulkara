# AGENTS.md

## Protocol / Client code generation

- After modifying the public Protocol or Server `HttpApi`, run `bun run generate` under `packages/client`. Never edit generated client files directly.
- Dependency direction: Schema → Core/Protocol → Server. Client runtime may depend on Schema and Protocol, and must never depend on Core or Server. `sdk` composes Client, Core, and Server.

## Project shape

- This is the Vulkara Electron desktop client (`packages/desktop` + `packages/app`).
- When changes to the client or plugins need verification, use `bun run sandbox:desktop` to launch an isolated environment for verification; it includes a CDP port.
- Client performance is verified with the strobe suite in `packages/desktop/perf`: `strobe status` for the preflight, `strobe bench packages/desktop/perf/startup.bench.ts --head <variant>` to compare a change against its base.
- Never operate on the user's running Dev client.

## General

- Follow the unified conventions in `packages/ui`; do not create your own CSS tokens.
- Short names, at most three hyphen-separated words. Do not use slashes or type prefixes. Examples: `session-recovery`, `fix-scroll-state`, `regenerate-sdk`.

## Change comments

- Every modification or refactor MUST add a `// PMT ISSUE [yyMMdd]: <requirement and reason>` comment immediately above the exact changed code line; never put it only above the enclosing function or file. `yyMMdd` is the date the change is made, for example `// PMT ISSUE [261212]: ...`.
- The description records the requirement and why the change was made. When the same code is changed again later, add another dated `// PMT ISSUE [yyMMdd]: ...` comment for that change instead of replacing the earlier rationale, so repeated edits keep a readable reason-and-timeline record.
- Small fixes, cleanups, and refactors are not exempt.

## Commits

`type(scope): summary`. Types: `feat`, `fix`, `docs`, `chore`, `refactor`, `test`. scope is optional (package or area). Examples: `fix(app): land a reopened timeline at the end it left`, `chore(sdk): regenerate types`.

Do not add release-note SVGs, `.changeset` files, or beta "What's new" entries; this fork does not publish to beta.

## Coding Style

### General

- Unless it is composable or reusable, keep logic in a single function.
- Validate unknown values only once at the boundary that owns the value; pass typed values inward. Do not re-validate values already guaranteed by a schema/constructor.
- Do not pre-extract helpers used only once. Inline them unless they are reused, hide genuinely complex boundaries, or have a standalone name that improves call-site readability.
- Before adding complexity for speculative races or highly unlikely security boundaries, explain the specific failure mode, likelihood, and cost, and get user consent. Do not silently expand scope.
- Avoid `try`/`catch` whenever possible. Avoid `any`.
- Use Bun APIs whenever possible (e.g. `Bun.file()`).
- Rely on type inference; avoid explicit annotations unless required for export or clarity.
- Prefer functional array methods (`flatMap`, `filter`, `map`) over `for` loops; use type guards on `filter` to preserve downstream inference.
- New config modules in `src/config` follow the self-export pattern (e.g. `export * as ConfigAgent from "./agent.js"`).
- In Effect generators, bind services to named variables before calling methods; do not nest `yield* (yield* Foo.Service).bar()`.
- Inline single-use values to reduce the number of variables.
- Use dot notation to preserve context; avoid unnecessary destructuring.
- Prefer `const` over `let`. Use ternary expressions or early returns instead of reassignment.
- Avoid `else`; prefer early returns.
- Use snake_case field names so column names need no string overrides.

### Imports

- Never alias imports (`import { foo as bar }`).
- Never use type-position `import("...")` references. Use aliased type imports only as a last resort when two imports genuinely conflict by name.
- Never use star imports (`import * as Foo`). Import namespaces exported by the module itself by name (e.g. `import { Project } from "@vulkara/core/project"`, then `Project.ID`).
- Prefer dynamic imports for heavy modules in sensitive startup paths. Destructure bindings near the top of the narrowest scope where they are needed. Keep branch-specific imports inside the branch.

### Complex logic

Make the main function read like the happy path; move supporting details into small helper functions below. Keep helpers close to their use. Extract only for real concepts (`requireConfig`, `readMetadata`), not for simple one-off expressions.

- Helpers that do not perform actual side-effect work should not return `Effect`.
- When parsing untrusted JSON strings, prefer Effect schema helpers (`Schema.UnknownFromJsonString`, `Schema.decodeUnknownOption`) over manual `JSON.parse` + `Effect.try`.
- Comment non-obvious constraints and surprising behavior, not obvious assignments.

## Checks

- During iteration, validate only the changed packages: run `bun typecheck` and `bun run lint:changed` from the package directory. `bun run check` (full lint + typecheck) is the final validation before committing.
- Never run `tsc` directly. Use `bun check` for local `typecheck`; CI and releases use `typecheck:tsc` (`@typescript/native`). When the two disagree, `tsc` is authoritative; reproduce from the package directory with `bun run typecheck:tsc`.
- `bun check` targets TypeScript 7.1, not `7.0.2` as reported by `process.versions.typescript`. When they diverge, file a minimal dependency-free reproduction at https://github.com/oven-sh/bun/issues with both outputs. `bun check` does not write declaration files; declaration-generation errors (TS5088, TS2883) only appear in `tsc`—do not report these.
