(function () {
  var scheme = localStorage.getItem("vulkara-color-scheme") || "light"
  var isDark = scheme === "dark" || (scheme === "system" && matchMedia("(prefers-color-scheme: dark)").matches)

  document.documentElement.dataset.theme = "vulkara"
  document.documentElement.dataset.colorScheme = isDark ? "dark" : "light"
})()
