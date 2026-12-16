import type { SessionMessageInfo } from "@vulkara/client/promise"
import { AnswerPage } from "./page"

export default {
  title: "Vulkara/Conversation/Picture gallery",
  id: "picture-gallery",
  component: AnswerPage,
  parameters: { layout: "fullscreen" },
}

const TIME = Date.now() - 5 * 60_000

// One prompt with two pictures: opening either one browses the conversation's pictures in place.
const pictures: SessionMessageInfo[] = [
  {
    id: "msg_user_pictures",
    type: "user",
    text: "看一下这两张图。",
    files: [
      {
        data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        mime: "image/png",
        name: "first.png",
        source: { type: "inline" },
      },
      {
        data: "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
        mime: "image/gif",
        name: "second.gif",
        source: { type: "inline" },
      },
    ],
    time: { created: TIME },
  },
  {
    id: "msg_assistant_pictures",
    type: "assistant",
    agent: "build",
    model: { id: "claude-sonnet-4", providerID: "anthropic" },
    content: [{ type: "text", text: "两张图都收到了。" }],
    time: { created: TIME + 1_000, completed: TIME + 2_000 },
  },
  { id: "msg_idle_pictures", type: "idle", outcome: "succeeded", time: { created: TIME + 2_500 } },
]

export const MultiplePicturesPrompt = {
  render: () => (
    <div class="h-dvh">
      <AnswerPage messages={() => pictures} />
    </div>
  ),
}
