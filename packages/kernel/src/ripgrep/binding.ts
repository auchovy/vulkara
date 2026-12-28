type EmbeddedRipgrep = {
  readonly path: string
  readonly sha256: string
}

// PMT ISSUE [261228]: source runs and non-CLI builds read bin/ripgrep directly; packages/cli/script/build.ts
// replaces this module so a compiled CLI carries the target platform's rg inside the executable and never
// needs to download it at runtime.
const embedded: EmbeddedRipgrep | undefined = undefined

export default embedded
