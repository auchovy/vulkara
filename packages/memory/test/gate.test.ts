import { describe, expect, test } from "bun:test"
import { DEFAULT_SETTINGS, MemoryReference, MemorySubsystem, MemoryTokens } from "../src/index.js"
import type { Embedder } from "../src/index.js"

/** Real active memories and real user prompts from the local corpus (2026-12-16). The default
 *  embedder hands every query/entry pair cosine 0.8 so only the lexical gate decides; a scored
 *  embedder exercises the calibrated cosine auxiliary separately. */
const CLOCK = () => "2026-12-16T00:00:00.000Z"
const PROJECT = "ede74ebd"

interface Entry {
  readonly id: string
  readonly text: string
  readonly tags?: readonly string[]
  readonly scope?: "global" | "project"
  readonly projectID?: string
  readonly triggers?: readonly string[]
}

const COPY: Entry = {
  id: "mem_b9625d5e",
  tags: ["文案", "风格"],
  text: "写用户可见的文案时，只陈述事实，不要解释操作步骤、不要点评或教用户怎么做（例如「用真实引擎跑一遍，再提交参赛」「不用自己拼」）。这类句子一律算 AI 味，删掉。",
}
const COMMENTS: Entry = {
  id: "mem_e1644f39",
  tags: ["代码风格", "注释"],
  scope: "project",
  projectID: PROJECT,
  text: "用户要求代码注释一律用中文书写，包括 C 源码里的块注释、行尾注释和配置文件注释；错误信息、标识符、SPDX 等保持原样。",
}
const WORKSPACE: Entry = {
  id: "mem_5e12c219",
  tags: ["git", "workflow"],
  scope: "project",
  projectID: PROJECT,
  text: "多个会话并行共用 /Users/ekko/Projects/vulkara 这一个 git 工作区，别的会话会随时 git commit -a 扫走整个工作区。改动写完要立刻 git add -- <精确路径> 并提交，不要长时间留在暂存区或工作区，否则会被别人的提交带走、署上错误的提交信息。",
}
const SITE: Entry = {
  id: "mem_cb4d4166",
  tags: ["www", "部署", "验收"],
  scope: "project",
  projectID: PROJECT,
  text: "Vulkara 官网（services/www）改动必须先在本地 build 并启动本地预览，由用户验收通过后才能发布到服务器 /app/www（vulk.auchovy.com）；不要改完就 rsync 上线，避免浪费服务器 CPU 和反复折腾线上。",
}
const SERVER: Entry = {
  id: "mem_2e4afa6c",
  tags: ["服务器", "部署"],
  scope: "project",
  projectID: PROJECT,
  text: "用户的主服务器是野草云（SSH 187.53.91.90），未特别说明时部署、运维默认都用野草云；腾讯云（SSH 1.14.92.60）是备用服务器。所有应用（包括 storeserver 等）都部署在服务器的 /app 目录下。",
}
const HOME: Entry = {
  id: "mem_5a3c0c24",
  tags: ["desktop", "verification", "macos"],
  scope: "project",
  projectID: PROJECT,
  text: "macOS 上给 Electron 打包版设置 HOME 不会改变 userData（仍是 ~/Library/Application Support/<appId>），所以“隔离 HOME 冷启动”实际读写的是真实用户数据：会暂存 CLI、改写插件状态（如 plugin.updater.seen），验证前要先备份、验证后要还原。",
}
const PACKAGING: Entry = {
  id: "mem_15881179",
  tags: ["desktop", "packaging", "electron-builder"],
  scope: "project",
  projectID: PROJECT,
  text: "打包 macOS dmg 时 electron-builder 必须显式带 --config electron-builder.config.ts，并把图标覆盖成 -c.mac.icon=resources/icons/icon.icns：prod 配置的 icon.icon 是 Icon Composer 包，需要 Xcode 26 的 actool，本机只有 CommandLineTools，--dir 会直接失败；漏掉 config 时产物名会变成 @vulkaradesktop.app 且签名路径对不上。",
}

/** Query vectors are [1, 0, ...]; each entry gets its own orthogonal tail dimension with
 *  `score` on the query axis, so query cosine is `score` while entries stay far apart and do
 *  not trip save dedup. */
