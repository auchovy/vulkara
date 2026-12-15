import { createHash, randomUUID } from "node:crypto"
import { constants, createWriteStream, existsSync } from "node:fs"
import { copyFile, link, mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { Readable, Transform } from "node:stream"
import { pipeline } from "node:stream/promises"
import { Option, Schema } from "effect"

/**
 * 安装包下载引擎。它不依赖 Electron，把落盘、校验、续传和清理收在一个可独立测试的边界里：
 * 分片目录放在下载目录内部（同一卷，rename 不跨卷），任务身份由 release 的 platform/version/url/file/size
 * 决定，不同版本或不同地址的字节不会拼在一起。
 */

export type Release = {
  platform: string
  channel?: string
  version: string
  file: string
  url: string
  size?: number
}

export type DownloadOptions = {
  readonly signal?: AbortSignal
  readonly onProgress?: (percent: number) => void
}

const JOBS_DIRECTORY = ".vulkara-update"

const METADATA_FILE = "state.json"

const PARTIAL_FILE = "installer.part"

const JOB_TTL_MS = 7 * 24 * 60 * 60_000

const STALL_TIMEOUT_MS = 60_000

const WATCHDOG_INTERVAL_MS = 5_000

const FS_RETRY_ATTEMPTS = 6

const RETRYABLE_CODES = new Set(["EPERM", "EBUSY", "EACCES", "EAGAIN"])

const LINK_FALLBACK_CODES = new Set(["EPERM", "ENOSYS", "EOPNOTSUPP", "ENOTSUP", "EXDEV", "EINVAL"])

const JobMetadata = Schema.Struct({
  platform: Schema.String,
  version: Schema.String,
  file: Schema.String,
  url: Schema.String,
  destination: Schema.String,
  etag: Schema.optional(Schema.String),
  lastModified: Schema.optional(Schema.String),
  size: Schema.optional(Schema.Number),
})

type JobMetadata = typeof JobMetadata.Type

type EditableMetadata = { -readonly [K in keyof JobMetadata]: JobMetadata[K] }

const decodeMetadata = Schema.decodeUnknownOption(Schema.fromJsonString(JobMetadata))

type ContentRange = { readonly start: number; readonly end: number; readonly total?: number }

type WritePlan = {
  readonly kind: "write"
  readonly metadata: JobMetadata
  readonly writeOffset: number
  readonly total: number | undefined
  /** 从头写之前必须先清掉旧分片和旧元数据，避免新元数据配上旧字节。 */
  readonly reset: boolean
}

type Plan =
  | WritePlan
  | { readonly kind: "complete"; readonly metadata: JobMetadata }
  | { readonly kind: "restart" }
  | { readonly kind: "fail"; readonly error: Error; readonly discard: boolean }

export async function downloadInstaller(
  directory: string,
  release: Release,
  options: DownloadOptions = {},
): Promise<{ readonly path: string }> {
  const { signal, onProgress = () => {} } = options

  if (signal?.aborted) throw abortReason(signal)

  const downloads = path.resolve(directory)
  const jobs = path.join(downloads, JOBS_DIRECTORY)
  const jobName = jobKey(release)
  const jobDir = path.join(jobs, jobName)
  const partial = path.join(jobDir, PARTIAL_FILE)
  const metadataPath = path.join(jobDir, METADATA_FILE)

  await mkdir(jobDir, { recursive: true })
  await cleanupExpiredJobs(jobs, jobName)

  let metadata = await readMetadata(metadataPath, release)

  if (!metadata) await resetJob(jobDir)

  let offset = metadata ? await partialSize(partial) : 0

  // 没有可用校验器、或字节数已经超过声明长度的残留不能安全拼接。
  if (
    metadata &&
    ((offset > 0 && resumeValidator(metadata) === undefined) ||
      (metadata.size !== undefined && offset > metadata.size))
  ) {
    await resetJob(jobDir)
    metadata = undefined
    offset = 0
  }

  const stallError = new Error("The download stopped making progress")
  const controller = new AbortController()
  let lastByteAt = Date.now()

  const watchdog = setInterval(() => {
    if (Date.now() - lastByteAt > STALL_TIMEOUT_MS) controller.abort(stallError)
  }, WATCHDOG_INTERVAL_MS)

  const forwardAbort = () => controller.abort(signal?.reason)

  if (signal?.aborted) forwardAbort()
  else signal?.addEventListener("abort", forwardAbort, { once: true })

  const touch = () => {
    lastByteAt = Date.now()
  }

  const report = (bytes: number, total: number | undefined) => {
    if (total === undefined || total <= 0) return
    onProgress(Math.max(0, Math.min(99, Math.floor((bytes / total) * 100))))
  }

  let restarted = false

  try {
    if (offset > 0) report(offset, release.size ?? metadata?.size)

    for (;;) {
      const knownTotal = release.size ?? metadata?.size

      if (offset > 0 && knownTotal !== undefined && offset === knownTotal && metadata) {
        const published = await publish(downloads, release, jobDir, partial, metadata.destination)
        onProgress(100)

        return { path: published }
      }

      if (offset > 0 && knownTotal !== undefined && offset > knownTotal) {
        await resetJob(jobDir)
        metadata = undefined
        offset = 0
      }

      const headers = new Headers()

      if (offset > 0 && metadata) {
        headers.set("range", `bytes=${offset}-`)
        const validator = resumeValidator(metadata)

        if (validator) headers.set("if-range", validator)
      }

      const response = await fetch(release.url, { headers, signal: controller.signal })
      const plan = await planResponse(response, offset, metadata, release, downloads)

      if (plan.kind === "fail") {
        if (plan.discard) await discardJob(jobDir)
        throw plan.error
      }

      if (plan.kind === "complete") {
        const published = await publish(downloads, release, jobDir, partial, plan.metadata.destination)
        onProgress(100)

        return { path: published }
      }

      if (plan.kind === "restart") {
        if (restarted) {
          await discardJob(jobDir)
          throw new Error("The installer changed while downloading")
        }

        restarted = true
        await resetJob(jobDir)
        metadata = undefined
        offset = 0
        onProgress(0)
        continue
      }

      if (plan.writeOffset === 0 && offset > 0) {
        if (restarted) {
          await discardResponse(response)
          await discardJob(jobDir)
          throw new Error("The installer changed while downloading")
        }

        restarted = true
      }

      if (plan.reset) {
        await resetJob(jobDir).catch(async (error) => {
          await discardResponse(response)
          throw error
        })
      }

      metadata = plan.metadata
      await writeMetadata(metadataPath, metadata).catch(async (error) => {
        await discardResponse(response)
        throw error
      })

      await consumeBody(response, partial, plan.writeOffset, plan.total, controller.signal, report, touch)

      const writtenSize = await partialSize(partial)

      if (plan.total !== undefined && writtenSize < plan.total) {
        if (writtenSize <= plan.writeOffset) throw new Error("The download made no progress")
        // 服务端只返回了一段 Range，继续请求剩余字节。
        offset = writtenSize
        continue
      }

      if (plan.total !== undefined && writtenSize > plan.total) {
        await discardJob(jobDir)
        throw new Error("The installer is larger than announced")
      }

      if (release.size !== undefined && writtenSize !== release.size) {
        await discardJob(jobDir)
        throw new Error("The installer size does not match the published release")
      }

      const published = await publish(downloads, release, jobDir, partial, metadata.destination)
      onProgress(100)

      return { path: published }
    }
  } catch (error) {
    // 一个字节都没落盘时没有可续传的东西，直接清掉任务目录。
    if ((await partialSize(partial)) === 0) await discardJob(jobDir)

    if (signal?.aborted) throw abortReason(signal)

    if (controller.signal.aborted) throw abortReason(controller.signal)
    throw error
  } finally {
    clearInterval(watchdog)
    signal?.removeEventListener("abort", forwardAbort)
  }
}

async function planResponse(
  response: Response,
  offset: number,
  metadata: JobMetadata | undefined,
  release: Release,
  downloads: string,
): Promise<Plan> {
  const status = response.status

  if (offset > 0 && metadata) {
    if (status === 206 && response.body) {
      const range = parseContentRange(response.headers.get("content-range"))

      if (!validPartialRange(response, range, offset, release, metadata)) return restartPlan(response)

      if (validatorsChanged(response, metadata)) return restartPlan(response)

      const total = range?.total ?? release.size ?? metadata.size
      const nextMetadata: EditableMetadata = { ...metadata }
      const etag = response.headers.get("etag") ?? metadata.etag
      const lastModified = response.headers.get("last-modified") ?? metadata.lastModified

      if (etag !== undefined) nextMetadata.etag = etag

      if (lastModified !== undefined) nextMetadata.lastModified = lastModified

      if (total !== undefined) nextMetadata.size = total

      return {
        kind: "write",
        reset: false,
        writeOffset: offset,
        total,
        metadata: nextMetadata,
      }
    }

    // 服务端忽略 Range，或 If-Range 判定资源已变化：丢弃旧片段，用这份完整响应从头写。
    if (status === 200) return planFresh(response, release, downloads, metadata.destination)

    if (status === 416) {
      const total = parseUnsatisfiedRange(response.headers.get("content-range"))
      await discardResponse(response)

      const complete =
        total !== undefined &&
        total === offset &&
        (release.size === undefined || release.size === total) &&
        (metadata.size === undefined || metadata.size === total)

      if (complete) return { kind: "complete", metadata }

      return { kind: "restart" }
    }

    return failPlan(response, new Error(`the store answered ${status}`), status >= 400 && status < 500)
  }

  return planFresh(response, release, downloads, metadata?.destination)
}

async function planFresh(
  response: Response,
  release: Release,
  downloads: string,
  preferredDestination: string | undefined,
): Promise<Plan> {
  const status = response.status

  if (status !== 200 && status !== 206) {
    if (status === 416) {
      await discardResponse(response)

      return { kind: "fail", error: new Error("The installer range was rejected"), discard: true }
    }

    return failPlan(response, new Error(`the store answered ${status}`), status >= 400 && status < 500)
  }

  if (!response.body) return failPlan(response, new Error("The store returned no installer content"), true)

  const range = status === 206 ? parseContentRange(response.headers.get("content-range")) : undefined
  const length = contentLength(response)

  if (
    status === 206 &&
    (range === undefined ||
      range.start !== 0 ||
      range.end < range.start ||
      (range.total !== undefined && range.end >= range.total) ||
      (length !== undefined && length !== range.end - range.start + 1))
  ) {
    return failPlan(response, new Error("The store returned an invalid download range"), true)
  }

  if (status === 200 && release.size !== undefined && length !== undefined && length !== release.size) {
    return failPlan(response, new Error("The installer size does not match the published release"), true)
  }

  if (status === 206 && release.size !== undefined && range?.total !== undefined && range.total !== release.size) {
    return failPlan(response, new Error("The installer size does not match the published release"), true)
  }

  const total =
    status === 206 ? (range?.total ?? release.size ?? length) : (length ?? release.size)

  const destination = availableDestination(downloads, release, preferredDestination)

  const metadata: EditableMetadata = {
    platform: release.platform,
    version: release.version,
    file: release.file,
    url: release.url,
    destination,
  }

  const etag = response.headers.get("etag")

  if (etag !== null) metadata.etag = etag
  const lastModified = response.headers.get("last-modified")

  if (lastModified !== null) metadata.lastModified = lastModified

  if (total !== undefined && total > 0) metadata.size = total

  return {
    kind: "write",
    reset: true,
    writeOffset: 0,
    total,
    metadata,
  }
}

function validPartialRange(
  response: Response,
  range: ContentRange | undefined,
  offset: number,
  release: Release,
  metadata: JobMetadata,
) {
  if (!range) return false

  if (range.start !== offset || range.end < range.start) return false

  if (range.total !== undefined && range.end >= range.total) return false
  const expected = release.size ?? metadata.size

  if (range.total !== undefined && expected !== undefined && range.total !== expected) return false
  const length = contentLength(response)

  return length === undefined || length === range.end - range.start + 1
}

function validatorsChanged(response: Response, metadata: JobMetadata) {
  const etag = response.headers.get("etag")
  const lastModified = response.headers.get("last-modified")

  if (metadata.etag !== undefined && etag !== null && etag !== metadata.etag) return true

  if (metadata.lastModified !== undefined && lastModified !== null && lastModified !== metadata.lastModified)
    return true

  return false
}

async function restartPlan(response: Response): Promise<Plan> {
  await discardResponse(response)

  return { kind: "restart" }
}

async function failPlan(response: Response, error: Error, discard: boolean): Promise<Plan> {
  await discardResponse(response)

  return { kind: "fail", error, discard }
}

/**
 * 把响应体写入分片文件。stream/promises 的 pipeline 同时负责背压、持续错误监听、取消 reader 和关闭写流；
 * 外部取消或看门狗通过同一个 AbortSignal 进入，函数返回前写流已经关闭、文件句柄已经释放。
 */
async function consumeBody(
  response: Response,
  partial: string,
  offset: number,
  total: number | undefined,
  signal: AbortSignal,
  report: (bytes: number, total: number | undefined) => void,
  touch: () => void,
) {
  if (!response.body) throw new Error("The store returned no installer content")

  const stream = createWriteStream(partial, { flags: offset > 0 ? "a" : "w" })
  let received = 0

  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length
      touch()
      report(offset + received, total)
      callback(null, chunk)
    },
  })

  try {
    // SAFETY: response.body 是全局 Web ReadableStream，与 node:stream.fromWeb 接受的接口一致。
    const body = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0])
    await pipeline(body, counter, stream, { signal })
  } finally {
    if (!stream.closed) await new Promise<void>((resolve) => stream.once("close", () => resolve()))
  }
}

