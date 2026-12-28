// PMT ISSUE [261225]: Chinese copy for the plot code block: graph controls, expression editing, parameters and line errors.
export default {
  graph: "函数图像。拖动平移，滚轮缩放。",
  // PMT ISSUE [261225]: 3D 视图的旋转与缩放手势说明。
  graph3d: "三维图像。拖动旋转，滚轮缩放。",
  zoomIn: "放大",
  zoomOut: "缩小",
  resetView: "重置视图",
  // PMT ISSUE [261225]: label the full screen toggle.
  fullscreen: "全屏查看",
  exitFullscreen: "退出全屏",
  parameter: "参数 {{name}}",
  parameterValue: "{{name}} 的值",
  // PMT ISSUE [261225]: 点击参数名展开范围和步长设置。
  parameterRange: "设置 {{name}} 的范围和步长",
  rangeMin: "{{name}} 的最小值",
  rangeMax: "{{name}} 的最大值",
  rangeStep: "{{name}} 的步长",
  step: "步长",
  // PMT ISSUE [261225]: 可编辑表达式面板与可拖动点的文案。
  add: "添加表达式",
  remove: "删除表达式",
  // PMT ISSUE [261225]: 眼睛按钮用于切换公式图形的显示与隐藏。
  hide: "隐藏表达式",
  show: "显示表达式",
  edit: "编辑表达式",
  placeholder: "输入 LaTeX",
  copy: "复制 LaTeX 源码",
  copied: "已复制",
  // PMT ISSUE [261225]: 两种剪贴板路径都失败时提示用户复制失败。
  copyFailed: "复制失败",
  reset: "重置为代码块原文",
  // PMT ISSUE [261225]: 表达式列表与图表之间的分隔条用于左右拖动调整面板宽度。
  resizePanel: "调整表达式面板宽度",
  // PMT ISSUE [261228]: 每个参数独立的时间轴开关与统一播放速度控制。
  timelinePlay: "播放 {{name}} 时间轴",
  timelinePause: "暂停 {{name}} 时间轴",
  timelineSpeed: "播放速度",
  timelineRate: "{{speed}}倍",
  empty: "还没有表达式。",
  "error.syntax": "第 {{line}} 行第 {{column}} 列：语法错误",
  "error.function": "第 {{line}} 行：未知函数 {{name}}",
  "error.arity": "第 {{line}} 行：{{name}} 的参数个数不对",
  "error.assignment": "第 {{line}} 行：无法识别的表达式",
  "error.reserved": "第 {{line}} 行：{{name}} 是保留名称",
  "error.range": "第 {{line}} 行：范围应为 [min, max] 或 [min, max, step]",
  "error.cycle": "第 {{line}} 行：{{name}} 存在循环依赖",
  "error.value": "第 {{line}} 行：无法算出固定值",
  "error.point": "第 {{line}} 行：这里需要点或数值",
  "error.restriction": "第 {{line}} 行：花括号内应为限制条件，例如 {x \\le 1}",
}