function scoredEmbedder(entryScore: (text: string) => number): Embedder {
  const dimensions = 16
  const axis = new Map<string, number>()
  const vector = (score: number, tail: number) => {
    const clamped = Math.max(-1, Math.min(1, score))
    const result = Array.from({ length: dimensions }, () => 0)
    result[0] = clamped
    result[1 + tail] = Math.sqrt(1 - clamped * clamped)
    return result
  }
  const tailFor = (text: string) => {
    let tail = axis.get(text)
    if (tail === undefined) {
      tail = axis.size
      axis.set(text, tail)
    }
    return tail
  }
  return {
    dimensions,
    version: "fake-scored-1",
    embed: async () => Array.from({ length: dimensions }, (_, index) => (index === 0 ? 1 : 0)),
    embedAll: async (texts) => texts.map((text) => vector(entryScore(text), tailFor(text))),
  }
}

async function seeded(entries: readonly Entry[], embedder: Embedder = scoredEmbedder(() => 0.8)) {
  const memory = MemorySubsystem.createSubsystem({
    store: MemoryReference.createStore(),
    embedder,
    settings: DEFAULT_SETTINGS,
    clock: CLOCK,
  })
  for (const entry of entries) {
    await memory.save({
      scope: entry.scope ?? "global",
      projectID: entry.projectID,
      type: "convention",
      text: entry.text,
      tags: entry.tags ?? [],
      triggers: entry.triggers,
      id: entry.id,
    })
  }
  return memory
}

describe("turn gate — real positive and negative prompts", () => {
  test("a sparse positive sharing only one distinctive bigram reaches the block", async () => {
    const memory = await seeded([COPY])
    const copyTurn = await memory.onTurn({ query: "文案你来做，我让他去做其他东西了", scopes: ["global"] })
    expect(copyTurn.entries.map((record) => record.id)).toEqual(["mem_b9625d5e"])
    expect(copyTurn.decision.vectorHits).toContain("mem_b9625d5e")
  })

  test("a comment query sharing only 注释 reaches the project memory", async () => {
    const memory = await seeded([COMMENTS, COPY])
    const turn = await memory.onTurn({
      query: "你再改什么？不会在改注释吧？",
      scopes: [`project:${PROJECT}`, "global"],
    })
    expect(turn.entries.map((record) => record.id)).toEqual(["mem_e1644f39"])
  })

  test("real negative prompts sharing only generic bigrams inject nothing", async () => {
    const memory = await seeded([COPY, COMMENTS, WORKSPACE, SITE, SERVER, HOME])
    const negatives: Array<[string, readonly string[]]> = [
      ["你看下我最近的会话，记忆检索完全不匹配，我发了一句话，记忆检索出一堆不相干内容，完全是在乱检索", [`project:${PROJECT}`, "global"]],
      ["我优化过 excel 不要改我优化的", ["global"]],
      ["研究一下虹云通怎么模拟多个用户给一个用户发消息", ["global"]],
      ["把 `packages/app/src/shell/replica/sidebar.tsx:1609` 也冻结，向下滑不要跟随滚动", [`project:${PROJECT}`, "global"]],
      [
        "把我这套 agentctl + pty 如何在保证安全的前提下管理上百台服务器的流程用 html 生成一个流程图，流程图不要花哨，保持简单",
        [`project:${PROJECT}`, "global"],
      ],
      ["加个点赞功能需要改这么多文件吗？功能就点赞 + 发送到服务", [`project:${PROJECT}`, "global"]],
      [
        "http://10.4.2.241:8080/beyond/manager/business/field/ 那你要看的路由还多哦，每个都看完后新建一个 sheet 不要创建独立的 excel。一个一个来看",
        ["global"],
      ],
      [
        "我说的这个，这个难道不是栈溢出，首页卡的根因吗？用户引用了以下来自对话中更早的内容：真正的问题是触发源放大。今天 git worktree list --porcelain 在项目根上被调用了 432 次，所以反复执行",
        [`project:${PROJECT}`, "global"],
      ],
      // Single bigrams that leaked into the old `distinctiveEvidence >= 1` gate on real logs:
      // 删掉/置的 (seq 3076), 隔离 (seq 3487), 在本 (seq 3504), 路径 (seq 3592), 多个 (seq 3609),
      // 插件 (seq 3678), path segments (seq 3777), 对不 (seq 4012), 句子/中文 (seq 4080), 工作 (seq 4183).
      ["移除掉内置的问题反馈 skill，然后 skill 页也是显示了两个简介，删掉 `packages/app/src/explore/skills.tsx:266`", [`project:${PROJECT}`, "global"]],
      ["哎呀，老子真是无语得很了，一个简单的隔离换ing搞不定吗？", [`project:${PROJECT}`, "global"]],
      ["或者你直接给我个运行的命令，我要在本地终端试用一下 rspty", [`project:${PROJECT}`, "global"]],
      ["我在根目录下写了一个 foo 程序，我要允许用户通过 ./foo 调用，但必须是绝对路径，这个也要支持", [`project:${PROJECT}`, "global"]],
      ["补充：把应用改名为项目，一个项目下多个服务，一个服务对应多个节点", [`project:${PROJECT}`, "global"]],
      ["就是用插件重写 webright，用户没装插件的情况下才开新的 cdp chrome", [`project:${PROJECT}`, "global"]],
      ["/Users/ekko/Projects/Drissionpage-MCP-Server 把这个项目官网跑起来", [`project:${PROJECT}`, "global"]],
      ["检查一下 [@Windows EPERM and rm() errors](@session:ses_d88ad90dbffee4F2S4P6NL0c55) 做的事情对不对，有没有", [`project:${PROJECT}`, "global"]],
      ["刚才那个引用和评论不用管，我是为了抓句子，以下两个要改为中文  1. `The user made the following comment regarding line 16 of `", [`project:${PROJECT}`, "global"]],
      ["你要考虑到我们正在这个客户端功能工作，如果迁移会影响客户端，写成脚本，我来做", [`project:${PROJECT}`, "global"]],
    ]
    for (const [query, scopes] of negatives) {
      const turn = await memory.onTurn({ query, scopes })
      expect({ query, injected: turn.entries.map((record) => record.id) }).toEqual({ query, injected: [] })
    }
  })

  test("the calibrated cosine cutoff is auxiliary: 0.373 fails below_threshold while 0.392 passes", async () => {
    const memory = await seeded(
      [PACKAGING, HOME, SERVER],
      scoredEmbedder((text) => {
        if (text.includes("打包 macOS")) return 0.44
        if (text.includes("macOS 上给 Electron")) return 0.373
        return 0.392
      }),
    )
    const packaging = await memory.onTurn({
      query: "清理本地构建产物和缓存，重新打包 Electron 的 Intel 和 apple 双包",
      scopes: [`project:${PROJECT}`, "global"],
    })
    expect(packaging.entries.map((record) => record.id)).toEqual(["mem_15881179"])
    expect(packaging.decision.skipped).toContainEqual({ id: "mem_5a3c0c24", reason: "below_threshold" })

    const server = await memory.onTurn({ query: "所有应用都放在 /app 下哈", scopes: [`project:${PROJECT}`, "global"] })
    expect(server.entries.map((record) => record.id)).toEqual(["mem_2e4afa6c"])
  })
})

