/**
 * 命令行入口：一条命令跑完模板，输出 JSONL 事件流。
 *
 *   bun plugins/itsm/src/cli.ts \
 *     --template plugins/itsm/config/templates/baoleiji-manage-account.yaml \
 *     --profile  plugins/itsm/config/profiles/luo-tiansheng.yaml \
 *     --request  plugins/itsm/config/requests/example.yaml
 *
 * 退出码：0 成功，2 需要人工介入，1 启动失败。
 */
import { run } from "./engine.js"

const args = new Map<string, string>()
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i]?.replace(/^--/u, "")
  const value = process.argv[i + 1]
  if (key && value) args.set(key, value)
}

function need(key: string) {
  const value = args.get(key)
  if (!value) {
    console.error(`missing --${key}`)
    process.exit(1)
  }
  return value
}

async function yaml(path: string): Promise<Record<string, any>> {
  const text = await Bun.file(path).text()
  const parsed = (Bun as any).YAML.parse(text) as unknown
  if (parsed === null || typeof parsed !== "object") throw new Error(`${path} is not a mapping`)
  return parsed as Record<string, any>
}

const template = await yaml(need("template"))
const profile = await yaml(need("profile"))
const request = args.has("request") ? await yaml(need("request")) : {}

const started = Date.now()
const events = await run({
  template,
  profile,
  request,
  options: {
    ...(args.has("cdp") ? { cdp: args.get("cdp") } : {}),
    ...(args.has("only") ? { only: args.get("only") } : {}),
  },
  emit: (event) => console.log(JSON.stringify({ ...event, at: Date.now() - started })),
})

const failed = events.some((event) => event.t === "needs_human")
process.exit(failed ? 2 : 0)
