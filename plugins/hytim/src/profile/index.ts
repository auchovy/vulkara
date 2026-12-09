export {
  AUTOPILOT_SCOPES,
  HytimProfile,
  PRESET_NAMES,
  ROLES,
  SCENES,
  defaultProfile,
} from "./schema.js"
export type { AutopilotScope, HytimRole, HytimScene, PresetName } from "./schema.js"
export { PRESETS, applyPreset, presetOf, presetFull, presetOps, presetTasks } from "./presets.js"
export type { PresetDefinition } from "./presets.js"
export { applyConfiguration, mergeProfile, resolveProfile } from "./merge.js"
export type { ProfilePatch, ResolveProfileInput } from "./merge.js"
export { isOnboarded, loadProfile, profilePath, saveProfile } from "./store.js"
