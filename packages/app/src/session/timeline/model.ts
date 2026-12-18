import { createMemo, createResource, type Accessor } from "solid-js"
import type { SessionMessageInfo } from "@vulkara/client/promise"
import { useData } from "@/runtime/server/current"
import { getSessionMessageHandoff } from "@/session/handoff"
import type { SessionModel } from "../model"

const leadingTurnPageDelay = 200

const leadingTurnPageLimit = 3

// A leading turn can span many rows; catch it up in larger pages so the backfill is a round trip or two, not one per
// screenful.
const leadingTurnRowLimit = 100

// One scroll reads a stretch of history, not a single turn: every insert restyles the whole document, so paging one
// turn at a time would restyle it once per turn for the same distance scrolled.
const historyScrollRows = 240

// The store preserves the transcript array across prepends and tab switches, and replaces it on eviction.
// Remember the original turn so interrupted enrichment can resume without chasing newly prepended turns.
const enrichmentTurns = new WeakMap<SessionMessageInfo[], string>()

export function createTimelineModel(input: { session: Pick<SessionModel, "identity" | "history" | "ownership"> }) {
  const data = useData()

  const [resource] = createResource(
    () => input.session.identity.sessionID(),
    async (id) => {
      if (!id) return
      const owner = input.session.ownership.capture()
      const transcript = data.session.message.sync(id)
      // Opening loads one page, so its leading turn can start mid-way: the reader then sees a settled turn header
      // above a reply whose prompt was never loaded. Fill that turn in the background after the first view has landed;
      // starting a page while the timeline's landing gate is measuring holds the gate shut and delays the reveal.
      void transcript
        .then(async () => {
          if (!owner.current()) return
          await new Promise((resolve) => setTimeout(resolve, leadingTurnPageDelay))

          if (!owner.current()) return

          return enrichLeadingTurn({
            current: owner.current,
            messages: () => data.session.message.list(id),
            more: () => data.session.message.more(id),
            loading: () => data.session.message.loading(id),
            loadMore: () => data.session.message.loadMore(id, { limit: leadingTurnRowLimit }),
            maxPages: leadingTurnPageLimit,
          })
        })
        .catch(() => undefined)
      await Promise.all([transcript, data.session.pending.sync(id)])

      return id
    },
  )

  const ready = createMemo(() => {
    const id = input.session.identity.sessionID()

    if (!id || (!resource.loading && resource.latest === id)) return true

    // Only a transcript whose first read has settled is complete enough to show. Live events can insert the
    // running step before the history read answers; rendering that tail alone shows the session as a single
    // step with every earlier message missing until the read lands. Undelivered inbox rows load with the inbox,
    // not the transcript, so a first prompt shows through its handoff instead.
    return data.session.message.settled(id) || !!getSessionMessageHandoff(input.session.identity.sessionKey())
  })

  const more = () => {
    const id = input.session.identity.sessionID()

    return id ? data.session.message.more(id) : false
  }

  return {
    history: {
      loadMore: (id: string, signal: AbortSignal) =>
        data.session.message.loadMore(id, { signal, turnRows: historyScrollRows }),
      more,
      /** The unloaded rows a restore left between its anchor page and the newest window. */
      gap: () => {
        const id = input.session.identity.sessionID()

        return id ? data.session.message.gap(id) : undefined
      },
      loadNewer: (id: string, signal: AbortSignal) => data.session.message.loadNewer(id, { signal }),
    },
    lastUserMessage: input.session.history.lastUserMessage,
    messages: input.session.history.messages,
    ready,
    resource,
    visibleUserMessages: input.session.history.visibleUserMessages,
  }
}

export async function enrichLeadingTurn(input: {
  current: Accessor<boolean>
  messages: Accessor<SessionMessageInfo[]>
  more: Accessor<boolean>
  loading: Accessor<boolean>
  loadMore: () => Promise<void>
  maxPages: number
}) {
  const messages = input.messages()

  if (!input.current()) return
  const assistant = enrichmentTurns.get(messages) ?? messages.find((message) => message.type === "assistant")?.id

  if (!assistant) return
  enrichmentTurns.set(messages, assistant)

  const load = async (pages: number): Promise<void> => {
    if (
      !input.current() ||
      pages >= input.maxPages ||
      !leadingTurnNeedsParent(input.messages(), assistant) ||
      !input.more() ||
      input.loading()
    )
      return

    await input.loadMore()

    return load(pages + 1)
  }

  return load(0)
}

function leadingTurnNeedsParent(messages: SessionMessageInfo[], id: string) {
  // Older pages can start mid-turn too; only complete the turn that was visible on entry.
  const assistant = messages.findIndex((message) => message.id === id)

  if (assistant === -1) return false
  const boundary = messages.findIndex((message) => message.type === "user" || message.type === "shell")

  return boundary === -1 || assistant < boundary
}