async function readMetadata(metadataPath: string, release: Release): Promise<JobMetadata | undefined> {
  const raw = await readFile(metadataPath, "utf8").catch(() => undefined)

  if (raw === undefined) return undefined
  const decoded = decodeMetadata(raw)

  if (Option.isNone(decoded)) return undefined
  const value = decoded.value

  if (
    value.platform !== release.platform ||
    value.version !== release.version ||
    value.url !== release.url ||
    value.file !== release.file ||
    (release.size !== undefined && value.size !== undefined && value.size !== release.size) ||
    !isSafeFilename(value.destination)
  ) {
    return undefined
  }

  return value
}

async function writeMetadata(metadataPath: string, metadata: JobMetadata) {
  const temp = `${metadataPath}.${randomUUID().slice(0, 8)}.tmp`

  try {
    await writeFile(temp, JSON.stringify(metadata), "utf8")
    await withFsRetries(() => rename(temp, metadataPath))
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

function resumeValidator(metadata: JobMetadata) {
  if (metadata.etag !== undefined && !metadata.etag.startsWith("W/")) return metadata.etag

  return metadata.lastModified
}

function jobKey(release: Release) {
  return createHash("sha256")
    .update(JSON.stringify([release.platform, release.version, release.url, release.file, release.size ?? null]))
    .digest("hex")
    .slice(0, 32)
}

async function cleanupExpiredJobs(jobs: string, keep: string) {
  const entries = await readdir(jobs, { withFileTypes: true }).catch(() => [])
  const now = Date.now()
  await Promise.all(
    entries
      .filter((entry) => entry.name !== keep)
      .map(async (entry) => {
        const target = path.join(jobs, entry.name)
        const info = await stat(target).catch(() => undefined)

        if (info && now - info.mtimeMs > JOB_TTL_MS) {
          await rm(target, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 }).catch(() => {})
        }
      }),
  )
}

async function partialSize(partial: string) {
  return stat(partial)
    .then((info) => info.size)
    .catch(() => 0)
}

async function discardJob(jobDir: string) {
  await rm(jobDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 }).catch(() => {})
}

