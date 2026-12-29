import { batch, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import { showToast } from "@vulkara/ui/toast"
import { uuid } from "@vulkara/util/uuid"
import type { MountedSession, SetupContext } from "@vulkara/vkx/gui"
import type Btw from "./index"

const instructions = [
  "The user is asking a quick side question about the conversation so far.",
  "Answer directly and concisely in markdown from what you already know.",
  "Do not call any tools and do not take any actions.",
].join(" ")

type ChatModel = { providerID: string; id: string; variant?: string }

type Turn = {
  id: string
  question: string
  answer?: string
  agent?: string
  model?: ChatModel
  created?: number
  duration?: number
}

type Chat = { id: string; title?: string; turns: Turn[] }

/** Side conversations per session, one tab each, stored until the tab closes. */
export function createBtw(ctx: SetupContext<typeof Btw>) {
  const controllers = new Map<string, AbortController>()
  const [requests, setRequests] = createStore<{ pending: string[] }>({ pending: [] })
  const saved = (session: MountedSession) => ctx.stores.chats(session)

  const stop = (id: string) => {
    controllers.get(id)?.abort()
    controllers.delete(id)
    setRequests("pending", (list) => list.filter((item) => item !== id))
  }

  // In-flight turns keep running when the user leaves their session and answer into its store; only a reload,
  // closing the tab or disposing the plugin abandons one, which leaves it retryable.
  onCleanup(() => Array.from(controllers.keys()).forEach(stop))

  // Older stores kept one question/answer per chat; read them as a one-turn chat. Writes upgrade the stored record.
  const legacyTurns = (found: {
    id: string
    question?: string
    answer?: string
    created?: number
    agent?: string
    model?: ChatModel
    duration?: number
  }): Turn[] =>
    found.question || found.answer
      ? [
          {
            id: found.id,
            question: found.question ?? "",
            answer: found.answer,
            created: found.created,
            agent: found.agent,
            model: found.model,
            duration: found.duration,
          },
        ]
      : []

  const entry = (session: MountedSession, id: string): Chat | undefined => {
    const found = saved(session).value?.chats.find((item) => item.id === id)

    if (!found) return undefined

    if (found.turns) return { id: found.id, title: found.title, turns: [...found.turns] }

    return { id: found.id, title: found.title ?? found.question, turns: legacyTurns(found) }
  }

  const upgrade = (draft: {
    id: string
    title?: string
    turns?: Turn[]
    question?: string
    answer?: string
    created?: number
    agent?: string
    model?: ChatModel
    duration?: number
  }): Turn[] => {
    draft.turns ??= legacyTurns(draft)
    draft.title ??= draft.question

    return draft.turns
  }

  const pending = (id: string) => requests.pending.includes(id)

  const selection = (session: MountedSession) => {
    const info = session.id ? session.server.data.session.get(session.id) : undefined
    const messages = session.id ? session.server.data.session.message.list(session.id) : []

    const lastAgent = messages.findLast(
      (item) => item.type === "assistant" || item.type === "agent-switched",
    )

    const lastModel = messages.findLast(
      (item) => item.type === "assistant" || item.type === "model-switched",
    )

    const agent = info?.agent ?? (lastAgent?.type === "assistant" || lastAgent?.type === "agent-switched" ? lastAgent.agent : undefined)
    const model = info?.model ?? (lastModel?.type === "assistant" || lastModel?.type === "model-switched" ? lastModel.model : undefined)

    return {
      agent,
      model: model ? { providerID: model.providerID, id: model.id, variant: model.variant } : undefined,
    }
  }

  const transcript = (turns: Turn[], question: string) => {
    const prior = turns.flatMap((turn) =>
      turn.answer === undefined ? [] : [`User: ${turn.question}`, `Assistant:\n${turn.answer}`],
    )

    if (prior.length === 0) return [instructions, question].join("\n\n")

    return [instructions, "Earlier in this side conversation:", prior.join("\n\n"), `User: ${question}`].join("\n\n")
  }

  // Takes the question rather than reading it back, because a new chat's write may still wait for the store to load.
  const generate = (session: MountedSession, id: string, turnID: string, question: string, history: Turn[]) => {
    if (pending(id)) return

    const store = saved(session)
    const controller = new AbortController()
    const started = Date.now()
    const current = selection(session)
    controllers.set(id, controller)
    setRequests("pending", (list) => [...list, id])

    return session.server.client.session
      .generate({ sessionID: session.id, prompt: transcript(history, question) }, { signal: controller.signal })
      .then((result) => {
        if (ctx.signal.aborted || controller.signal.aborted) return
        const duration = Math.max(0, Date.now() - started)

        store.update((draft) => {
          const found = draft.chats.find((item) => item.id === id)

          if (!found) return
          const turns = upgrade(found)
          const turn = turns.find((item) => item.id === turnID)

          if (!turn) return
          turn.answer = result.text.trim()
          turn.duration = duration

          if (current.agent) turn.agent = current.agent

          if (current.model) turn.model = current.model
        })
      })
      // A missing answer is the retry state; no transient error flag is stored.
      .catch(() => undefined)
      .finally(() => {
        if (controllers.get(id) === controller) stop(id)
      })
  }

  const ask = (value?: string) => {
    const question = value?.trim()

    if (!question) {
      showToast({ title: ctx.t("question.required") })

      return
    }

    const session = ctx.sessions.current()

    if (!session?.id) return

    const id = uuid()
    const current = selection(session)

    const turn: Turn = {
      id,
      question,
      created: Date.now(),
      agent: current.agent,
      model: current.model,
    }

    // Desktop storage loads asynchronously. A write before load queues and lands in the same batch that marks the
    // store ready, and the panel keeps a tab hidden until then, so the chat and its tab need not wait. The session's
    // store lives while its tab stays open, so leaving the session first still records the chat.
    batch(() => {
      saved(session).update((draft) => {
        draft.chats.push({ id, title: question, turns: [turn] })
      })
      ctx.layout.open(`${ctx.id}:${id}`, session, { tab: "select" })
    })
    void generate(session, id, id, question, [])
  }

  return {
    ask,
    saved,
    pending,
    entry,
    answer: (session: MountedSession, id: string, turnID: string) =>
      entry(session, id)?.turns.find((item) => item.id === turnID)?.answer,
    error: (session: MountedSession, id: string, turnID: string) => {
      const item = entry(session, id)?.turns.find((turn) => turn.id === turnID)

      return !!item && item.answer === undefined && !pending(id)
    },
    /** Appends a turn to an existing chat and answers it with the earlier turns as context. */
    follow: (session: MountedSession, id: string, value: string) => {
      const question = value.trim()

      if (!question || pending(id)) return

      const current = entry(session, id)

      if (!current) return

      const selectionNow = selection(session)

      const turn: Turn = {
        id: uuid(),
        question,
        created: Date.now(),
        agent: selectionNow.agent,
        model: selectionNow.model,
      }

      const history = current.turns.filter((item) => item.answer !== undefined)

      saved(session).update((draft) => {
        const found = draft.chats.find((item) => item.id === id)

        if (!found) return
        upgrade(found).push(turn)
        // A migrated chat might have had no usable question; the first real one names the tab.
        found.title ??= question
      })
      void generate(session, id, turn.id, question, history)
    },
    retry: (session: MountedSession, id: string, turnID: string) => {
      const current = entry(session, id)
      const turn = current?.turns.find((item) => item.id === turnID)

      if (!current || !turn) return

      const index = current.turns.findIndex((item) => item.id === turnID)

      const history = current.turns.slice(0, index).filter((item) => item.answer !== undefined)
      void generate(session, id, turnID, turn.question, history)
    },
    /** Closing a tab forgets its chat. */
    remove: (session: MountedSession, id: string) => {
      stop(id)
      saved(session).update((draft) => {
        draft.chats = draft.chats.filter((item) => item.id !== id)
      })
    },
  }
}

export type BtwModel = ReturnType<typeof createBtw>
