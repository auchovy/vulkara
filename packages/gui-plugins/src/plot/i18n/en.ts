// PMT ISSUE [261225]: English copy for the plot code block: graph controls, expression editing, parameters and line errors.
export default {
  graph: "Function graph. Drag to pan, scroll to zoom.",
  // PMT ISSUE [261225]: describe the 3D viewport's orbit gestures.
  graph3d: "3D graph. Drag to orbit, scroll to zoom.",
  zoomIn: "Zoom in",
  zoomOut: "Zoom out",
  resetView: "Reset view",
  // PMT ISSUE [261225]: label the full screen toggle.
  fullscreen: "Open full screen",
  exitFullscreen: "Exit full screen",
  parameter: "Parameter {{name}}",
  parameterValue: "Value of {{name}}",
  // PMT ISSUE [261225]: clicking a parameter name opens its range and step editor.
  parameterRange: "Set range and step for {{name}}",
  rangeMin: "Minimum of {{name}}",
  rangeMax: "Maximum of {{name}}",
  rangeStep: "Step of {{name}}",
  step: "Step",
  // PMT ISSUE [261225]: copy for the editable expression panel and draggable points.
  add: "Add expression",
  remove: "Remove expression",
  // PMT ISSUE [261225]: the eye button toggles whether a formula's graph is drawn.
  hide: "Hide expression",
  show: "Show expression",
  edit: "Edit expression",
  placeholder: "Type LaTeX",
  copy: "Copy LaTeX source",
  copied: "Copied",
  // PMT ISSUE [261225]: tell the user when neither clipboard API could copy the LaTeX source.
  copyFailed: "Copy failed",
  reset: "Reset to the block source",
  // PMT ISSUE [261225]: the divider between the expression list and the graph resizes the panel.
  resizePanel: "Resize expression panel",
  // PMT ISSUE [261228]: each parameter's own timeline toggle and the shared playback speed control.
  timelinePlay: "Play {{name}} timeline",
  timelinePause: "Pause {{name}} timeline",
  timelineSpeed: "Playback speed",
  timelineRate: "{{speed}}×",
  empty: "No expressions yet.",
  "error.syntax": "Line {{line}}, column {{column}}: syntax error",
  "error.function": "Line {{line}}: unknown function {{name}}",
  "error.arity": "Line {{line}}: {{name}} takes a different number of arguments",
  "error.assignment": "Line {{line}}: not a recognised expression",
  "error.reserved": "Line {{line}}: {{name}} is reserved",
  "error.range": "Line {{line}}: expected [min, max] or [min, max, step]",
  "error.cycle": "Line {{line}}: {{name}} depends on itself",
  "error.value": "Line {{line}}: cannot evaluate a constant value",
  "error.point": "Line {{line}}: expected a point or a number",
  "error.restriction": "Line {{line}}: expected {...} restrictions such as {x \\le 1}",
}
