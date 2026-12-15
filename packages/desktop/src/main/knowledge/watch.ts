import { statSync, watch, type FSWatcher } from "node:fs"

/** 一个根目录监视器的最小句柄接口，生产实现使用 Node 的 FSWatcher。 */
export type WatchHandle = {
  close(): void
  on(event: string, listener: (...args: Array<unknown>) => void): void
}

/** 打开一个根目录监视器；打开失败时抛错，由调用方安排退避重绑。 */
export type OpenWatcher = (root: string, onChange: () => void) => WatchHandle

/** 打开真实的文件系统监视器；单个文件以非递归方式监视，目录递归监视。 */
export const openFsWatcher: OpenWatcher = (root, onChange) => {
  const handle: FSWatcher = watch(root, { recursive: statSync(root).isDirectory() }, onChange)

  return handle
}

/** 首次重绑等待一秒，之后每次失败翻倍，最长三十秒，避免永久静默或高频重试。 */
const RETRY_BASE = 1_000

const RETRY_MAX = 30_000

type RootState = {
  stopped: boolean
  handle?: WatchHandle
  retry?: ReturnType<typeof setTimeout>
  attempts: number
}

type LibraryState = {
  onChange: () => void
  roots: Map<string, RootState>
}

function safeClose(handle: WatchHandle) {
  try {
    handle.close()
  } catch {
    // 已经关闭的句柄再次 close 不应影响其他根目录的清理。
  }
}

/**
 * 按库与根目录分别持有监控句柄。监视器失效时只移除出问题的那个根目录并按退避重新绑定，
 * 其他根目录不受影响；关闭后不再重绑，且会自动取消尚未触发的重试定时器。
 */
export function createRootWatchers(open: OpenWatcher) {
  const libraries = new Map<string, LibraryState>()
  let closed = false

  const closeHandle = (state: RootState, handle: WatchHandle) => {
    if (state.handle === handle) state.handle = undefined
    safeClose(handle)
  }

  const retry = (libraryID: string, root: string, library: LibraryState, state: RootState) => {
    if (closed || state.stopped || state.retry) return
    const delay = Math.min(RETRY_MAX, RETRY_BASE * 2 ** Math.min(state.attempts, 10))
    state.attempts++

    state.retry = setTimeout(() => {
      state.retry = undefined

      if (closed || state.stopped) return

      if (libraries.get(libraryID) !== library || library.roots.get(root) !== state) return
      bind(libraryID, root, library, state)
    }, delay)
  }

  const bind = (libraryID: string, root: string, library: LibraryState, state: RootState) => {
    if (closed || state.stopped || state.handle) return

    try {
      const handle = open(root, () => {
        // 旧句柄或已停止的根目录发出的事件一律忽略。
        if (closed || state.stopped || state.handle !== handle) return
        library.onChange()
      })

      state.handle = handle
      state.attempts = 0
      handle.on("error", () => {
        if (closed || state.stopped || state.handle !== handle) return
        closeHandle(state, handle)
        retry(libraryID, root, library, state)
      })
      handle.on("close", () => {
        // 不是本模块关闭的句柄被动关闭时，同样视为失效并重新绑定。
        if (closed || state.stopped || state.handle !== handle) return
        state.handle = undefined
        retry(libraryID, root, library, state)
      })
    } catch {
      // 根目录暂时不存在或平台不支持递归监视时，退避后再试，不阻塞其他根目录。
      retry(libraryID, root, library, state)
    }
  }

  const stopRoot = (state: RootState) => {
    state.stopped = true

    if (state.retry) clearTimeout(state.retry)
    state.retry = undefined

    if (!state.handle) return
    const handle = state.handle
    state.handle = undefined
    safeClose(handle)
  }

  return {
    /** 让一个库的根目录集合与当前记录一致，新增绑定，删除的立即关闭。 */
    sync(libraryID: string, roots: ReadonlyArray<string>, onChange: () => void) {
      if (closed) return

      let library = libraries.get(libraryID)

      if (library) library.onChange = onChange
      else {
        library = { onChange, roots: new Map() }
        libraries.set(libraryID, library)
      }

      const wanted = new Set(roots)

      for (const [root, state] of library.roots) {
        if (wanted.has(root)) continue
        stopRoot(state)
        library.roots.delete(root)
      }

      for (const root of wanted) {
        if (library.roots.has(root)) continue
        const state: RootState = { stopped: false, attempts: 0 }
        library.roots.set(root, state)
        bind(libraryID, root, library, state)
      }

      if (library.roots.size === 0) libraries.delete(libraryID)
    },
    /** 停止一个库的全部根目录监视器并取消待执行的重绑。 */
    stopLibrary(libraryID: string) {
      const library = libraries.get(libraryID)

      if (!library) return
      libraries.delete(libraryID)
      library.roots.forEach(stopRoot)
      library.roots.clear()
    },
    /** 幂等关闭：取消全部重试、关闭全部句柄，之后 sync 不再创建任何监听。 */
    close() {
      if (closed) return
      closed = true
      libraries.forEach((library) => {
        library.roots.forEach(stopRoot)
        library.roots.clear()
      })
      libraries.clear()
    },
  }
}
