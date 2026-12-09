export type MentionType = "file" | "reference" | "agent" | "skill" | "session"

/**
 * The one table both renderers read: the composer writes `data-mention`, the answer page writes
 * `data-highlight`, and `components/mention.css` maps both attributes to one color per kind.
 */
export const MentionKinds = {
  file: { composer: "file", answer: "file" },
  reference: { composer: "reference", answer: "reference" },
  agent: { composer: "agent", answer: "agent" },
  skill: { composer: "skill", answer: "skill" },
  session: { composer: "session", answer: "session" },
} as const satisfies Record<MentionType, { composer: string; answer: string }>

/** A directory reference is a file part carrying the directory mime; both renderers must agree on that mapping. */
export function fileMentionType(mime: string | undefined): Extract<MentionType, "file" | "reference"> {
  return mime === "application/x-directory" ? MentionKinds.reference.answer : MentionKinds.file.answer
}

/** The composer's part kind as the shared mention kind; text and attachments are not mentions. */
export function mentionType(part: { type: string; mime?: string }): MentionType | undefined {
  if (part.type === "file") return fileMentionType(part.mime)
  if (part.type === "agent" || part.type === "skill" || part.type === "session") return MentionKinds[part.type].composer
  return undefined
}
