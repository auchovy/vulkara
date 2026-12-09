import type { FileDiffInfo, SessionMessageInfo, SessionStatus } from "@vulkara/client/promise"

export type SessionDocument = {
  sessionID: string
  messages: SessionMessageInfo[]
  status: SessionStatus
  diffs: FileDiffInfo[]
}