async function resetJob(jobDir: string) {
  await withFsRetries(() => rm(jobDir, { recursive: true, force: true }))
  await mkdir(jobDir, { recursive: true })
}

async function discardResponse(response: Response) {
  await response.body?.cancel().catch(() => {})
}

function availableDestination(directory: string, release: Release, preferred: string | undefined, attempted?: Set<string>) {
  if (
    preferred !== undefined &&
    isSafeFilename(preferred) &&
    !attempted?.has(preferred) &&
    !existsSync(path.join(directory, preferred))
  ) {
    return preferred
  }

  for (const candidate of destinationCandidates(release)) {
    if (attempted?.has(candidate)) continue

    if (!existsSync(path.join(directory, candidate))) return candidate
  }

  return `${release.version}-${Date.now()}.installer`
}

function* destinationCandidates(release: Release) {
  const file = path.basename(release.file)
  const { name, ext } = path.parse(file)
  const stem = name || "installer"

  if (file.length > 0) yield file
  yield `${stem}-${release.version}${ext}`

  for (let index = 2; index < 1000; index++) yield `${stem}-${release.version}-${index}${ext}`
}

async function publish(
  downloads: string,
  release: Release,
  jobDir: string,
  partial: string,
  preferredDestination: string,
): Promise<string> {
  const attempted = new Set<string>()

  for (let attempt = 0; attempt < 1000; attempt++) {
    const destination = availableDestination(downloads, release, preferredDestination, attempted)
    attempted.add(destination)
    const outcome = await publishOnce(partial, path.join(downloads, destination))

    if (outcome === "published") {
      await discardJob(jobDir)

      return path.join(downloads, destination)
    }
  }

  throw new Error("The installer destination is unavailable")
}

