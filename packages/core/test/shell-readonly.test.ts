// PMT ISSUE [261225]: cover the shell read-only policy used by the exploration guard.
import { describe, expect, test } from "bun:test"
import { ShellReadonly } from "../src/shell/readonly.js"

describe("ShellReadonly", () => {
  test.each([
    "ls -la",
    "cat README.md",
    "git status",
    "git -C packages log --oneline -5",
    "rg -n foo src | head -20",
    "grep -n foo a.ts | wc -l",
    "find . -name '*.ts' -type f",
    "ls -la && cat a.ts",
    'echo "a > b"',
    "which rg",
    "uniq -c a.ts",
  ])("accepts read-only POSIX commands: %s", (command) => {
    expect(ShellReadonly.check(command, "bash")).toBe(true)
  })

  test.each([
    "rm -rf node_modules",
    "git commit -m x",
    "git add .",
    "git diff --output=out.txt",
    "git -c color.ui=never status",
    "ls > out.txt",
    "cat a.ts | tee out.txt",
    "echo hi >> out.txt",
    "ls && rm -rf x",
    "cat $(pwd)",
    "cat `pwd`",
    "find . -exec rm {} +",
    "find . -delete",
    "rg --pre sh foo",
    "git grep --open-files-in-pager=sh foo",
    "git cat-file --filters HEAD:file",
    "sort -o out.txt in.txt",
    "sort --out=out.txt in.txt",
    "sort --out out.txt in.txt",
    "uniq in.txt out.txt",
    "ls &",
    "bash -c 'ls'",
    "echo $HOME",
    "ls; sleep 1",
  ])("rejects POSIX commands with writes or dynamic syntax: %s", (command) => {
    expect(ShellReadonly.check(command, "bash")).toBe(false)
  })

  test.each([
    "Get-ChildItem -Path packages/ui/src -Recurse -File | Select-String -Pattern 'katex' -List | Select-Object -ExpandProperty FullName",
    "ls",
    "cat README.md | Select-Object -First 5",
    "git status",
    "Get-ChildItem -Name",
    "Get-Content a.ts -TotalCount 10",
  ])("accepts read-only PowerShell commands: %s", (command) => {
    expect(ShellReadonly.check(command, "pwsh")).toBe(true)
  })

  test.each([
    "Remove-Item a.ts",
    "Set-Content a.ts 'x'",
    "Get-ChildItem > out.txt",
    "Get-ChildItem | Out-File out.txt",
    "Get-ChildItem | Where-Object { $_.Length -gt 10 }",
    "Get-ChildItem $(Get-Date)",
    "& 'C:\\Tools\\x.exe'",
    "Get-ChildItem; Remove-Item x",
    "New-Item a.txt",
  ])("rejects PowerShell commands with writes or dynamic syntax: %s", (command) => {
    expect(ShellReadonly.check(command, "pwsh")).toBe(false)
  })
})
