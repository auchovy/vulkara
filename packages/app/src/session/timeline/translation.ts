import { Option, Schema } from "effect"
import type { Locale } from "@/runtime/i18n/language"

const LANGUAGE_NAMES = { zh: "Simplified Chinese", en: "English" } as const

function looksChinese(text: string) {
  const cjk = text.match(/[\u3400-\u9fff]/g)?.length ?? 0
  const latin = text.match(/[A-Za-z]/g)?.length ?? 0

  // English words average about five letters, so one CJK character weighs as much as a word rather than a letter;
  // otherwise Chinese prose full of English terms (small, generate.text) reads as English.
  return cjk > 0 && cjk * 5 > latin
}

/** A selection already in the interface language goes to the other one, so the button always produces something new. */
function targetLocale(locale: Locale, text: string) {
  const uiChinese = locale === "zh"
  const target = uiChinese === looksChinese(text) ? !uiChinese : uiChinese

  return target ? "zh" : "en"
}

// PMT ISSUE: the timeline selection toolbar offers translation beside Quote through a small-model generate.text call
// instead of making the user quote the text and ask the conversation's model to translate it.
export function translationPrompt(text: string, locale: Locale) {
  const target = LANGUAGE_NAMES[targetLocale(locale, text)]

  return [
    `Translate the text between <text> tags into ${target}.`,
    "Return only the translation, without explanations, notes, or surrounding quotation marks.",
    "Preserve the line breaks, Markdown, code, placeholders, and formatting of the original.",
    "",
    "<text>",
    text,
    "</text>",
  ].join("\n")
}

// PMT ISSUE [261228]: repeated selections should reuse a cached translation instead of calling the model again.
const TRANSLATION_KV_PREFIX = "vulkara.translation:"

// PMT ISSUE [261228]: bound the local KV so translations never exhaust the storage quota.
const TRANSLATION_KV_LIMIT = 200

const TranslationEntry = Schema.Struct({
  source: Schema.String,
  locale: Schema.String,
  text: Schema.String,
  at: Schema.Number,
})

type TranslationEntry = typeof TranslationEntry.Type

const decodeTranslationEntry = Schema.decodeUnknownOption(Schema.fromJsonString(TranslationEntry))

// PMT ISSUE [261228]: hash the selected text into a short stable KV key; the entry still keeps the source for collision checks.
function translationKey(text: string, locale: Locale) {
  let hash = 0x811c9dc5

  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }

  return `${TRANSLATION_KV_PREFIX}${locale}:${(hash >>> 0).toString(16)}`
}

// PMT ISSUE [261228]: a cache hit must return before any generate call leaves the client.
export async function translateSelection(
  text: string,
  locale: Locale,
  generate: (prompt: string) => Promise<string>,
) {
  const key = translationKey(text, locale)
  const cached = readTranslation(key, text, locale)

  if (cached !== undefined) return cached

  const result = await generate(translationPrompt(text, locale))

  storeTranslation(key, { source: text, locale, text: result, at: Date.now() })

  return result
}

// PMT ISSUE [261228]: read the local KV entry, validating text and locale so a hash collision never shows another translation.
function readTranslation(key: string, text: string, locale: Locale) {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- probing for a browser global
  if (typeof localStorage === "undefined") return undefined
  const raw = localStorage.getItem(key)

  if (raw === null) return undefined
  const entry = Option.getOrUndefined(decodeTranslationEntry(raw))

  if (entry?.source === text && entry.locale === locale) return entry.text

  return undefined
}

// PMT ISSUE [261228]: write the local KV entry, evicting the oldest translation once the cache reaches its limit.
function storeTranslation(key: string, entry: TranslationEntry) {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- probing for a browser global
  if (typeof localStorage === "undefined") return

  try {
    if (localStorage.getItem(key) === null) evictTranslations()
    localStorage.setItem(key, JSON.stringify(entry))
  } catch {
    // A full or unavailable storage leaves the translation uncached; the result is still returned.
  }
}

// PMT ISSUE [261228]: prune the oldest entries by timestamp before adding one more translation.
function evictTranslations() {
  const entries: { key: string; at: number }[] = []

  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index)

    if (!key?.startsWith(TRANSLATION_KV_PREFIX)) continue
    const raw = localStorage.getItem(key)
    const entry = raw === null ? undefined : Option.getOrUndefined(decodeTranslationEntry(raw))

    entries.push({ key, at: entry?.at ?? 0 })
  }

  if (entries.length < TRANSLATION_KV_LIMIT) return
  entries.sort((left, right) => left.at - right.at)

  for (const entry of entries.slice(0, entries.length - TRANSLATION_KV_LIMIT + 1)) localStorage.removeItem(entry.key)
}
