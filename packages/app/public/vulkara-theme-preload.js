(function () {
  var scheme = localStorage.getItem("vulkara-color-scheme") || "light"
  var isDark = scheme === "dark" || (scheme === "system" && matchMedia("(prefers-color-scheme: dark)").matches)
  // PMT [261231]: 主题可切换，首帧读取存储的主题 id，未知值回退默认 vulkara-v2。
  // PMT [261231]: 默认主题改回 vulkara，未知值回退 vulkara。
  var themeIds = ["vulkara", "vulkara-v2"]
  var storedTheme = localStorage.getItem("vulkara-theme-id")
  var theme = themeIds.indexOf(storedTheme) === -1 ? "vulkara" : storedTheme

  document.documentElement.dataset.theme = theme
  document.documentElement.dataset.colorScheme = isDark ? "dark" : "light"
})()
