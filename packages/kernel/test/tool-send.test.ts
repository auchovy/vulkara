import { describe, expect } from "bun:test"
import { DateTime, Effect, Stream } from "effect"
import { AppNodeBuilder } from "@vulkara/kernel/effect/app-node-builder"
import { LayerNode } from "@vulkara/util/effect/layer-node"
import { FSUtil } from "@vulkara/util/fs-util"
import { Image } from "@vulkara/kernel/image"
import { Permission } from "@vulkara/kernel/permission"
import { Session } from "@vulkara/kernel/session"
import { SessionSchema } from "@vulkara/kernel/session/schema"
import { Tool } from "@vulkara/kernel/tool"
import { SendTool } from "@vulkara/kernel/tool/plugin/send"
import { SendInboxTool } from "@vulkara/kernel/tool/plugin/sendinbox"
import { AbsolutePath } from "@vulkara/kernel/schema"
import { Money } from "@vulkara/schema/money"
import { Project } from "@vulkara/schema/project"
import { SessionInbox } from "@vulkara/schema/session-inbox"
import { SessionMessage } from "@vulkara/schema/session-message"
import { testEffect } from "./lib/effect"
import { imagePassthrough } from "./lib/image"
import { permissionLayer } from "./lib/permission"
import { executeTool, registerToolPlugin, toolIdentity } from "./lib/tool"

const id = (suffix: string) => Session.ID.make(`ses_${suffix.padEnd(26, "0")}`)
const selfID = id("self")
const targetID = id("target")
const duplicateID = id("duplicate")
const uniqueID = id("unique")
const sealedID = id("sealed")
const deliveredID = SessionMessage.ID.make("msg_sent")
const at = DateTime.makeUnsafe(0)

const it = testEffect(
  AppNodeBuilder.build(LayerNode.group([Tool.node, FSUtil.node]), [
    Image.node.replace(imagePassthrough),
    Permission.node.replace(permissionLayer()),
  ]),
)

const session = (id: Session.ID, title: string, directory = "/project", archived = false) =>
  SessionSchema.Info.make({
    id,
    projectID: Project.ID.make("prj_send"),
    cost: Money.USD.zero,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: archived ? { created: at, updated: at, archived: at } : { created: at, updated: at },
    title,
    location: { directory: AbsolutePath.make(directory) },
  })

type Prompt = {
  id?: SessionMessage.ID
  sessionID: Session.ID
  text: string
  files?: readonly { uri: string; name?: string; description?: string }[]
  metadata?: Record<string, unknown>
  delivery?: SessionInbox.Delivery
  resume?: boolean
}

const setup = (directory = "/project") =>
  Effect.gen(function* () {
    const prompts: Prompt[] = []
    const asserts: unknown[] = []
    const interruptions: Session.ID[] = []
    const sessions = [
      session(targetID, "Reviewer"),
      session(duplicateID, "Reviewer"),
      session(uniqueID, "Docs"),
      session(sealedID, "Sealed", "/project", true),
    ]
    const self = session(selfID, "Build", directory)

    const assert = (input: unknown) =>
      Effect.sync(() => {
        asserts.push(input)
      })
    const overrides = {
      event: { subscribe: () => Stream.empty },
      session: {
        get: ({ sessionID }: { sessionID: Session.ID }) =>
          sessionID === self.id
            ? Effect.succeed(self)
            : Effect.succeed(sessions.find((session) => session.id === sessionID)).pipe(
                Effect.flatMap((session) =>
                  session ? Effect.succeed(session) : Effect.fail(new Error(`Session not found: ${sessionID}`)),
                ),
              ),
        list: (input?: { search?: string }) =>
          Effect.succeed({
            data: sessions.filter((session) => !input?.search || session.title === input.search),
            cursor: {},
          }),
        prompt: (input: Prompt) =>
          Effect.sync(() => {
            prompts.push(input)
            return SessionInbox.User.make({
              id: input.id ?? deliveredID,
              sessionID: input.sessionID,
              payload: { text: input.text, metadata: input.metadata },
              delivery: input.delivery ?? "kinbox",
              time: { created: at },
            })
          }),
        interrupt: ({ sessionID }: { sessionID: Session.ID }) =>
          Effect.sync(() => {
            interruptions.push(sessionID)
            return { interrupted: true }
          }),
        inbox: {
          list: () =>
            Effect.succeed([
              SessionInbox.User.make({
                id: SessionMessage.ID.make("msg_mine"),
                sessionID: targetID,
                payload: { text: "instruction", metadata: { delivery: { from: { sessionID: selfID } } } },
                delivery: "kinbox",
                time: { created: at },
              }),
              SessionInbox.User.make({
                id: SessionMessage.ID.make("msg_person"),
                sessionID: targetID,
                payload: { text: "instruction" },
                delivery: "kinbox",
                time: { created: at },
              }),
            ]),
          cancel: () => Effect.void,
          update: () => Effect.void,
        },
      },
    }

    yield* registerToolPlugin(SendTool.Plugin, overrides).pipe(
      Effect.provide(permissionLayer({ assert })),
    )
    yield* registerToolPlugin(SendInboxTool.Plugin, overrides).pipe(
      Effect.provide(permissionLayer({ assert })),
    )

    return { registry: yield* Tool.Service, prompts, asserts, interruptions }
  })

