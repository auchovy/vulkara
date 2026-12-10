import type { ElectronNative } from "../preload/types"

declare global {
  interface ImportMetaEnv {
    readonly VULKARA_TEST_ONBOARDING: boolean
    readonly VITE_VULKARA_CHANNEL: "local" | "dev" | "beta" | "prod"
  }

  interface Window {
    electron: ElectronNative
    __VULKARA__?: {
      deepLinks?: string[]
    }
  }
}
