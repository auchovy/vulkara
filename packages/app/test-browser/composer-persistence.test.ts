import { expect, test } from "bun:test"
import { fileURLToPath } from "node:url"

test("composer persistence provider follows store updates and scope readiness", async () => {
  // 在子进程里替换 provider 依赖，避免污染其余浏览器测试。
  const child = Bun.spawn(
    [
      process.execPath,
      "test",
      "--conditions=browser",
      "--preload",
      "./happydom.ts",
      "./test-browser/fixtures/composer-persistence.ts",
    ],
    { cwd: fileURLToPath(new URL("..", import.meta.url)), stdout: "pipe", stderr: "pipe" },
  )

  const [status, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])

  expect(status, stdout + stderr).toBe(0)
}, 30_000)
