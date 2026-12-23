// @refresh reload

import { createEffect, createMemo, onMount } from "solid-js"
import { createStore, produce, unwrap } from "solid-js/store"
import { makeEventListener } from "@solid-primitives/event-listener"
import { createSimpleContext } from "../context/helper"
import { resolveThemeVariant, themeToCss } from "./resolve"
import { resolveThemeVariantV2, themeV2ToCss } from "./v2/resolve"
import type { DesktopTheme } from "./types"

export type ColorScheme = "light" | "dark" | "system"

type ThemeState = {
  /** Loaded bundled themes and registered themes, by id. */
  themes: Record<string, DesktopTheme>
  themeId: string
  colorScheme: ColorScheme
  mode: "light" | "dark"
  previewThemeId: string | null
  previewScheme: ColorScheme | null
  /** Registered themes that have not arrived are not coming. */
  settled: boolean
}

const STORAGE_KEYS = {
  THEME_ID: "vulkara-theme-id",
  COLOR_SCHEME: "vulkara-color-scheme",
  THEME_CSS_LIGHT: "vulkara-theme-css-light",
  THEME_CSS_DARK: "vulkara-theme-css-dark",
} as const

const THEME_STYLE_ID = "oc-theme"

let files: Record<string, () => Promise<{ default: DesktopTheme }>> | undefined

let ids: string[] | undefined

let known: Set<string> | undefined

function getFiles() {
  if (files) return files
  files = import.meta.glob<{ default: DesktopTheme }>("./themes/*.json")

  return files
}

function themeIDs() {
  if (ids) return ids
  ids = [
    "oc-2",
    ...Object.keys(getFiles()).map((path) => path.slice("./themes/".length, -".json".length)),
  ].sort()

  return ids
}

function knownThemes() {
  if (known) return known
  known = new Set(themeIDs())

  return known
}

const names = new Map(
  Object.entries({
    "oc-2": "Vulkara",
    amoled: "AMOLED",
    aura: "Aura",
    ayu: "Ayu",
    carbonfox: "Carbonfox",
    catppuccin: "Catppuccin",
    "catppuccin-frappe": "Catppuccin Frappe",
    "catppuccin-macchiato": "Catppuccin Macchiato",
    cobalt2: "Cobalt2",
    cursor: "Cursor",
    dracula: "Dracula",
    everforest: "Everforest",
    flexoki: "Flexoki",
    github: "GitHub",
    gruvbox: "Gruvbox",
    kanagawa: "Kanagawa",
    "lucent-orng": "Lucent Orng",
    material: "Material",
    matrix: "Matrix",
    mercury: "Mercury",
    monokai: "Monokai",
    nightowl: "Night Owl",
    nord: "Nord",
    "one-dark": "One Dark",
    onedarkpro: "One Dark Pro",
    orng: "Orng",
    "osaka-jade": "Osaka Jade",
    palenight: "Palenight",
    rosepine: "Rose Pine",
    shadesofpurple: "Shades of Purple",
    solarized: "Solarized",
    synthwave84: "Synthwave '84",
    tokyonight: "Tokyonight",
    vercel: "Vercel",
    vesper: "Vesper",
    zenburn: "Zenburn",
  }),
)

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

function drop(key: string) {
  try {
    localStorage.removeItem(key)
  } catch {}
}

function readScheme(): ColorScheme {
  const value = read(STORAGE_KEYS.COLOR_SCHEME)

  return value === "light" || value === "dark" || value === "system" ? value : "light"
}

function clear() {
  drop(STORAGE_KEYS.THEME_CSS_LIGHT)
  drop(STORAGE_KEYS.THEME_CSS_DARK)
}

function ensureThemeStyleElement(): HTMLStyleElement {
  const existing = document.getElementById(THEME_STYLE_ID)

  if (existing instanceof HTMLStyleElement) return existing
  const element = document.createElement("style")
  element.id = THEME_STYLE_ID
  document.head.appendChild(element)

  return element
}

function getSystemMode(): "light" | "dark" {
  return globalThis.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light"
}

function applyThemeCss(theme: DesktopTheme | undefined, themeId: string, mode: "light" | "dark") {
  const root = document.documentElement

  root.dataset.theme = themeId
  root.dataset.colorScheme = mode

  // The default theme is the static stylesheet: injecting its tokens again would make two sources for one palette.
  // Drop any rule left by another theme before reading the colour the sheet resolves for this scheme.
  if (themeId === "oc-2") {
    document.getElementById(THEME_STYLE_ID)?.remove()
    document.getElementById("oc-theme-preload")?.remove()
    setThemeColor(getComputedStyle(root).getPropertyValue("--v2-background-bg-deep").trim())

    return
  }

  if (!theme) return

  const isDark = mode === "dark"
  const variant = isDark ? theme.dark : theme.light
  const css = themeToCss(resolveThemeVariant(variant, isDark))
  const v2Tokens = resolveThemeVariantV2(variant, isDark)
  const v2 = themeV2ToCss(v2Tokens)

  write(isDark ? STORAGE_KEYS.THEME_CSS_DARK : STORAGE_KEYS.THEME_CSS_LIGHT, `${css}\n  ${v2}`)

  document.getElementById("oc-theme-preload")?.remove()
  ensureThemeStyleElement().textContent = `:root {
  color-scheme: ${mode};
  --text-mix-blend-mode: ${isDark ? "plus-lighter" : "multiply"};
  ${css}
  ${v2}
}`

  setThemeColor(resolveToken(v2Tokens, "v2-background-bg-deep"))
}

