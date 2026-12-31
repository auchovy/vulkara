(function () {
  var scheme = localStorage.getItem("vulkara-color-scheme") || "light"
  var isDark = scheme === "dark" || (scheme === "system" && matchMedia("(prefers-color-scheme: dark)").matches)

  // PMT [261231]: 与 DEFAULT_THEME_ID 同步，首帧即使用以白色浅色模式为主的 vulkara-v2。
  document.documentElement.dataset.theme = "vulkara-v2"
  document.documentElement.dataset.colorScheme = isDark ? "dark" : "light"
})()
