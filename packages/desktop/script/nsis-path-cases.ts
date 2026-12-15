export type NsisPathCase = {
  readonly name: string
  readonly initial: string | undefined
  readonly type?: "REG_SZ" | "REG_EXPAND_SZ"
  readonly after: string
  readonly removed: string | undefined
}

export function nsisPathCases(install: string): NsisPathCase[] {
  // 默认 NSIS_MAX_STRLEN 是 1024（含结尾 NUL），这里构造明显超过它的 PATH，防止退回到 NSIS 字符串变量。
  const longPrefix = Array.from(
    { length: 48 },
    (_, index) => `C:\\Program Files\\Toolset ${index}\\bin`,
  ).join(";")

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
    {
      name: "keeps a PATH longer than NSIS_MAX_STRLEN",
      initial: `%USERPROFILE%\\bin;${longPrefix};C:\\Existing;`,
      type: "REG_EXPAND_SZ",
      after: `%USERPROFILE%\\bin;${longPrefix};C:\\Existing;;${install}`,
      removed: `%USERPROFILE%\\bin;${longPrefix};C:\\Existing;`,
    },
    {
      name: "finds an existing entry beyond NSIS_MAX_STRLEN",
      initial: `${longPrefix};${install}`,
      type: "REG_EXPAND_SZ",
      after: `${longPrefix};${install}`,
      removed: longPrefix,
    },
  ]
}