/** 先硬链接再删除分片，目标已存在时绝不覆盖；文件系统不支持硬链接时退回排他复制。 */
async function publishOnce(partial: string, destination: string): Promise<"published" | "conflict"> {
  try {
    await withFsRetries(() => link(partial, destination))
  } catch (error) {
    const code = errorCode(error)

    if (code === "EEXIST") return "conflict"

    if (!LINK_FALLBACK_CODES.has(code ?? "")) throw error

    try {
      await withFsRetries(() => copyFile(partial, destination, constants.COPYFILE_EXCL))
    } catch (copyError) {
      if (errorCode(copyError) === "EEXIST") return "conflict"
      throw copyError
    }
  }

  await withFsRetries(() => unlink(partial)).catch(() => {})

  return "published"
}

function parseContentRange(value: string | null): ContentRange | undefined {
  const match = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(value?.trim() ?? "")

  if (!match) return undefined
  const start = Number(match[1])
  const end = Number(match[2])
  const total = match[3] === "*" ? undefined : Number(match[3])

  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return undefined

  if (total !== undefined && !Number.isSafeInteger(total)) return undefined

  return total === undefined ? { start, end } : { start, end, total }
}

function parseUnsatisfiedRange(value: string | null): number | undefined {
  const match = /^bytes \*\/(\d+)$/.exec(value?.trim() ?? "")

  if (!match) return undefined
  const total = Number(match[1])

  return Number.isSafeInteger(total) ? total : undefined
}

function contentLength(response: Response): number | undefined {
  const header = response.headers.get("content-length")

  if (header === null) return undefined
  const value = Number(header)

  return Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function isSafeFilename(name: string) {
  return name.length > 0 && name !== "." && name !== ".." && path.basename(name) === name
}

function errorCode(cause: unknown) {
  if (!(cause instanceof Error) || !("code" in cause)) return undefined

  return cause.code === undefined || cause.code === null ? undefined : String(cause.code)
}

async function withFsRetries<T>(operation: () => Promise<T>, attempts = FS_RETRY_ATTEMPTS): Promise<T> {
  let lastError: unknown

  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await operation()
    } catch (error) {
      lastError = error

      if (!RETRYABLE_CODES.has(errorCode(error) ?? "") || attempt === attempts - 1) throw error
      await new Promise((resolve) => setTimeout(resolve, 20 * 2 ** attempt))
    }
  }

  throw lastError
}

function abortReason(signal: AbortSignal) {
  const reason: unknown = signal.reason

  if (reason instanceof Error) return reason

  const message = reason === undefined || reason === null ? "" : String(reason)

  return new Error(message.length > 0 ? message : "The download was aborted")
}
