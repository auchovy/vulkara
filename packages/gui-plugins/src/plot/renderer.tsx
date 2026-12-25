// PMT ISSUE [261225]: render fenced `plot2d` and `plot3d` code blocks as editable expression panels; the 3D block
// draws its surfaces with Three.js. Both panels and KaTeX are lazy-loaded so the plot plugin adds nothing heavy to
// the startup path.
import { lazy, onCleanup, Suspense } from "solid-js"
import { CodeBlock, Style, type Plugin } from "@vulkara/vkx/gui"
import { onIdle } from "@vulkara/vkx/gui/builtin"
import type definition from "./index"
import { splitStatements } from "./plot2d/engine"

const setup: Plugin.Setup<typeof definition> = (ctx) => {
  // PMT ISSUE [261225]: both plot blocks share one stylesheet; add it with whichever chunk arrives first.
  let stylesAdded = false

  const addStyles = (css: string) => {
    if (stylesAdded) return
    stylesAdded = true
    ctx.add(Style, css)
  }

  // PMT ISSUE [261225]: register the panel styles with its chunk, so the CSS arrives with the first plot block.
  const PlotBlock = lazy(() =>
    Promise.all([import("./plot2d/plot-block"), import("./plot2d/plot.css?inline")]).then(([block, css]) => {
      addStyles(css.default)

      return block
    }),
  )

  // PMT ISSUE [261225]: the 3D chunk pulls in Three.js, so it loads only when a `plot3d` block appears.
  const Plot3DBlock = lazy(() =>
    Promise.all([import("./plot3d/plot-block"), import("./plot2d/plot.css?inline")]).then(([block, css]) => {
      addStyles(css.default)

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

  // PMT ISSUE [261225]: register `plot3d` alongside `plot2d`; both use the same statement syntax and panel.
  ctx.add(CodeBlock, {
    languages: ["plot3d"],
    render: (props) => {
      if (splitStatements(props.code).length === 0) return undefined

      return (
        <Suspense fallback={<div data-component="markdown-plot" data-slot="plot-loading" />}>
          <Plot3DBlock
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