const call = (registry: Tool.Interface, tool: string, input: unknown, sessionID = selfID) =>
  executeTool(registry, {
    sessionID,
    ...toolIdentity,
    call: { type: "tool-call", id: `call-${tool}`, name: tool, input },
  })

describe("SendTool", () => {
  it.effect("delivers at the next step boundary with a readable envelope", () =>
    Effect.gen(function* () {
      const { registry, prompts, asserts, interruptions } = yield* setup()

      const result = yield* call(registry, "send", { to: targetID, text: "Check the failing build." })

      expect(result.status).toBe("completed")
      expect(result.output).toMatchObject({ sessionID: targetID, delivery: "steer", interrupted: false })
      const messageID = result.output?.messageID
      expect(messageID).toBeString()
      expect(messageID).toBe(prompts[0]?.id ?? "")
      expect(asserts).toMatchObject([{ action: "send", resources: [targetID] }])
      expect(interruptions).toEqual([])
      expect(prompts).toHaveLength(1)
      expect(prompts[0]).toMatchObject({ sessionID: targetID, delivery: "steer", resume: true })
      const text = prompts[0]?.text ?? ""
      expect(text).toContain("⟦cross-session message⟧")
      expect(text).toContain(`from: @Build (${selfID})`)
      expect(text).toContain("delivery: at the target's next step boundary")
      expect(text).toContain("intent: request")
      expect(text).toContain("reply_to: none")
      expect(text).toContain("expects_reply: yes")
      expect(text).toMatch(/sent_at: \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/)
      expect(text).toContain(`reply_with: send({ to: "${selfID}"`)
      expect(text).toContain(`messageID: "${messageID}"`)
      expect(text).toContain("⟦message⟧")
      expect(text).toContain("Check the failing build.")
      expect(prompts[0]?.metadata).toMatchObject({
        delivery: { from: { sessionID: selfID }, to: targetID, mode: "steer", intent: "request" },
      })
    }),
  )

  it.effect("resolves a unique title and accepts @session mentions", () =>
    Effect.gen(function* () {
      const { registry, prompts } = yield* setup()

      expect(yield* call(registry, "send", { to: "Docs", text: "Read the design." })).toMatchObject({
        status: "completed",
        output: { sessionID: uniqueID },
      })
      expect(yield* call(registry, "sendinbox", { to: `@session:${targetID}`, text: "Read the design." })).toMatchObject({
        status: "completed",
        output: { sessionID: targetID },
      })
      expect(prompts).toHaveLength(2)
    }),
  )

  it.effect("refuses the current session, ambiguous titles, and replies without replyTo", () =>
    Effect.gen(function* () {
      const { registry, prompts } = yield* setup()

      expect(yield* call(registry, "send", { to: selfID, text: "Loop." })).toMatchObject({ status: "error" })
      const ambiguous = yield* call(registry, "send", { to: "Reviewer", text: "Which one?" })
      expect(ambiguous.status).toBe("error")
      expect(ambiguous.error?.message).toContain(targetID)
      expect(ambiguous.error?.message).toContain(duplicateID)
      for (const tool of ["send", "sendinbox"]) {
        const reply = yield* call(registry, tool, { to: targetID, intent: "reply", text: "Done." })
        expect(reply.status).toBe("error")
        expect(reply.error?.message).toContain("replyTo")
      }
      expect(prompts).toHaveLength(0)
    }),
  )

  it.effect("refuses an archived target and sends nothing", () =>
    Effect.gen(function* () {
      const { registry, prompts } = yield* setup()

      const sealed = yield* call(registry, "send", { to: sealedID, text: "Wake up." })
      expect(sealed.status).toBe("error")
      expect(sealed.error?.message).toContain("is archived and takes no work")
      expect(prompts).toHaveLength(0)
    }),
  )

  it.effect("interrupts only when asked and reports pending messages from here", () =>
    Effect.gen(function* () {
      const { registry, prompts, interruptions } = yield* setup()

      const queued = yield* call(registry, "send", { to: targetID, text: "Keep going." })
      expect(queued.output).toMatchObject({ interrupted: false, pendingFromHere: 1 })
      expect(interruptions).toEqual([])

      const stopped = yield* call(registry, "send", { to: targetID, text: "Stop.", interrupt: true })
      expect(stopped.output).toMatchObject({ interrupted: true, pendingFromHere: 1 })
      expect(interruptions).toEqual([targetID])
      expect(prompts[1]?.delivery).toBe("steer")
    }),
  )

  it.effect("answers with replyTo", () =>
    Effect.gen(function* () {
      const { registry, prompts } = yield* setup()

      yield* call(registry, "send", {
        to: targetID,
        intent: "reply",
        replyTo: { sessionID: targetID, messageID: deliveredID },
        text: "Finished.",
      })

      const text = prompts[0]?.text ?? ""
      expect(text).toContain("intent: reply")
      expect(text).toContain(`reply_to: ${targetID}/${deliveredID}`)
      expect(text).toContain("expects_reply: no")
    }),
  )

  it.effect("attaches a workspace file to the prompt and the presentation", () =>
    Effect.gen(function* () {
      const { registry, prompts } = yield* setup(process.cwd())

      const result = yield* call(registry, "send", {
        to: targetID,
        text: "Review the manifest.",
        files: [{ path: "package.json", description: "the package manifest" }],
      })

      expect(result.status).toBe("completed")
      const files = prompts[0]?.files ?? []
      expect(files).toHaveLength(1)
      expect(files[0]).toMatchObject({ name: "package.json", description: "the package manifest" })
      expect(files[0]?.uri).toStartWith("file://")
      expect(prompts[0]?.metadata?.attachments).toMatchObject([{ name: "package.json", mime: "text/plain" }])
      expect(prompts[0]?.text).toContain("⟦attachments⟧")
      expect(prompts[0]?.text).toContain("package.json")
    }),
  )

  it.effect("refuses a file outside the project directory", () =>
    Effect.gen(function* () {
      const { registry, prompts } = yield* setup(process.cwd())

      const result = yield* call(registry, "send", {
        to: targetID,
        text: "Read this.",
        files: [{ path: "../outside-the-project.txt" }],
      })

      expect(result.status).toBe("error")
      expect(result.error?.message).toContain("outside the project directory")
      expect(prompts).toHaveLength(0)
    }),
  )
})

describe("SendInboxTool", () => {
  it.effect("queues the message behind the target's current work", () =>
    Effect.gen(function* () {
      const { registry, prompts, asserts } = yield* setup()

      const result = yield* call(registry, "sendinbox", { to: targetID, text: "Run the suite after this." })

      expect(result.status).toBe("completed")
      expect(result.output).toMatchObject({ sessionID: targetID, delivery: "kinbox", pendingFromHere: 1 })
      expect(asserts).toMatchObject([{ action: "sendinbox", resources: [targetID] }])
      expect(prompts[0]).toMatchObject({ sessionID: targetID, delivery: "kinbox", resume: true })
      expect(prompts[0]?.text).toContain("delivery: after the target finishes its current work")
      expect(prompts[0]?.metadata).toMatchObject({ delivery: { mode: "kinbox", to: targetID } })
      const [content] = result.content ?? []
      expect(content?.type).toBe("text")
      if (content?.type === "text") expect(content.text).toContain("Queued for @Reviewer")
    }),
  )
})
