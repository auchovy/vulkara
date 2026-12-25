export * as SessionSystemPrompt from "./system-prompt.js"

import PROMPT from "./runner/prompt/system.txt"

// PMT ISSUE [261225]: step titles were buried in Mandatory Output Specification rule 3 without an example; a dedicated
// Step Titles section with a concrete <|STEP|> example restores the output contract.
export function make(tools: ReadonlyArray<string>) {
  // PMT ISSUE [261225]: require every requested modification or refactor to record its requirement and date at the
  // exact changed line so repeated edits keep a readable timeline; the system prompt now states this rule.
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
  return prompt.replace("${VULKARA_TOOL_GUIDANCE}", instructions.join("\n"))
}
