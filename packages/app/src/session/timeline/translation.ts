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
