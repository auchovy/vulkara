// Type-level contract of the registries, checked by `bun typecheck`. Nothing imports this file. Each `@ts-expect-error`
// fails the typecheck if its line stops being an error.
import { Plugin } from "./index.js"
import { CodeBlock, CodeBlockAction, MenuItem, SessionView, TitlebarItem } from "./index.js"

const Fixture = Plugin.define({})

export const menus: Plugin.Setup<typeof Fixture> = (ctx) => {
  // Each menu takes its own fields.
  ctx.add(MenuItem, { menu: "session.panel", id: "open", title: "Open", icon: "plus", keybind: "file.open", run() {} })
  ctx.add(MenuItem, { menu: "server.add", id: "add", title: "Add", order: 1, run() {} })
  ctx.add(MenuItem, {
    menu: "server.row",
    id: "connect",
    title: "Connect",
    when: (server) => server.startsWith("ssh:"),
    enabled: () => true,
    run: (server) => void server.length,
  })
  ctx.add(MenuItem, (): MenuItem | undefined =>
    Math.random() > 0.5 ? { menu: "server.add", id: "add", title: "Add", run() {} } : undefined,
  )

  // @ts-expect-error the Add server menu shows no icon
  ctx.add(MenuItem, { menu: "server.add", id: "add", title: "Add", icon: "plus", run() {} })
  // @ts-expect-error the + menu lists every item, so it takes no `when`
  ctx.add(MenuItem, { menu: "session.panel", id: "open", title: "Open", when: () => true, run() {} })
  // @ts-expect-error a server row shows no keybind
  ctx.add(MenuItem, { menu: "server.row", id: "connect", title: "Connect", keybind: "file.open", run() {} })
  // @ts-expect-error only a server row's `run` receives a server key
  ctx.add(MenuItem, { menu: "server.add", id: "add", title: "Add", run: (server: string) => void server })

  // A pill without `run` only shows its label.
  ctx.add(TitlebarItem, { id: "status", label: "Ready" })
}

export const sessionViews: Plugin.Setup<typeof Fixture> = (ctx) => {
  // A view renders once, when it is first shown, and reads the routed session through the getter.
  ctx.add(SessionView, {
    id: "plan",
    get title() {
      return ctx.t("view.plan")
    },
    tooltip: () => ctx.t("view.plan"),
    render: () => undefined,
  })

  // @ts-expect-error a view needs a render
  ctx.add(SessionView, { id: "plan", title: "Plan" })
}

export const codeBlocks: Plugin.Setup<typeof Fixture> = (ctx) => {
  // A render may decline a block, which keeps its code.
  ctx.add(CodeBlock, { languages: ["csv"], render: (props) => (props.code ? props.language : undefined) })
  ctx.add(CodeBlockAction, {
    id: "run",
    languages: ["sh"],
    icon: "terminal",
    title: "Run",
    run: async (input) => void input.session?.directory,
  })

  // @ts-expect-error an action needs an icon
  ctx.add(CodeBlockAction, { id: "run", languages: ["sh"], title: "Run", run() {} })
}
