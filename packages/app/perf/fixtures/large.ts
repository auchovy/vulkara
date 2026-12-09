// oxlint-disable anti-slop/require-readable-spacing, anti-slop/require-safety-comment-for-type-assertion, anti-slop/no-array-filter-map
// Diagnostic probe: raw CDP and DOM plumbing for one-off measurements, not product code.
// Several large simulated transcripts, two of them mid-stream, so a return-to-session landing can be measured
// without spending provider tokens. See `packages/app/AGENTS.md` (Performance probes).
import type { SessionMessageInfo } from "@vulkara/client/promise"

const server = "http://127.0.0.1:4096"
const directory = "C:/Vulkara/DriftProject"
const projectID = "proj_drift_large"
const base = 1_700_000_000_000
const model = { providerID: "opencode", modelID: "claude-opus-4-6", variant: "max" }

const words = [
  "alpha",
  "bravo",
  "charlie",
  "delta",
  "echo",
  "foxtrot",
  "golf",
  "hotel",
  "india",
  "juliet",
  "kilo",
  "lima",
  "metro",
  "nova",
  "orbit",
  "pixel",
  "quartz",
  "river",
  "signal",
  "vector",
]

function lorem(seed: number, length: number) {
  let out = ""
  let index = seed

  while (out.length < length) {
    const word = words[index % words.length]
    out += (out ? " " : "") + word
    if (index % 17 === 0) out += ".\n\n"
    index += 7
  }

  return out.slice(0, length)
}

function code(seed: number, lines: number) {
  return Array.from(
    { length: lines },
    (_, index) => `export const value${index} = "${lorem(seed + index, 40)}"`,
  ).join("\n")
}

function prose(tag: string, index: number, part: number, length: number) {
  const text = lorem(index * 13 + part + tag.length, length)

  if (index % 5 === 0) return `${text}\n\n\`\`\`ts\n${code(index, 38)}\n\`\`\``
  if (index % 7 === 0) return `${text}\n\nThe wrapped inline value is \`${lorem(index, 180)}\`.`
  return text
}

function toolRead(tag: string, index: number) {
  return {
    type: "tool" as const,
    id: `call_read_${tag}_${String(index).padStart(4, "0")}`,
    name: "read",
    time: { created: base + index * 10_000, ran: base + index * 10_000, completed: base + index * 10_000 + 300 },
    state: {
      status: "completed" as const,
      input: { path: `src/generated/file-${index}.ts`, offset: 0, limit: 80 },
      content: [{ type: "text" as const, text: lorem(index * 23, 220) }],
      metadata: {},
    },
  }
}

export type LargeSession = { id: string; tag: string; title: string; turns: number; running: boolean }

const specs: LargeSession[] = [
  { id: "ses_drift_a", tag: "big_a", title: "Large transcript A", turns: 110, running: false },
  { id: "ses_drift_b", tag: "big_b", title: "Large transcript B", turns: 80, running: false },
  { id: "ses_drift_run1", tag: "run_c", title: "Running transcript C", turns: 70, running: true },
  { id: "ses_drift_run2", tag: "run_d", title: "Running transcript D", turns: 45, running: true },
]

function turn(session: LargeSession, index: number): SessionMessageInfo[] {
  const suffix = String(index).padStart(4, "0")
  const user: SessionMessageInfo = {
    id: `msg_user_${session.tag}_${suffix}`,
    type: "user",
    time: { created: base + index * 10_000 },
    text: lorem(index + session.tag.length, 110 + (index % 4) * 70),
  }
  const content = [
    ...(index % 4 === 0
      ? [{ type: "reasoning" as const, text: lorem(index * 19, 380), time: { created: base + index * 10_000 } }]
      : []),
    { type: "text" as const, text: prose(session.tag, index, 0, 220 + (index % 6) * 80) },
    ...(index % 3 === 0 ? [toolRead(session.tag, index)] : []),
    { type: "text" as const, text: prose(session.tag, index, 1, 160 + (index % 5) * 70) },
  ]
  const assistant: SessionMessageInfo = {
    id: `msg_assistant_${session.tag}_${suffix}`,
    type: "assistant",
    time: { created: base + index * 10_000 + 1_000, completed: base + index * 10_000 + 8_000 },
    model,
    agent: "build",
    cost: 0.01,
    tokens: { input: 100, output: 200, reasoning: 0, cache: { read: 0, write: 0 } },
    finish: "stop",
    content,
  }
  return [user, assistant]
}

// The open step of a running session: no completion time, no finish, and a text part the probe grows through
// `session.text.delta` events exactly like a live stream.
function liveTail(session: LargeSession, index: number): SessionMessageInfo {
  const suffix = String(index).padStart(4, "0")
  return {
    id: `msg_assistant_${session.tag}_live`,
    type: "assistant",
    time: { created: base + index * 10_000 + 1_000 },
    model,
    agent: "build",
    content: [{ type: "text", text: "Live response: " }],
  } as SessionMessageInfo
}

const messages: Record<string, SessionMessageInfo[]> = {}

for (const session of specs) {
  const turns = Array.from({ length: session.turns }, (_, index) => turn(session, index)).flat()
  messages[session.id] = session.running
    ? [
        ...turns,
        {
          id: `msg_user_${session.tag}_live`,
          type: "user",
          time: { created: base + session.turns * 10_000 },
          text: "Keep going",
        } as SessionMessageInfo,
        liveTail(session, session.turns),
      ]
    : turns
}

export const large = {
  server,
  directory,
  projectID,
  project: {
    id: projectID,
    worktree: directory,
    vcs: "git",
    name: "drift-project",
    time: { created: base, updated: base, active: base },
    sandboxes: [],
  },
  provider: {
    all: [
      {
        id: "opencode",
        name: "Vulkara",
        models: { "claude-opus-4-6": { id: "claude-opus-4-6", name: "Claude Opus 4.6", limit: { context: 200_000 } } },
      },
    ],
    connected: ["opencode"],
    default: { providerID: "opencode", modelID: "claude-opus-4-6" },
  },
  sessions: specs.map((session) => ({
    id: session.id,
    slug: session.tag,
    projectID,
    directory,
    title: session.title,
    version: "dev",
    time: { created: base, updated: session.running ? Date.now() : base, active: base },
  })),
  status: Object.fromEntries(
    specs.filter((session) => session.running).map((session) => [session.id, { type: "busy" }]),
  ),
  specs,
  messages,
  lastUser: Object.fromEntries(
    specs.map((session) => [session.id, messages[session.id]!.filter((item) => item.type === "user").at(-1)!.id]),
  ),
  liveAssistant: Object.fromEntries(
    specs.filter((session) => session.running).map((session) => [session.id, `msg_assistant_${session.tag}_live`]),
  ),
}
