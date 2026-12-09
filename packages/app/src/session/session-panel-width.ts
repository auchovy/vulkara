// The review pane has no width of its own: it takes whatever the chat panel
// leaves behind. Instead of capping the chat panel at a fraction of the window
// (which forces the review pane to grow with the monitor), reserve a fixed
// minimum for the review pane and let the chat panel take everything else.
// Until the user drags the divider, the chat panel keeps most of the row and the
// review pane takes about a fifth of it: opening the review must read as a side
// panel, not as most of the window. A drag can take either side down to the hard
// minimum. The chat minimum leaves the session header room for its title beside
// its controls, macOS traffic lights included.
export const SESSION_PANEL_WIDTH_MIN = 400

/** The conversation's share of the row until the user drags the divider, as a percentage. */
export const DEFAULT_CHAT_WIDTH_PERCENT = 80

export const SIDE_PANE_WIDTH_MIN = 320

const SESSION_PANEL_WIDTH_FIT = 450

const REVIEW_PANE_WIDTH_FIT = 480

const REVIEW_PANE_WIDTH_FIT_SPLIT = 800

export function sessionPanelWidthMax(input: { available: number; split: boolean; resized: boolean }) {
  if (input.resized) return Math.max(SESSION_PANEL_WIDTH_MIN, input.available - SIDE_PANE_WIDTH_MIN)
  const pane = input.split ? REVIEW_PANE_WIDTH_FIT_SPLIT : REVIEW_PANE_WIDTH_FIT

  return Math.max(SESSION_PANEL_WIDTH_FIT, input.available - pane)
}

// The same limit in CSS, against the pane row's width less its gap, so the chat panel follows the row on the frame it
// resizes, e.g. while the left sidebar moves, rather than after a ResizeObserver callback. `gap` is the row's real
// column gap, not a constant: the shell folds the side panel against the conversation, where the row has none.
export function sessionPanelWidthCss(input: { width: number; split: boolean; resized: boolean; gap: number }) {
  const minimum = input.resized ? SESSION_PANEL_WIDTH_MIN : SESSION_PANEL_WIDTH_FIT
  const pane = input.resized ? SIDE_PANE_WIDTH_MIN : input.split ? REVIEW_PANE_WIDTH_FIT_SPLIT : REVIEW_PANE_WIDTH_FIT
  // Until a drag, the width is a share of the row rather than a pixel count, so a monitor change cannot open the
  // review at whatever width happened to be stored.
  const fit = input.resized ? `${input.width}px` : `${DEFAULT_CHAT_WIDTH_PERCENT}%`

  // The outer floor raises a width stored below the minimum, e.g. dragged before it rose.
  return `max(${SESSION_PANEL_WIDTH_MIN}px, min(${fit}, max(${minimum}px, 100% - ${pane + input.gap}px)))`
}

// A panel with a side width of its own: the chat panel takes the rest of the row, keeping at least its minimum.
export function sidePanelWidthCss(side: number, gap: number) {
  return `max(${SESSION_PANEL_WIDTH_MIN}px, 100% - ${Math.max(SIDE_PANE_WIDTH_MIN, side) + gap}px)`
}

// `available` is undefined until the layout row is first measured; render the
// stored width untouched until then to avoid a first-frame snap.
export function clampSessionPanelWidth(input: {
  width: number
  available: number | undefined
  split: boolean
  resized: boolean
}) {
  const width = Math.max(SESSION_PANEL_WIDTH_MIN, input.width)

  if (input.available === undefined) return width

  return Math.min(width, sessionPanelWidthMax({ ...input, available: input.available }))
}
