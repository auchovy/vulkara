export * as SegmentSplit from "./segment-split.js"

/**
 * Which segment a transcript message belongs to: history or message.
 *
 * The split follows what the model has already read rather than the shape of a turn: every message a
 * request has carried is history, and only the newest one is what the next request reads for the first
 * time. Splitting per turn instead put a whole running turn in the message segment, including the steps
 * it had already sent, so a long turn read as if none of it were history.
 */

/** One message as the panel orders it: durable order, oldest first. */
export type Entry = { readonly id: string; readonly type: string; readonly text: string }

/**
 * The newest message is the one still waiting to be read. Everything before it has been sent, so it is
 * history.
 */
export const split = <T extends Entry>(messages: ReadonlyArray<T>) => ({
  settled: messages.slice(0, -1),
  latest: messages.slice(-1),
})

/**
 * One group per user message, mirroring the server's grouping so the two never disagree. A message before
 * any user message (a checkpoint, a system notice) forms its own group.
 *
 * Grouping is a reading aid only: the history/message split above is decided per message, because that is the
 * granularity the model reads at.
 */
export const group = <T extends Entry>(messages: ReadonlyArray<T>) =>
  messages.reduce<Array<{ id: string; label: string; messages: Array<T> }>>((groups, message) => {
    if (message.type === "user") {
      groups.push({ id: message.id, label: message.text, messages: [message] })
      return groups
    }
    const current = groups.at(-1)
    if (!current) {
      groups.push({ id: message.id, label: message.text, messages: [message] })
      return groups
    }
    current.messages.push(message)
    return groups
  }, [])
