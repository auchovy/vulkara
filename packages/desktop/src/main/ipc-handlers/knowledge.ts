import { BrowserWindow, dialog } from "electron"
import { Effect } from "effect"
import { KnowledgeRpcs } from "../../shared/ipc-rpc"
import { KnowledgeImportProgress } from "../../shared/ipc-rpc/events"
import { emitIpcEvent } from "../ipc-events"
import { DesktopKnowledge } from "../knowledge"
import { IpcPortHandoff } from "../ipc-transport"
import { nativeT } from "../native/translations"
import { sender } from "./context"

export const knowledgeHandlers = KnowledgeRpcs.toLayer(
  Effect.gen(function* () {
    const knowledge = yield* DesktopKnowledge.Service
    const handoff = yield* IpcPortHandoff

    return KnowledgeRpcs.of({
      // One picker for both: macOS allows files and folders in the same panel, so the user decides
      // what to import instead of choosing a mode first. No type filter: the panel would hide whole
      // kinds of documents and can refuse folders, and the scanner already reports what it drops.
      // The panel hangs off the asking window, otherwise it becomes a separate window that can open
      // behind the app and look like a button that did nothing.
      KnowledgePickSources: (_payload, context) =>
        Effect.promise(async () => {
          const owner = BrowserWindow.fromWebContents(sender(handoff, context))
          const options = {
            properties: ["openFile", "openDirectory", "multiSelections"] as Array<
              "openFile" | "openDirectory" | "multiSelections"
            >,
            title: nativeT("desktop.dialog.chooseSources"),
          }
          const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)

          return { paths: result.canceled ? [] : result.filePaths }
        }).pipe(Effect.orDie),
      KnowledgeImportPaths: ({ libraryID, paths, known }, context) => {
        // Progress goes to the window that asked for the import, so two windows do not cross-talk.
        const contents = sender(handoff, context)

        return knowledge
          .importPaths({ libraryID, paths, known }, (progress) =>
            Effect.sync(() => {
              if (contents.isDestroyed()) return
              // Desktop events are class instances; encoding a plain object fails and would end the stream.
              emitIpcEvent(contents, new KnowledgeImportProgress({ libraryID, ...progress }))
            }),
          )
          .pipe(Effect.orDie)
      },
      KnowledgeImportStatus: ({ libraryID }) =>
        knowledge.status(libraryID).pipe(
          Effect.map((progress) => ({ progress })),
          Effect.orDie,
        ),
      KnowledgeResumeSync: () => knowledge.resume().pipe(Effect.orDie),
      KnowledgeMarkSynced: ({ libraryID, paths }) => knowledge.markSynced(libraryID, paths).pipe(Effect.orDie),
      KnowledgeForgetFiles: ({ libraryID, paths }) => knowledge.forget(libraryID, paths).pipe(Effect.orDie),
    })
  }),
)
