# Plugins

`plugins/` 下的每个插件都可能向 Explore 贡献身份标：插件的 `METAINF.display.icon`，以及随包技能 `SKILL.md` frontmatter 里的 `icon`。这些图标会和内置技能、其他插件并排显示在同一列，规格必须一致。

## 图标规范

### 基准

浏览器（`packages/plugin-browser/src/skill.ts`）和插件创造（`packages/kernel/src/plugin/skill/creator.md`）是基准形态：24×24 画布、满铺底色、一个居中主体。新增或修改图标一律对齐它们。

### 画布与底色

- 画布固定 `viewBox="0 0 24 24"`，不写死 `width` / `height`，尺寸由容器决定。
- 第一层必须是满铺底色：`<rect width="24" height="24" rx="7" fill="…"/>`。
- 不要内缩。`x="3" y="3" width="18" height="18" rx="5"` 这种写法会和基准图标差一圈，并排时一眼看出两套规格。
- 圆角固定 `rx="7"`，不要因为容器看起来更圆就改小或去掉。
- 底色用纯色；同色系渐变可以（ITSM 的蓝 → 青是唯一现存的例子）。不要多色相渐变。

### 主体

- 只有一个视觉主体，包围盒中心落在 `(12, 12)`，两轴都要对；描边算进包围盒。
- 允许「圆角矩形底 + 白色/浅色内部符号」，插件创造和 dbro 都是这个做法。
- 只用直线、圆、椭圆和对称弧。不手写自由贝塞尔曲线，缩到 24px 边缘一定糊。
- 线宽 1.2–1.6，`stroke-linecap` 和 `stroke-linejoin` 都用 `round`。
- 主体与底色要有明度差；不要深底配深图。
- 一个图标不超过三个色相。

### 禁止

投影、外发光、模糊滤镜、位图、`<image>`、外部字体、`<style>`、脚本、文字或字母当主体、emoji。

### id 唯一

渐变、裁剪等 `id` 必须带插件或技能 id 前缀（例如 `changhong-itsm-body`）。多个图标同页渲染，`id` 冲突会让后渲染的图标引用到别人的渐变。

### 尺寸自检

同一图标在 96 / 40 / 24 / 16 px 下都要能认出一个主体，并在浅色与深色背景上都可读。

### 宿主挂载图标

侧栏行和会话面板标签用的是另一套标：`MainSurface.icon` 和 `session.panel` 的 `MenuItem.icon` 由插件自己给内联 SVG，宿主只按 16px 渲染，不查图标目录。

- 画布 `viewBox="0 0 16 16"`，线宽 `1.33`，`stroke-linecap` / `stroke-linejoin` 都用 `round`，颜色只用 `currentColor`。
- 包围盒中心落在 `(8, 8)`，描边算进包围盒；单色线稿，不铺底色。
- 需要实心的部分（如 ITSM 的夹子）用 `currentColor` 填充：16px 下描边版会和相邻的边糊成一条。
- 它和上面的应用图标是两套：`METAINF.display.icon` 只给探索页，不要把 24 栅格的彩色标塞进 `icon`。

## 探索页如何渲染它

- 列表 tile 是 40×40，`border-radius: var(--radius-sm)`，`overflow: hidden`。自带底色的 mark 铺满 tile，`rx=7` 缩到 40px 约是 11.7px，会被 tile 裁到 6px——SVG 里仍然写 7，因为详情页和安装对话框按 24px 直接显示。
- 没有 icon 的条目由 tile 的 tone 色兜底，共享 glyph 用 `currentColor`（近白）画主体。所以自带 icon 的条目必须铺满整块、不能留透明边，否则会与 fallback 的实心色块不一致。
- `tile` 的圆角规格与头像一致（`--radius-sm`），不要把它改回按百分比计算的圆角。

## 改完图标之后

- `METAINF` 是源文件；`dist/` 不入版本库，由 `bun run build` / `bun run pack` 生成。Explore 读的是 `~/.distribution/` 下的 `.vkx`，改完源文件要重新打包才看得到变化。
- 完整画法与取舍见 `skills/icon-design/SKILL.md`；`packages/kernel/src/plugin/skill/creator.md` 的图标一节以本文件为准。改这里的规则时，同步那两处，别让它们再各写一套。