describe("turn channels — trigger merge and query embedding", () => {
  test("trigger hits merge with vector hits and are not overridden by a non-empty vector list", async () => {
    const memory = await seeded([
      { id: "mem_pp", text: "提交并推送（commit + push）", triggers: ["pp"] },
      { id: "mem_restart", text: "调试时禁止重启用户正在运行的应用或 server 进程，这永远是红线" },
    ])
    const turn = await memory.onTurn({ query: "请 pp 一下，重启应用", scopes: ["global"] })
    // mem_pp has no distinctive lexical overlap with the query, so only the trigger channel can
    // find it; mem_restart comes from the vector channel. Both must survive fusion.
    expect(turn.decision.channels.vector).toBe("ran")
    expect(turn.decision.triggerHits).toEqual(["mem_pp"])
    expect(turn.decision.vectorHits).toContain("mem_restart")
    expect(turn.entries.map((record) => record.id)).toEqual(["mem_pp", "mem_restart"])
  })

  test("the embedding query is clipped while trigger lookup still sees the full text", async () => {
    const embedded: string[] = []
    const embedder: Embedder = {
      dimensions: 2,
      version: "fake-capture-1",
      embed: async (text) => {
        embedded.push(text)
        return [1, 0]
      },
      embedAll: async (texts) => texts.map(() => [1, 0]),
    }
    const memory = await seeded([{ id: "mem_pp", text: "pp = 提交并推送", triggers: ["pp"] }], embedder)
    const query = `${"这是一段很长的查询".repeat(80)} pp`
    const turn = await memory.onTurn({ query, scopes: ["global"] })
    expect([...query].length).toBeGreaterThan(MemoryTokens.EMBEDDING_QUERY_LIMIT)
    expect(embedded).toEqual([MemoryTokens.embeddingQuery(query)])
    expect([...embedded[0]!].length).toBeLessThanOrEqual(MemoryTokens.EMBEDDING_QUERY_LIMIT)
    expect(turn.entries.map((record) => record.id)).toContain("mem_pp")
  })
})
