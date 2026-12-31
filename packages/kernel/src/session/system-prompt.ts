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
  // PMT [261231]: Step Titles is now narration-driven: the client splits stage groups at each narration and merges
  // tool calls without one into the current stage. Kept as general staging principles instead of task-specific or
  // fixed output templates so other kinds of work are not forced into a scripted shape.
  // PMT [261231]: a cold investigation still wrote tagless body text between most tool calls, so rules now forbid
  // body text inside a stage and the Harness line only asks for text at real stage switches.
  // PMT [261231]: without a stage-switch example the model went fully silent and the client fell back to generic
  // tool labels, so Step Titles now leads the prompt with a task-agnostic example.
  // PMT [261231]: a complex task collapsed into one stage, so Step Titles now asks the model to assess the task's
  // stage workload itself and plan the stage count accordingly, without hardcoded counts.
  // PMT [261231]: later-stage narrations dropped the title tag, so any visible body text written while calling
  // tools now counts as a narration and must start with the tag.
  // PMT [261231]: strict rules made the model skip narration entirely; Step Titles now follows Codex's preamble
  // pattern — narrate a batch of related tool calls, skip trivial single reads, keep the body to one or two sentences.
  // PMT [261231]: later-stage narrations still dropped the tag because the replayed history shows them untagged;
  // the prompt now states the tag is stripped on replay and repeats a tag-only check at the very end.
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
