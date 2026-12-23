// Measures the physical footprint of an isolated desktop world: Electron's main, renderer, GPU and utility processes
// plus the Vulkara service they own. Start a sandbox with `bun run sandbox:desktop`, then pass its root:
//
//   bun run memory -- --root /var/folders/.../vulkara-sandbox-<id> [--samples 3] [--interval 5000] [--budget 600]
//
// Processes are found by the sandbox root in their environment, so the build toolchain that started the sandbox is
// never counted. The embedding runtime and tool processes the service spawns share that environment but are not part
// of the client's memory. `--budget` fails the command when the total footprint exceeds the given megabytes.

const argv = Bun.argv.slice(2)

const option = (name: string, fallback?: string) => {
  const index = argv.indexOf(`--${name}`)

  if (index < 0) return fallback

  return argv[index + 1]
}

const root = option("root")

if (!root) {
  console.error("usage: bun run memory -- --root <sandbox-root> [--samples N] [--interval ms] [--json] [--budget MB]")
  process.exit(2)
}

const samples = Number(option("samples", "1"))

const interval = Number(option("interval", "5000"))

const budget = option("budget")

const json = argv.includes("--json")

const marker = `VULKARA_DESKTOP_TEST_ROOT=${root}`

type Row = { readonly role: string; readonly pid: number; readonly footprint: number; readonly rss: number }

const run = (command: string, args: readonly string[]) => {
  const result = Bun.spawnSync([command, ...args], { stdout: "pipe", stderr: "pipe" })

  return result.exitCode === 0 ? result.stdout.toString() : ""
}

const output = (args: readonly string[]) => run("ps", args)

// `ps eww` appends the environment to the command, so read the command itself from a separate listing. Otherwise a
// variable such as ELECTRON_EXEC_PATH would make the service look like Electron.
const members = () =>
  new Set(
    output(["eww", "-ww", "-axo", "pid=,command="])
      .split("\n")
      .flatMap((line) => {
        if (!line.includes(marker)) return []
        const pid = Number(line.trim().split(/\s+/)[0])

        return Number.isFinite(pid) ? [pid] : []
      }),
  )

const roleOf = (command: string) => {
  if (/^\/\S*\/llama-server(?:\s|$)/.test(command)) return "embedding"

  if (/^.*\.app\/Contents\/Frameworks\/Electron Helper \(Renderer\)/.test(command)) return "renderer"

  if (/^.*\.app\/Contents\/Frameworks\/Electron Helper \(GPU\)/.test(command)) return "gpu"

  if (/^.*\.app\/Contents\/Frameworks\/Electron Helper/.test(command)) return "helper"

  if (/^.*\.app\/Contents\/MacOS\/Electron(?:\s|$)/.test(command)) return "main"

  if (/^\/\S*\/bun\s+run\b/.test(command)) return "service"

  return "other"
}

const footprint = (pid: number) => {
  const match = run("footprint", ["-p", String(pid), "-f", "bytes"]).match(/Footprint:\s+(\d+)\s+B/)

  return match ? Number(match[1]) : 0
}

const measure = (): readonly Row[] => {
  const pids = members()

  return output(["-ww", "-axo", "pid=,ppid=,rss=,command="])
    .split("\n")
    .flatMap((line) => {
      const match = line.match(/^\s*(\d+)\s+\d+\s+(\d+)\s+(.*)$/)

      if (!match) return []
      const pid = Number(match[1])

      if (!pids.has(pid)) return []
      const role = roleOf(match[3])

      if (role === "other") return []

      return [{ role, pid, footprint: footprint(pid), rss: Number(match[2]) * 1024 }]
    })
    .sort((a, b) => a.role.localeCompare(b.role) || a.pid - b.pid)
}

const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1).padStart(8)

const counted = new Set(["main", "renderer", "gpu", "helper", "service"])

const summarize = (rows: readonly Row[]) => ({
  electron: rows
    .filter((row) => counted.has(row.role) && row.role !== "service")
    .reduce((sum, row) => sum + row.footprint, 0),
  service: rows.filter((row) => row.role === "service").reduce((sum, row) => sum + row.footprint, 0),
  total: rows.filter((row) => counted.has(row.role)).reduce((sum, row) => sum + row.footprint, 0),
})

const all: Array<{ readonly sample: number; readonly rows: readonly Row[] }> = []

for (let sample = 0; sample < samples; sample++) {
  if (sample > 0) await Bun.sleep(interval)
  const rows = measure()

  all.push({ sample, rows })

  if (json) continue
  console.log(`\nsample ${sample}  (${new Date().toISOString()})`)
  console.log("role          pid   footprintMB   rssMB")

  for (const row of rows)
    console.log(
      `${row.role.padEnd(10)} ${String(row.pid).padStart(7)} ${mb(row.footprint)} ${mb(row.rss)}${counted.has(row.role) ? "" : "  (ignored)"}`,
    )
  const totals = summarize(rows)
  console.log(`electron: ${mb(totals.electron)} MB  service: ${mb(totals.service)} MB  total: ${mb(totals.total)} MB`)
}

if (json) console.log(JSON.stringify(all, null, 2))

const last = all.at(-1)

if (!last) process.exit(1)

const totals = summarize(last.rows)

if (budget !== undefined && totals.total > Number(budget) * 1024 * 1024) {
  console.error(`memory budget exceeded: ${mb(totals.total).trim()} MB > ${budget} MB`)
  process.exit(1)
}
