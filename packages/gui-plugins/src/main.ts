import { compose } from "@vulkara/vkx/gui/host"
import context from "./context"
import btw from "./btw"
import debug from "./debug"
import terminal from "./terminal"
import file from "./file"
import review from "./review"
import details from "./details"
import browser from "./browser"
import pairing from "./pairing"
import updater from "./updater"
import ssh from "./ssh"
import wsl from "./wsl"
import sources from "./sources"
import references from "./references"
import goal from "./goal"
// PMT ISSUE [261225]: list the plot plugin in the main built-ins so its id stays reserved.
// PMT ISSUE [261225]: resolve the moved plot package so the desktop main process can build after the extraction.
import plot from "@vulkara/plot"
// PMT ISSUE [261225]: list the markmap built-in in main so its id stays reserved.
import markmap from "./markmap"

/** Built-in plugins with their main entries, by id. Lists every built-in so their ids stay reserved. */
export const builtins = compose({
  context,
  btw,
  debug: { ...debug, mainEntry: () => import("./debug/main") },
  terminal,
  file,
  review,
  details,
  browser: { ...browser, mainEntry: () => import("./browser/main") },
  pairing: { ...pairing, mainEntry: () => import("./pairing/main") },
  updater: { ...updater, mainEntry: () => import("./updater/main") },
  ssh: { ...ssh, mainEntry: () => import("./ssh/main") },
  wsl: { ...wsl, mainEntry: () => import("./wsl/main") },
  sources,
  references,
  goal,
  // PMT ISSUE [261225]: keep the plot plugin's id reserved alongside the other built-ins.
  plot,
  // PMT ISSUE [261225]: keep the markmap plugin's id reserved alongside the other built-ins.
  markmap,
})
