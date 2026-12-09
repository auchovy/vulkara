import { createStore, produce } from "solid-js/store"
import type { KnowledgeImportProgress } from "@/runtime/platform/platform"

/** One import the workspace is following. */
export type KnowledgeImportJob = Omit<KnowledgeImportProgress, "stage"> & {
  stage: KnowledgeImportProgress["stage"] | "upload"
}

const [state, setState] = createStore<{ jobs: Record<string, KnowledgeImportJob> }>({ jobs: {} })

/**
 * Import progress lives outside the route: the desktop process keeps importing after the user leaves
 * the knowledge workspace, so coming back must show the run instead of an empty library.
 */
export const knowledgeImports = {
  get: (libraryID: string) => state.jobs[libraryID],
  begin: (libraryID: string) =>
    setState("jobs", libraryID, {
      libraryID,
      stage: "scan",
      current: "",
      processed: 0,
      total: 0,
      kept: 0,
      duplicates: 0,
      similar: 0,
      skipped: 0,
    }),
  /**
   * Progress for a run this window is already following. A late event for a finished run must not
   * start a banner nobody will ever close, so only `begin` and `resume` create one.
   */
  update: (progress: KnowledgeImportProgress) => {
    if (!state.jobs[progress.libraryID]) return

    setState("jobs", progress.libraryID, { ...progress })
  },
  /** Adopts the run the desktop process is still carrying when the workspace reopens. */
  resume: (progress: KnowledgeImportProgress) => setState("jobs", progress.libraryID, { ...progress }),
  stage: (libraryID: string, stage: KnowledgeImportJob["stage"]) => {
    if (!state.jobs[libraryID]) return

    setState("jobs", libraryID, "stage", stage)
  },
  /** The documents are read; the request that hands them to the server is what the banner now follows. */
  upload: (libraryID: string, progress: { read: number; total: number; current: string }) => {
    if (!state.jobs[libraryID]) return

    setState("jobs", libraryID, {
      stage: "upload",
      processed: progress.read,
      total: progress.total,
      current: progress.current,
    })
  },
  /**
   * A store write at one path merges objects, so returning a copy without the key would keep the
   * finished run in the banner forever. `produce` removes it.
   */
  end: (libraryID: string) =>
    setState(
      "jobs",
      produce((jobs) => {
        delete jobs[libraryID]
      }),
    ),
}
