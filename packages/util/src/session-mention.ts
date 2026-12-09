export type SessionMention = { id: `ses_${string}` }

export type SessionLink = SessionMention & {
  /** The written label, usually `@Title`. */
  label: string
  /** The stable `@session:<id>` source the link points at. */
  source: string
  start: number
  end: number
}

// Match complete generated IDs only, including while an assistant is streaming one.
const pattern = /(?<![\w/:@-])(?:@session:)?(ses_[A-Za-z0-9]{26})(?![\w/-])/g

// `[@Title](@session:ses_…)` keeps the name a prompt was sent with while still carrying the stable id.
const linkPattern = /\[([^\]\n]+)\]\(@session:(ses_[A-Za-z0-9]{26})(?:\s+"[^"]*")?\)/g

export function sessionMentions(text: string) {
  return Array.from(text.matchAll(pattern), (match) => ({
    // SAFETY: the capture above requires the session prefix and a complete generated suffix.
    id: match[1] as SessionMention["id"],
    text: match[0],
    start: match.index,
    end: match.index + match[0].length,
  }))
}

export function sessionLinks(text: string) {
  return Array.from(text.matchAll(linkPattern), (match): SessionLink => {
    // SAFETY: the pattern requires a complete generated id in its own capture group.
    const id = match[2] as SessionMention["id"]

    return {
      id,
      label: match[1],
      source: `@session:${id}`,
      start: match.index,
      end: match.index + match[0].length,
    }
  })
}

/** Drops the product's own `[@label](@session:…)` links so prose detection does not read them as written markdown. */
export function stripSessionLinks(text: string) {
  return text.replace(linkPattern, "")
}


export function parseSessionMention(text: string): SessionMention | undefined {
  const match = sessionMentions(text)[0]

  return match?.text === text ? { id: match.id } : undefined
}

export function serializeSessionMention(mention: SessionMention) {
  return `@session:${mention.id}`
}
