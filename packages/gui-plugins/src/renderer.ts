import { compose, type Entry } from "@vulkara/vkx/gui/host"
import context from "./context"
import contextRenderer from "./context/renderer"
import btw from "./btw"
import btwRenderer from "./btw/renderer"
import debug from "./debug"
import debugRenderer from "./debug/renderer"
import terminal from "./terminal"
import terminalRenderer from "./terminal/renderer"
import file from "./file"
import fileRenderer from "./file/renderer"
import review from "./review"
import reviewRenderer from "./review/renderer"
import details from "./details"
import detailsRenderer from "./details/renderer"
import browser from "./browser"
import browserRenderer from "./browser/renderer"
import pairing from "./pairing"
import pairingRenderer from "./pairing/renderer"
import updater from "./updater"
import updaterRenderer from "./updater/renderer"
import ssh from "./ssh"
import sshRenderer from "./ssh/renderer"
import wsl from "./wsl"
import wslRenderer from "./wsl/renderer"
import sources from "./sources"
import sourcesRenderer from "./sources/renderer"
import references from "./references"
import referencesRenderer from "./references/renderer"
import goal from "./goal"
import goalRenderer from "./goal/renderer"
import memory from "./memory"
import memoryRenderer from "./memory/renderer"
// PMT ISSUE [261225]: the plot built-in now lives inside this package; register its window entry so `plot2d` and
// `plot3d` code blocks render as graphs.
import plot from "./plot"
import plotRenderer from "./plot/renderer"
// PMT ISSUE [261225]: register the markmap built-in so `markmap` code blocks render as mind maps.
import markmap from "./markmap"
import markmapRenderer from "./markmap/renderer"

// The window renders once every built-in is active, so the small renderer entries load with the app, like the
// features they replaced. Heavy UI stays behind `lazy()` inside them.
const eager = (setup: Awaited<ReturnType<NonNullable<Entry["windowEntry"]>>>["default"]) => () =>
  Promise.resolve({ default: setup })

/** Built-in plugins with their window entries, by id. The only place host builds name built-ins. */
export const builtins = compose({
  context: { ...context, windowEntry: eager(contextRenderer) },
  btw: { ...btw, windowEntry: eager(btwRenderer) },
  debug: { ...debug, windowEntry: eager(debugRenderer) },
  terminal: { ...terminal, windowEntry: eager(terminalRenderer) },
  file: { ...file, windowEntry: eager(fileRenderer) },
  review: { ...review, windowEntry: eager(reviewRenderer) },
  details: { ...details, windowEntry: eager(detailsRenderer) },
  browser: { ...browser, windowEntry: eager(browserRenderer) },
  pairing: { ...pairing, windowEntry: eager(pairingRenderer) },
  updater: { ...updater, windowEntry: eager(updaterRenderer) },
  ssh: { ...ssh, windowEntry: eager(sshRenderer) },
  wsl: { ...wsl, windowEntry: eager(wslRenderer) },
  sources: { ...sources, windowEntry: eager(sourcesRenderer) },
  references: { ...references, windowEntry: eager(referencesRenderer) },
  goal: { ...goal, windowEntry: eager(goalRenderer) },
  memory: { ...memory, windowEntry: eager(memoryRenderer) },
  // PMT ISSUE [261225]: expose the plot built-in to the window so its CodeBlock contribution activates.
  plot: { ...plot, windowEntry: eager(plotRenderer) },
  // PMT ISSUE [261225]: expose the markmap built-in to the window so its CodeBlock contribution activates.
  markmap: { ...markmap, windowEntry: eager(markmapRenderer) },
})
