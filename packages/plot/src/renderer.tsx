// PMT ISSUE [261225]: render fenced `plot2d` code blocks as the editable Desmos-style plot panel. The panel and
// KaTeX are lazy-loaded so the plot plugin adds nothing heavy to the startup path.
import { lazy, onCleanup, Suspense } from "solid-js"
import { CodeBlock, Style, type Plugin } from "@vulkara/vkx/gui"
import { onIdle } from "@vulkara/vkx/gui/builtin"
import type definition from "./index"
import { splitStatements } from "./plot2d/engine"

const setup: Plugin.Setup<typeof definition> = (ctx) => {
  // PMT ISSUE [261225]: register the panel styles with its chunk, so the CSS arrives with the first plot block.
  const PlotBlock = lazy(() =>
    Promise.all([import("./plot2d/plot-block"), import("./plot2d/plot.css?inline")]).then(([block, css]) => {
      ctx.add(Style, css.default)

      return block
    }),
  )

  // PMT ISSUE [261225]: compile the panel chunk while the app idles so the first plot block never waits on it.
  onCleanup(onIdle(() => void PlotBlock.preload()))

  ctx.add(CodeBlock, {
    languages: ["plot2d"],
    render: (props) => {
      // A block with no statements is not a graph; keep the highlighted code.
      if (splitStatements(props.code).length === 0) return undefined

      return (
        <Suspense fallback={<div data-component="markdown-plot" data-slot="plot-loading" />}>
          <PlotBlock
            // PMT ISSUE [261225]: pass the host's stable block id so same-source blocks keep separate drafts.
            blockId={props.id}
            code={props.code}
            sessionKey={props.session?.key}
            storage={ctx.storage}
            t={(key, params) => ctx.t(key, params)}
          />
        </Suspense>
      )
    },
  })
}

export default setup
