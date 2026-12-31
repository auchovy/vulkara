export * as SessionSystemPrompt from "./system-prompt.js"

import PROMPT from "./runner/prompt/system.txt"

// PMT ISSUE [261225]: graph blocks are advertised by one short `# Graph` section; the full grammar lives in built-in
// skills that load on demand, so the prompt stays small until the user actually asks for a graph.
const GRAPH_GUIDANCE = [
  "- Use `plot2d` code blocks to draw 2D math graphs: functions, curves, equations, and points.",
  // PMT ISSUE [261228]: mention vertical surfaces so `x = y` is drawn in 3D instead of refused as implicit.
  "- Use `plot3d` code blocks to draw 3D math graphs: surfaces of two variables, including vertical surfaces such as `x = y`.",
  "- Use `markmap` code blocks to draw mind maps.",
  "- When the user asks for one of these, load the matching skill for the full syntax before writing the block.",
].join("\n")

// PMT ISSUE [261225]: step titles were buried in Mandatory Output Specification rule 3 without an example; a dedicated
// Step Titles section with a concrete <|STEP|> example restores the output contract.
export function make(tools: ReadonlyArray<string>) {
  // PMT ISSUE [261225]: require every requested modification or refactor to record its requirement and date at the
  // exact changed line so repeated edits keep a readable timeline; the system prompt now states this rule.
  // PMT ISSUE [261231]: visible body text became too dense; system.txt now caps each stage body at one or two
  // sentences and limits the decision record to real trade-offs instead of every stage.
  // PMT ISSUE [261231]: user trimmed the prompt down — removed Mandatory rules 2-6, the Working styles section and
  // the Code Change Records section; body-length guidance is now the single rule 2 in Mandatory Output Specification.
  return render(PROMPT, tools)
}

export function render(prompt: string, tools: ReadonlyArray<string>) {
  const instructions: string[] = []
  if (tools.includes("shell")) {
    instructions.push(
      "- Prefer the dedicated tools over shell commands; fall back to shell only when a tool cannot do what is needed.",
    )
  }
  if (tools.includes("write")) {
    instructions.push(
      "- Use the write tool to create a file or replace its contents entirely. Prefer the edit tool for partial changes.",
    )
  }
  if (tools.includes("edit")) {
    instructions.push(
      "- Use the edit tool for partial changes to existing text files. It replaces the exact text in `oldString` with `newString`, and the two values must differ. By default, `oldString` must match exactly once. If there are multiple matches, add more surrounding context to make it unique, or set `replaceAll` to true to replace every occurrence.",
    )
  }
  // PMT ISSUE [261225]: fill the `# Graph` placeholder with the short guidance, like the tool guidance above it.
  return prompt
    .replace("${VULKARA_GRAPH_GUIDANCE}", GRAPH_GUIDANCE)
    .replace("${VULKARA_TOOL_GUIDANCE}", instructions.join("\n"))
}
