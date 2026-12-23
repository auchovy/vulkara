import { stat } from "node:fs/promises"
import path from "node:path"
import { collectFiles } from "./files"

const forbidden = [
  "@fontsource/commit-mono",
  "@fontsource/noto-sans",
  "commit-mono-latin-400-normal",
  "noto-sans-symbols-symbols-400-normal",
  "noto-sans-math-math-400-normal",
  "CommitMono-400-Regular.otf",
  "NotoSansSymbols.ttf",
]
const overlap = Math.max(...forbidden.map((value) => value.length)) - 1

export async function verifyArtifact(target: string, options?: { readonly require?: readonly string[] }) {
  const files = await artifactFiles(target)
  if (files.length === 0) throw new Error(`Artifact contains no published files: ${target}`)
  const required = options?.require ?? []
  const found = new Set<string>()
  for (const file of files) for (const marker of await scan(file, required)) found.add(marker)
  const missing = required.filter((marker) => !found.has(marker))
  if (missing.length > 0) throw new Error(`Artifact ${target} is missing required content: ${missing.join(", ")}`)
}

async function artifactFiles(target: string): Promise<string[]> {
  if ((await stat(target)).isFile()) return [target]
  return (await collectFiles(target)).map((file) => path.join(target, file))
}

async function scan(file: string, required: readonly string[]) {
  const found = new Set<string>()
  const tail = Math.max(overlap, ...required.map((marker) => marker.length - 1))
  let trailing = ""
  const reader = Bun.file(file).stream().getReader()
  while (true) {
    const chunk = await reader.read()
    if (chunk.done) return found
    const text = trailing + Buffer.from(chunk.value).toString("latin1")
    const leaked = forbidden.find((marker) => text.includes(marker))
    if (leaked) throw new Error(`Artifact file ${file} contains forbidden payload: ${leaked}`)
    for (const marker of required) if (text.includes(marker)) found.add(marker)
    trailing = text.slice(-tail)
  }
}

if (import.meta.main) {
  const target = process.argv[2]
  if (!target) throw new Error("Usage: bun run script/verify-artifact.ts <file-or-directory>")
  await verifyArtifact(target)
}
