// PMT ISSUE [261225]: render fenced `markmap` code blocks as mind maps. The transformer, view and styles stay in a
// lazy chunk so markmap adds nothing to the startup path.
import { lazy, onCleanup, Suspense } from "solid-js"
import { CodeBlock, Style, type Plugin } from "@vulkara/vkx/gui"
import { onIdle } from "@vulkara/vkx/gui/builtin"
import type definition from "./index"

const setup: Plugin.Setup<typeof definition> = (ctx) => {
  // PMT ISSUE [261225]: register the mind map styles with its chunk, so the CSS arrives with the first markmap block.
  const MarkmapBlock = lazy(() =>
    Promise.all([import("./markmap-block"), import("./markmap.css?inline")]).then(([block, css]) => {
      ctx.add(Style, css.default)

      return block
    }),
  )

  // PMT ISSUE [261225]: compile the mind map chunk while the app idles so the first markmap block never waits on it.
  onCleanup(onIdle(() => void MarkmapBlock.preload()))

  ctx.add(CodeBlock, {
    languages: ["markmap"],
    render: (props) => {
      // An empty block is not a mind map; keep the highlighted code.
      if (!props.code.trim()) return undefined

      return (
        <Suspense fallback={<div data-component="markdown-markmap" data-slot="markmap-loading" />}>
          <MarkmapBlock code={props.code} t={(key, params) => ctx.t(key, params)} />
        </Suspense>
      )
    },
  })
}

export default setup
