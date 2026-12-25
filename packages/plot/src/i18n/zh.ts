// PMT ISSUE [261225]: Chinese copy for the plot code block: graph controls, parameter labels and line errors.
export default {
  graph: "函数图像。拖动平移，滚轮缩放。",
  zoomIn: "放大",
  zoomOut: "缩小",
  resetView: "重置视图",
  // PMT ISSUE [261225]: label the full screen toggle.
  fullscreen: "全屏查看",
  exitFullscreen: "退出全屏",
  parameter: "参数 {{name}}",
  parameterValue: "{{name}} 的值",
  "error.syntax": "第 {{line}} 行第 {{column}} 列：语法错误",
  "error.function": "第 {{line}} 行：未知函数 {{name}}",
  "error.arity": "第 {{line}} 行：{{name}} 的参数个数不对",
  "error.assignment": "第 {{line}} 行：无法识别的表达式",
  "error.reserved": "第 {{line}} 行：{{name}} 是保留名称",
  "error.range": "第 {{line}} 行：范围应为 [min, max] 或 [min, max, step]",
  "error.cycle": "第 {{line}} 行：{{name}} 存在循环依赖",
  "error.value": "第 {{line}} 行：无法算出固定值",
}
