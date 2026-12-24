// @refresh reload

import { createEffect, createMemo, onMount } from "solid-js"
import { createStore } from "solid-js/store"
import { makeEventListener } from "@solid-primitives/event-listener"
import { DEFAULT_THEME_ID } from "@vulkara/theme"
import { createSimpleContext } from "../context/helper"

export type ColorScheme = "light" | "dark" | "system"

type ThemeState = {
  colorScheme: ColorScheme
  previewScheme: ColorScheme | null
  systemMode: "light" | "dark"
}

const STORAGE_KEY = "vulkara-color-scheme"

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

function applyTheme(mode: "light" | "dark") {
  const root = document.documentElement

  root.dataset.theme = DEFAULT_THEME_ID
  root.dataset.colorScheme = mode

  const background = getComputedStyle(root).getPropertyValue("--v2-background-bg-deep").trim()

  if (background) document.querySelector('meta[name="theme-color"]')?.setAttribute("content", background)
}

export const { use: useTheme, provider: ThemeProvider } = createSimpleContext({
  name: "Theme",
  init: (props: { onThemeApplied?: (mode: "light" | "dark", scheme: ColorScheme) => void }) => {
    const [store, setStore] = createStore<ThemeState>({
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
        if (e.key !== STORAGE_KEY) return
        setStore("colorScheme", readScheme())
      })

      const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)")

      makeEventListener(mediaQuery, "change", () => setStore("systemMode", getSystemMode()))
    })

    createEffect(() => {
      const current = mode()

      applyTheme(current)
      props.onThemeApplied?.(current, scheme())
    })

    const setColorScheme = (next: ColorScheme) => {
      setStore("colorScheme", next)
      write(STORAGE_KEY, next)
    }

    return {
      themeId: () => DEFAULT_THEME_ID,
      colorScheme: () => store.colorScheme,
      mode,
      setColorScheme,
      previewColorScheme: (next: ColorScheme) => setStore("previewScheme", next),
      cancelPreview: () => setStore("previewScheme", null),
    }
  },
})
