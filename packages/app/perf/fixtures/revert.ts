// oxlint-disable anti-slop/require-readable-spacing, anti-slop/require-safety-comment-for-type-assertion
// Diagnostic probe: raw CDP and DOM plumbing for one-off measurements, not product code.
// The stress transcript plus a staged revert, so probes can measure /undo's projection and render cost against the
// same 72-turn transcript the switch/restore probes use.
import type { SessionMessageInfo } from "@vulkara/client/promise"
import { pageMessagesFrom } from "../../e2e/utils/app"
import { fixture, pageMessages } from "../../e2e/utils/session-fixture"

// Revert boundary at the last user message: the transcript drops one turn (user + assistant) when the
// revert stages, which is the /undo case the user reports as janky.
const targetMessages = fixture.messages[fixture.targetID] as SessionMessageInfo[]
const lastUser = [...targetMessages].reverse().find((message) => message.type === "user")
if (!lastUser) throw new Error("fixture has no user message")

const reverted = { ...fixture.sessions[1], revert: { messageID: lastUser.id } }

export const revertFixture = {
  ...fixture,
  sessions: [fixture.sessions[0], reverted, fixture.sessions[2]],
  messages: {
    ...fixture.messages,
    // The revert boundary hides the last exchange from the visible transcript while the full history
    // still loads: exactly the undo/redo rendering path.
    [fixture.targetID]: targetMessages,
  },
}

export const revertPageMessages = pageMessagesFrom(revertFixture.messages)
// Keep the shared pageMessages identity used by the switch/restore probes for parity.
export { pageMessages }