function setThemeColor(color: string | undefined) {
  if (!color) return
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", color)
}

function resolveToken(tokens: Record<string, string>, name: string, depth = 0): string | undefined {
  const value = tokens[name]

  if (!value || depth > 8) return undefined
  const reference = /^var\(--([\w-]+)\)$/.exec(value)

  return reference ? resolveToken(tokens, reference[1]!, depth + 1) : value
}

function cacheThemeVariants(theme: DesktopTheme, themeId: string) {
  if (themeId === "oc-2") return

  for (const mode of ["light", "dark"] as const) {
    const isDark = mode === "dark"
    const variant = isDark ? theme.dark : theme.light
    const tokens = resolveThemeVariant(variant, isDark)
    const css = themeToCss(tokens)
    const v2 = themeV2ToCss(resolveThemeVariantV2(variant, isDark))
    write(isDark ? STORAGE_KEYS.THEME_CSS_DARK : STORAGE_KEYS.THEME_CSS_LIGHT, `${css}\n  ${v2}`)
  }
}

export const { use: useTheme, provider: ThemeProvider } = createSimpleContext({
  name: "Theme",
  init: (props: {
    defaultTheme?: string
    /** The only theme the window shows: neither a stored choice nor a registered one replaces it. */
    lockTheme?: string
    /** The window shows the theme: its colors, or until a registered theme arrives, those cached from the last run. */
    onThemeApplied?: (mode: "light" | "dark", scheme: ColorScheme) => void
  }) => {
    // An id no theme has yet stays selected until `settle`: a registered theme can arrive after startup.
    const themeId = props.lockTheme ?? (read(STORAGE_KEYS.THEME_ID) || props.defaultTheme || "oc-2")
    const colorScheme = readScheme()
    const mode = colorScheme === "system" ? getSystemMode() : colorScheme

    const [store, setStore] = createStore<ThemeState>({
      // The default theme's palette lives in the static stylesheet; only registered themes load into the store.
      themes: {},
      themeId,
      colorScheme,
      mode,
      previewThemeId: null,
      previewScheme: null,
      settled: false,
    })

    // The selected theme, or the default while it is not loaded, registered or coming.
    const active = createMemo(() => {
      const id = store.themeId

      return knownThemes().has(id) || store.themes[id] || !store.settled ? id : "oc-2"
    })

    const loads = new Map<string, Promise<DesktopTheme | undefined>>()

    const load = (id: string) => {
      const next = id

      if (!next) return Promise.resolve(undefined)
      const hit = store.themes[next]

      if (hit) return Promise.resolve(hit)
      const pending = loads.get(next)

      if (pending) return pending
      const file = getFiles()[`./themes/${next}.json`]

      if (!file) return Promise.resolve(undefined)

      const task = file()
        .then((mod) => {
          const theme = mod.default
          setStore("themes", next, theme)

          return theme
        })
        .finally(() => {
          loads.delete(next)
        })

      loads.set(next, task)

      return task
    }

    const applyTheme = (
      theme: DesktopTheme | undefined,
      themeId: string,
      mode: "light" | "dark",
      scheme: ColorScheme,
    ) => {
      applyThemeCss(theme, themeId, mode)
      props.onThemeApplied?.(mode, scheme)
    }

    const name = (id: string) => store.themes[id]?.name ?? names.get(id) ?? id

    // Bundled and registered themes in one list, alphabetical by name.
    const ids = () =>
      [...themeIDs(), ...Object.keys(store.themes).filter((id) => !knownThemes().has(id))].toSorted((a, b) =>
        name(a).localeCompare(name(b), undefined, { sensitivity: "base" }),
      )

    const loadThemes = () => Promise.all(themeIDs().map(load)).then(() => store.themes)

    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEYS.THEME_ID && e.newValue && !props.lockTheme) {
        const next = e.newValue
        setStore("themeId", next)

        if (next === "oc-2") {
          clear()

          return
        }

        void load(next).then((theme) => {
          if (!theme || store.themeId !== next) return
          cacheThemeVariants(theme, next)
        })
      }

      if (e.key === STORAGE_KEYS.COLOR_SCHEME && e.newValue) {
        const scheme = readScheme()
        setStore("colorScheme", scheme)
        setStore("mode", scheme === "system" ? getSystemMode() : scheme)
      }
    }

    onMount(() => {
      // The next start's preload reads this key, so store the locked theme once instead of leaving an older choice.
      if (props.lockTheme) write(STORAGE_KEYS.THEME_ID, props.lockTheme)
      makeEventListener(window, "storage", onStorage)

      const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)")

      const onMedia = () => {
        if (store.colorScheme !== "system") return
        setStore("mode", getSystemMode())
      }

      makeEventListener(mediaQuery, "change", onMedia)

      const savedTheme = props.lockTheme ?? (read(STORAGE_KEYS.THEME_ID) || props.defaultTheme || "oc-2")
      const savedScheme = readScheme()

      if (savedTheme !== store.themeId) setStore("themeId", savedTheme)

      if (savedScheme !== store.colorScheme) setStore("colorScheme", savedScheme)
      setStore("mode", savedScheme === "system" ? getSystemMode() : savedScheme)
      void load(savedTheme).then((theme) => {
        if (!theme || store.themeId !== savedTheme) return
        cacheThemeVariants(theme, savedTheme)
      })
    })

    createEffect(() => {
      const id = active()
      const theme = store.themes[id]

      if (!theme && id !== "oc-2") {
        // A bundled theme is loading: keep what is on screen until it arrives.
        if (knownThemes().has(id)) return
        // A registered theme may still arrive: the colors cached from the last run stay on screen meanwhile.
        props.onThemeApplied?.(store.mode, store.colorScheme)

        return
      }

      // The selected theme is gone, so the next start paints the default theme instead of its cached colors. The
      // choice stays stored and returns with the theme.
      if (id !== store.themeId) clear()
      applyTheme(theme, id, store.mode, store.colorScheme)
    })

    /** Resolves false and keeps the previous theme when the selection cannot be applied. */
    const setTheme = async (id: string) => {
      if (props.lockTheme) return id === props.lockTheme
      const next = id
      const previous = store.themeId

      if (!next) {
        console.warn(`Theme "${id}" not found`)

        return false
      }

      if (next !== "oc-2" && !knownThemes().has(next) && !store.themes[next]) {
        console.warn(`Theme "${id}" not found`)

        return false
      }

      setStore("themeId", next)

      if (next === "oc-2") {
        write(STORAGE_KEYS.THEME_ID, next)
        clear()

        return true
      }

      const theme = await load(next)

      // A newer selection owns the slot by now, so this result no longer decides what shows.
      if (store.themeId !== next) return true

      // The theme never loaded: go back to the one on screen instead of leaving a name that did not apply.
      if (!theme) {
        setStore("themeId", previous)

        return false
      }

      cacheThemeVariants(theme, next)
      write(STORAGE_KEYS.THEME_ID, next)

      return true
    }

    const setColorScheme = (scheme: ColorScheme) => {
      setStore("colorScheme", scheme)
      write(STORAGE_KEYS.COLOR_SCHEME, scheme)
      setStore("mode", scheme === "system" ? getSystemMode() : scheme)
    }

    return {
      themeId: active,
      colorScheme: () => store.colorScheme,
      mode: () => store.mode,
      ids,
      name,
      loadThemes,
      themes: () => store.themes,
      setTheme,
      setColorScheme,
      /** Lists a theme beside the bundled ones until the returned function withdraws it. */
      registerTheme: (theme: DesktopTheme) => {
        setStore("themes", theme.id, theme)

        return () => {
          // A theme registered again under the same id replaces this one; leave it.
          if (unwrap(store.themes)[theme.id] !== theme) return
          setStore(
            "themes",
            produce((themes) => {
              delete themes[theme.id]
            }),
          )
        }
      },
      /**
       * Every theme source has registered what it will: a selected theme that is still missing is not coming, so the
       * window shows the default theme and keeps the choice for when it returns.
       */
      settle: () => setStore("settled", true),
      previewTheme: (id: string) => {
        const next = id

        if (!next) return

        if (next !== "oc-2" && !knownThemes().has(next) && !store.themes[next]) return
        setStore("previewThemeId", next)
        void load(next).then((theme) => {
          if ((!theme && next !== "oc-2") || store.previewThemeId !== next) return

          const mode = store.previewScheme
            ? store.previewScheme === "system"
              ? getSystemMode()
              : store.previewScheme
            : store.mode

          applyTheme(theme, next, mode, store.previewScheme ?? store.colorScheme)
        })
      },
      previewColorScheme: (scheme: ColorScheme) => {
        setStore("previewScheme", scheme)
        const mode = scheme === "system" ? getSystemMode() : scheme
        const id = store.previewThemeId ?? active()
        void load(id).then((theme) => {
          if (!theme && id !== "oc-2") return

          if ((store.previewThemeId ?? active()) !== id) return

          if (store.previewScheme !== scheme) return
          applyTheme(theme, id, mode, scheme)
        })
      },
      commitPreview: () => {
        if (store.previewThemeId) {
          // The theme is already on screen from the preview; this only settles the selection.
          void setTheme(store.previewThemeId)
        }

        if (store.previewScheme) {
          setColorScheme(store.previewScheme)
        }

        setStore("previewThemeId", null)
        setStore("previewScheme", null)
      },
      cancelPreview: () => {
        setStore("previewThemeId", null)
        setStore("previewScheme", null)
        const id = active()
        void load(id).then((theme) => {
          if ((!theme && id !== "oc-2") || active() !== id) return
          applyTheme(theme, id, store.mode, store.colorScheme)
        })
      },
    }
  },
})
