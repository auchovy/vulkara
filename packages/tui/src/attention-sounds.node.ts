import { createRequire } from "node:module"
import path from "node:path"

const require = createRequire(import.meta.url)
const resolve = (name: string) => {
  const key = `@vulkara/ui/audio/${name}`
  return process.env.VULKARA_NODE_ASSETS_DIR
    ? path.join(process.env.VULKARA_NODE_ASSETS_DIR, key)
    : require.resolve(key)
}

export const defaultSoundPath = resolve("bip-bop-01.aac")
export const questionSoundPath = resolve("bip-bop-03.aac")
export const permissionSoundPath = resolve("staplebops-06.aac")
export const errorSoundPath = resolve("nope-03.aac")
export const subagentDoneSoundPath = resolve("yup-01.aac")
