// @refresh reload

import { createEffect, createMemo, onMount } from "solid-js"
import { createStore } from "solid-js/store"
import { makeEventListener } from "@solid-primitives/event-listener"
// PMT [261231]: 主题改为可切换，读取存储的主题 id 并校验。
import { DEFAULT_THEME_ID, isThemeId, type ThemeId } from "@vulkara/theme"
import { createSimpleContext } from "../context/helper"

export type ColorScheme = "light" | "dark" | "system"

type ThemeState = {
  // PMT [261231]: 当前主题 id 存入状态，随 data-theme 应用。
  themeId: ThemeId
  colorScheme: ColorScheme
  previewScheme: ColorScheme | null
  systemMode: "light" | "dark"
}

const STORAGE_KEY = "vulkara-color-scheme"
// PMT [261231]: 主题切换持久化在本地存储，preload 使用同一 key。
const THEME_STORAGE_KEY = "vulkara-theme-id"

// Storage access throws where localStorage is missing or blocked; every caller treats that as no stored value.
function read(key: string) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {}
}

function readScheme(): ColorScheme {
  const value = read(STORAGE_KEY)

  return value === "light" || value === "dark" || value === "system" ? value : "light"
}

function getSystemMode(): "light" | "dark" {
  return globalThis.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light"
}

function readThemeId(): ThemeId {
  const value = read(THEME_STORAGE_KEY)

  return value !== null && isThemeId(value) ? value : DEFAULT_THEME_ID
}

// PMT [261231]: 应用当前主题 id，而不再写死默认主题。
function applyTheme(mode: "light" | "dark", themeId: ThemeId) {
  const root = document.documentElement

  root.dataset.theme = themeId
  root.dataset.colorScheme = mode

  const background = getComputedStyle(root).getPropertyValue("--v2-background-bg-deep").trim()

  if (background) document.querySelector('meta[name="theme-color"]')?.setAttribute("content", background)
}

export const { use: useTheme, provider: ThemeProvider } = createSimpleContext({
  name: "Theme",
  init: (props: { onThemeApplied?: (mode: "light" | "dark", scheme: ColorScheme) => void }) => {
    const [store, setStore] = createStore<ThemeState>({
      // PMT [261231]: 初始主题来自本地存储，非法值回退默认。
      themeId: readThemeId(),
      colorScheme: readScheme(),
      previewScheme: null,
      systemMode: getSystemMode(),
    })

    const scheme = () => store.previewScheme ?? store.colorScheme

    const mode = createMemo<"light" | "dark">(() => {
      const current = scheme()

      return current === "system" ? store.systemMode : current
    })

    onMount(() => {
      makeEventListener(window, "storage", (e: StorageEvent) => {
        if (e.key === STORAGE_KEY) setStore("colorScheme", readScheme())
        // PMT [261231]: 其他窗口切换主题时同步当前窗口。
        else if (e.key === THEME_STORAGE_KEY) setStore("themeId", readThemeId())
      })

      const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)")

      makeEventListener(mediaQuery, "change", () => setStore("systemMode", getSystemMode()))
    })

    createEffect(() => {
      const current = mode()

      // PMT [261231]: 主题 id 变化时重新应用 data-theme。
      applyTheme(current, store.themeId)
      props.onThemeApplied?.(current, scheme())
    })

    const setColorScheme = (next: ColorScheme) => {
      setStore("colorScheme", next)
      write(STORAGE_KEY, next)
    }

    // PMT [261231]: 切换主题并持久化，供设置页配置项调用。
    const setThemeId = (next: ThemeId) => {
      setStore("themeId", next)
      write(THEME_STORAGE_KEY, next)
    }

    return {
      themeId: () => store.themeId,
      setThemeId,
      colorScheme: () => store.colorScheme,
      mode,
      setColorScheme,
      previewColorScheme: (next: ColorScheme) => setStore("previewScheme", next),
      cancelPreview: () => setStore("previewScheme", null),
    }
  },
})
