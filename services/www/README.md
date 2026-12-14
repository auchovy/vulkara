# Vulkara website

The Astro site served at the root of `vulk.auchovy.com`. `base` in `astro.config.ts` is `/`; application code uses `import.meta.env.BASE_URL`.

- `src/pages/` owns website routes.
- `public/vkx/index.html` is the hand-written plugin manual.
- `/openapi.json` serves `packages/protocol/openapi.json`, copied into `public/` by `bun run generate` before `dev` and `build`.

## Development

```bash
bun dev
```

## Build

```bash
bun run build
```

The output in `dist/` is served as static files by nginx. There is no CI deployment.
