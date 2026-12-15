export type NsisPathCase = {
  readonly name: string
  readonly initial: string | undefined
  readonly type?: "REG_SZ" | "REG_EXPAND_SZ"
  readonly after: string
  readonly removed: string | undefined
}

export function nsisPathCases(install: string): NsisPathCase[] {
  return [
    {
      name: "creates PATH when it is missing",
      initial: undefined,
      after: install,
      removed: undefined,
    },
    {
      name: "appends to a plain PATH",
      initial: "C:\\Existing;D:\\Tools",
      after: `C:\\Existing;D:\\Tools;${install}`,
      removed: "C:\\Existing;D:\\Tools",
    },
    {
      name: "keeps variables, empty entries and a trailing separator",
      initial: "%USERPROFILE%\\bin;;C:\\Existing;",
      type: "REG_EXPAND_SZ",
      after: `%USERPROFILE%\\bin;;C:\\Existing;;${install}`,
      removed: "%USERPROFILE%\\bin;;C:\\Existing;",
    },
    {
      name: "keeps a single trailing separator",
      initial: "C:\\Existing;",
      after: `C:\\Existing;;${install}`,
      removed: "C:\\Existing;",
    },
    {
      name: "keeps a leading empty entry",
      initial: ";C:\\Existing",
      after: `;C:\\Existing;${install}`,
      removed: ";C:\\Existing",
    },
    {
      name: "does not duplicate an existing entry regardless of case",
      initial: `${install.toUpperCase()};C:\\Other`,
      after: `${install.toUpperCase()};C:\\Other`,
      removed: "C:\\Other",
    },
    {
      name: "removes every duplicate of its own entry",
      initial: `${install};${install}`,
      after: `${install};${install}`,
      removed: undefined,
    },
    {
      name: "treats an empty PATH as missing",
      initial: "",
      after: install,
      removed: undefined,
    },
    {
      name: "removes its only entry",
      initial: install,
      after: install,
      removed: undefined,
    },
  ]
}
