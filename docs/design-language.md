# Vulkara 客户端设计语言

本文件是客户端样式的唯一规范。`packages/app`、`packages/ui`、`packages/session-ui`、`packages/gui-plugins` 的任何视觉改动都必须符合这里的规定；与本文件冲突的旧注释、旧 token 名，一律以本文件为准并顺手修正。


## 1. 总原则

1. **只有一套。** 同一个视觉角色在整个客户端里只有一个实现方式：一种浮层背景、一种卡片背景、一种按钮圆角、一套圆角阶梯、一套字号阶梯。
2. **组件里不写裸值。** 颜色、字号、行高、圆角、阴影、描边、时长一律取语义变量。新增字面量即视为缺陷。
3. **状态写到可访问属性上。** 用 `:hover`、`:focus-visible`、`[aria-selected]`、`[data-state]`、`[data-size]` 驱动样式，禁止发明 `.is-active` 这类与真实状态无关的类名。
4. **不新增档位。** 需要新值时，先证明现有阶梯无法表达，并且该值会被复用三次以上。

## 2. 颜色

三层结构，组件只能碰第三层。

| 层 | 例子 | 谁能用 |
| --- | --- | --- |
| 原始色 | `--v2-grey-300`、`--v2-red-800`、`--v2-alpha-dark-8` | 只有 `packages/theme/src/styles/base.css` |
| 语义色 | `--v2-text-text-base`、`--v2-background-bg-layer-02`、`--v2-state-fg-danger` | 所有组件 |
| 组件变量 | `--menu-v2-fg`、`--composer-code-block-surface` | 同组件的样式表内部 |

语义色族：

- 背景 `--v2-background-bg-*`：`base` 画布、`layer-01…04` 依次抬升、`inverse`、`contrast`、`accent`。
- 文字 `--v2-text-text-*`：`base` 主要、`muted` 次要、`faint` 弱化、`inverse` 反色、`accent`。
- 图标 `--v2-icon-icon-*`：与文字同构。
- 边框 `--v2-border-border-*`：`muted`、`base`、`strong`、`focus`。
- 叠加 `--v2-overlay-simple-overlay-*`：`hover`、`pressed`、`scrim`。悬停/按下底片用它，不要写 `rgba(0,0,0,.04)`。
- 状态 `--v2-state-{bg,fg,border}-{success,warning,danger,info}` 成组使用，不要混搭。

禁止在组件里出现 `rgba()`、`#rrggbb`、`hsl()` 字面量。需要新透明度时用 `color-mix(in srgb, var(--v2-grey-1100) 8%, transparent)` 这类基于已有色的写法，而不是新造一个颜色。

> 组件样式内的字面颜色已清理：样式表只引用语义 token；`mask-image` 渐变里的 `#000`/半透明黑是遮罩，不是配色。`packages/theme/src/styles/base.css` 存共享的原始色板与结构 token，`packages/theme/src/styles/themes/` 下的主题文件是唯一包含主题颜色值的地方，每个主题一个文件（`vulkara.css`、`vulkara-v2.css`），由 `data-theme` 选择生效，运行时不再注入第二份主题 token。`app/src/knowledge/workspace/workspace.css` 仍有少量既有 `palette-direct` 分类色，改动该文件时顺手收口。

## 3. 材质：浮层只有一种配方

小面积浮层——菜单、下拉、Popover、Popover 内的列表、Tooltip、Toast、浮动工具条、悬浮卡片——统一使用：

```css
background: var(--v2-material-surface-strong);
backdrop-filter: var(--v2-material-blur-thick);
-webkit-backdrop-filter: var(--v2-material-blur-thick);
border-radius: var(--radius-popover);
box-shadow: var(--v2-elevation-overlay);      /* 菜单/下拉用 --v2-elevation-floating */
```

- `surface-strong` = 底色 64% 不透明，为的是压在彩色/高对比内容上仍可读。
- `surface`（72%）= 只给**非浮层**的大面积半透明容器用，浮层不用。
- `blur-thick` = `blur(30px) saturate(180%)`；`blur-regular` 只给大面积背景层用。
- 遮罩层只用 `--v2-overlay-simple-overlay-scrim` 压暗，**不要加 `backdrop-filter`**：遮罩一旦模糊，弹窗外圈会出现第二层磨砂环，看起来像一圈光晕。

**模态弹窗是厚磨砂，不是薄玻璃**：

玻璃画在**外扩 4px 的伪元素**上，容器自身保持 `background: transparent` 并由圆角 `overflow: hidden` 裁掉外扩部分：

```css
[data-slot="dialog-container"] {
  position: relative;
  isolation: isolate;
  background: transparent;
  border-radius: var(--radius-popover);
  overflow: hidden;
  box-shadow: var(--v2-elevation-sheet);   /* 只有一圈 6% 亮边，没有顶部亮线 */
}
[data-slot="dialog-container"]::before {
  content: "";
  position: absolute;
  inset: -4px;
  z-index: -1;
  border-radius: calc(var(--radius-popover) + 4px);
  background: var(--v2-material-surface-sheet);   /* 深色 44% / 浅色 58% */
  backdrop-filter: var(--v2-material-blur-sheet); /* 见下方"云斑" */
}
```

**必须外扩**：Chromium 在 `backdrop-filter` 元素自身的边界处，取的是未模糊的原始页面像素，只要背后压着一行字，边框上就会透出一条 1–2px 的亮线——这就是「边缘光晕」的真正来源，靠调阴影永远去不掉。外扩 4px 再让容器裁掉，脏边落在裁剪区外。同理，弹窗上**不要**再写 `inset` 描边。

**云斑是背景内容，不是模糊伪影**。在纯色背景上扫过 12–220px 的全部半径，弹窗内部的亮度极差恒为 `0.00` —— Chromium 的 `backdrop-filter` 本身不产生任何斑块。云斑 100% 来自背后内容的低频明暗（文字密度、卡片、以及半透明窗口透上来的壁纸），这些信息在模糊后依然存在。因此：**加大模糊只能把云摊软，摊不掉**；`contrast` 才是唯一能压掉它的旋钮。

```css
/* 深色：contrast 压到 0.18，靠 saturate 把色相单独拉回来 */
--v2-material-blur-sheet: blur(72px) saturate(200%) contrast(0.18) brightness(0.4);
/* 浅色 */
--v2-material-blur-sheet: blur(72px) saturate(150%) contrast(0.45) brightness(1.06);
```

`contrast` 把背景压向中灰、`brightness` 再归位到弹窗该有的明度，透出的只剩色相和极缓的明暗——macOS vibrancy 就是这个做法。**两个模式必须各自定义**：深色缺省会继承浅色那条链，弹窗会发灰。

**`saturate` 是免费的那一半**：它只放大色相差异，完全不改变亮度分布，所以提高它对云斑零副作用，是"透明可感知"唯一不付代价的来源。需要更透时先加 `saturate`，不要放开 `contrast`——实测 `contrast` 每从 0.18 升到 0.35，极端背景下的极差就从 4 涨到 10 级。

这就决定了透明感的物理上限：**明暗被压掉之后，透明只能表现为色相**。深色主题下壁纸本身被系统调暗，色差本就很小，所以玻璃看起来会接近"哑光"，这是零云斑的代价，不是 bug。

判据：弹窗内部纯背景区域的亮度极差（p95 − p5）应 ≤ 10 级；超过 20 级肉眼就是云斑。

弹窗后面是一整页文字，不是壁纸。菜单的 30px 在弹窗尺寸上会把每一段文字透成一团云，看久了像水渍；72px 才把整页融成一片均匀的雾。**不要靠加厚底色去压云斑**，那只会让弹窗变成实心板。

**遮罩单独一套，也只有一处**：`--v2-overlay-dialog-scrim`（颜色，深色与浅色都 20%）加 `--v2-overlay-dialog-scrim-blur`（`blur(6px)`）。遮罩的颜色和模糊都由这两个 token 给出，`dialog-overlay`、WSL/SSH 覆写、`answer` 的原生 `::backdrop` 全部引用它们，不允许任何浮层自己再写一份 `rgba()` 或 `blur()`。菜单用的 40–60% 遮罩会把玻璃前的内容先压掉一半，弹窗再透就什么也看不出来。

**边缘只留一圈**：`--v2-elevation-sheet` 只带 `0 0 0 0.5px` 的 6% 亮边，没有顶部亮线；不要让弹窗再叠 `inset` 描边，两层叠起来就是一圈光晕。

所有模态弹窗共用这一套：设置、模型选择、未配置提供商的引导框、确认框、提供商连接表单、WSL/SSH 弹窗。不允许任何弹窗自己再写一层 `surface-strong` 或自绘边框阴影。

面板内的粘性标题栏不透出下方滚动的行，也不另画更亮的底色：用 `--v2-material-surface-dialog-solid`（`surface-strong` 合成在压暗页面上的不透明色）铺实底，底部渐隐从同一颜色过渡到透明；`prefers-reduced-transparency` 下与面板一同切到不透明孪生。

**卡片不适用这一节。** 静态卡片、列表容器、代码块是实色表面，用 `--v2-background-bg-layer-0x` 或 `var(--v2-material-surface)`，不加模糊、不加浮层阴影。

## 4. 圆角

五档 + 胶囊。档位由元素的**角色和高度**共同决定，不是逐处拍脑袋。

| token | 值 | 用途 |
| --- | --- | --- |
| `--radius-xs` | 4px | 行内小元素：标签底、状态底、缩略图、代码片段 |
| `--radius-sm` | 6px | 小控件内部块、小按钮内层 |
| `--radius-md` | 8px | **默认控件**：按钮、图标按钮、菜单行、列表行、下拉选项、标签页 |
| `--radius-lg` | 12px | **小输入与容器**：输入框、搜索框、下拉选择框、卡片、面板、代码块 |
| `--radius-xl` | 12px | Tailwind `rounded-xl` 兼容别名，与 `--radius-lg` 同值，不得引入新视觉 |
| `--radius-2xl` | 24px | **大输入容器**：composer 卡片、空状态 prompt，以及高度 ≥ 40px 的输入容器 |
| `--radius-popover` | 12px | 浮层外壳（见第 3 节） |
| `--radius-pill` | 999px | 胶囊，白名单见下 |

胶囊白名单，仅限这些：

- 圆形身份元素：头像、头像角标、状态点、来源图标、步骤序号、语音角标。
- 开关轨道与滑块、单选/复选的圆点。
- 进度条轨道与填充、分段指示、滚动条、滚动视图滑块、resize handle、移动端抽屉把手。
- 徽标、标签、计数、芯片。
- 发送按钮（圆形 28×28）。

**不合法**：普通按钮、图标按钮、菜单行、下拉选项、导航项、列表行、标签页、对话框按钮。这些一律 `--radius-md`。宽度大于高度三倍的行状元素禁止胶囊。

**输入框按高度分两档。**

- 高度 24–36px 的独立输入框、搜索框、下拉触发器：`--radius-lg`（12px）。它们离半高很近，再大就会被浏览器截成胶囊。
- 高度 ≥ 40px 的大输入容器（composer 卡片、空状态 prompt、多行编辑卡）：`--radius-2xl`（24px）。圆角绝对值够大，才有图里那种"厚实又柔和"的观感。

判定方式是量高度，不是看它叫什么。composer 收起成单行时也保持 `--radius-2xl`，靠 150ms `border-radius` 过渡，不要切成胶囊——单行胶囊是旧方案，已废弃。例外只有行内重命名（`inline-input`）保持 `--radius-md`，它贴在行里，放大后会把行撑变形。

**圆形一律写 `var(--radius-pill)`，不写 `50%`。** 宽高相等的元素上两者等价，但 `50%` 是裸值，会让下一个读者误以为这里可以自由取值；唯一例外是 `glow-orb.css` 的椭圆光晕。

**私有圆角变量只是别名。** 每个区域可以有自己命名的圆角变量（`--radius-control`、`--settings-radius-md`、`--command-palette-radius-row` …），但赋值必须指向上面五档之一，不得写像素字面量，也不得自己造新档。现有命名区域已全部改为引用全局档位。

## 5. 阴影

只用四档，不写 `box-shadow` 字面量：

- `--v2-elevation-elements` 半个像素的贴地感，用于可交互元素。
- `--v2-elevation-raised` 卡片抬升。
- `--v2-elevation-floating` 菜单、下拉、Popover、悬浮工具条。
- `--v2-elevation-overlay` 模态弹窗、Toast。

内阴影只用于描边（第 6 节）。多层阴影已经在 token 里组合完毕，组件不要自己拼。

## 6. 描边

统一使用内描边，不额外占盒模型：

```css
box-shadow: inset 0 0 0 0.5px var(--v2-border-border-muted);
```

- 常规分隔：`--v2-border-border-muted` 或 `--v2-border-border-base`。
- 强调边界：`--v2-border-border-strong`。
- 禁止 `border: 1px solid rgba(...)` 作为装饰；`border` 只用于真正需要占据布局空间的场景（输入框、表格），且颜色取 `--v2-border-border-*`。

## 7. 间距与尺寸

间距阶梯只有这些值，中间的 5/7/9/11/13/14/18/22/26/28 一律不用：

| 值 | 用途 |
| --- | --- |
| 0 | 贴合 |
| 1px | 只作分隔线：列表行之间的 hairline gap、内描边补偿。不作布局间距 |
| 2px | 图标与文字紧贴、徽标内边距、状态点偏移 |
| 4px | 最小布局间距：标签内、图标旁、行内元素之间 |
| 6px | 小间距：按钮内、紧凑行 |
| 8px | 默认间距：控件之间、卡片内边距 |
| 10px | 紧凑控件的水平内边距：按钮、输入框、工具条 |
| 12px | 卡片内边距、列表行内边距、区块内部 |
| 16px | 区块间距、对话框内边距、页面横向边距 |
| 20px | 大区块、页面级留白 |
| 24px | 页面分区之间、标题上方留白 |
| 32px | 页面级大分区 |

本次已归并：`5px → 4px`、`14px → 12px`、`28px → 24px`。新增间距必须落在上表，不允许为了"看起来刚好"写中间值。

控件高度：32 / 30 / 28 / 26 / 24 / 22 / 20。按钮用 26（small）、30（normal）、32（large）；设置页的紧凑控件、侧栏搜索框与小回退按钮用 28；独立输入框可用 24 或 32。36 不是阶梯值，不要用。

图标尺寸：12 / 14 / 16 / 20。图标按钮容器不小于 20×20。

圆角与高度成对：24 以下高度用 `--radius-sm` 到 `--radius-md`，28 以上用 `--radius-md`。

### 层级（z-index）

跨组件层叠只允许用这九档，定义在 `patterns/layers.css`：

| token | 值 | 用途 |
| --- | --- | --- |
| `--layer-base` | 0 | 常规文档流 |
| `--layer-raised` | 1 | 卡片内提升、贴图、装饰 |
| `--layer-sticky` | 10 | 吸顶头、粘性工具条 |
| `--layer-dropdown` | 20 | 菜单、下拉、选择器面板 |
| `--layer-popover` | 30 | tooltip、悬浮卡、右键菜单 |
| `--layer-overlay` | 40 | 抽屉、侧栏面板、遮罩 |
| `--layer-dialog` | 50 | 对话框 |
| `--layer-toast` | 60 | 通知 |
| `--layer-top` | 1000 | 全局导航、调试层 |

规则：

1. 组件**内部**的相对层叠（`1`、`2`、`3`、`-1`）保持字面量，它只相对自己的 stacking context。
2. 需要压过其它组件的层，一律用 token，不写字面量。
3. 成对相邻值（`50/51`、`40/41`、`20/21`）是"容器 + 子元素"的关系，子元素在容器自己的上下文里，不要为了统一把它们合并成同值。

## 8. 字号与行高

字号只有这些值，中间不留小数：

| 值 | 用途 |
| --- | --- |
| 11px | 极小标注、角标、时间戳、键位 |
| 12px | 次要文本、按钮、菜单项、说明 |
| 13px | 正文与界面主字号 |
| 14px | 强调正文、标题 |
| 15px | 长文本输入（composer）与说明段落 |
| 16px | 小节标题 |
| 18px | 小节标题、卡片内大标题 |
| 20px | 页面标题（设置页、模块页的 h1/h2） |
| 24px | 展示级数字/图标 |
| 30px | 空状态或品牌级大字号，全客户端仅一处 |

唯一豁免：14px 以下的圆形角标（单字符标记）可低于 11px（现用 8px）。

行高与字号配对，只用这几个值：14、16、18、20、22、24、28。

- 11/12px 文字配 16 或 18。
- 13px 配 18 或 20。
- 14/15px 配 20 或 22。
- 16px 以上配 24 或 28。

命名 token（`--font-size-x-small` 等）可用，但语义以本表为准；新增字号必须先进本表。

## 9. 动效

时长只有六个值：`85ms` `120ms` `150ms` `200ms` `240ms` `480ms`（`0ms` 用于关闭过渡）。

- 85ms：按下、悬停即时反馈。
- 120ms：颜色、背景、透明度过渡。
- 150ms：展开、位移。
- 200ms：浮层进出、淡入淡出。
- 240ms：较大的布局位移。
- 480ms：入场大动画。

缓动：

- 通用 `cubic-bezier(0.22, 1, 0.36, 1)`。
- 简单淡入淡出 `ease-out`。

300ms 以上只允许用于骨架屏、加载、呼吸类循环动画，且必须在 `prefers-reduced-motion: reduce` 下停止。

## 10. 组件

**按钮** `[data-component="button-v2"]`：圆角 `--radius-md`，高度 26/30/32，字号 12px，行高 20px。变体只改颜色与图标，**不改圆角、不改高度**。

按钮的场景分工，按“这屏最想让用户点哪个”判定，不是按外观喜好选：

| 变体 | 场景 | 用量锚点 |
| --- | --- | --- |
| `submit` | 表单提交的唯一主操作：发送消息、对话框确定、保存。**每个视图最多一个** | 21 |
| `contrast` | 一般强调动作，与 `submit` 同外观（深底浅字）。不需要表单语义时用它：空状态主按钮、标题栏紧凑主按钮 | 39 |
| `neutral` | 默认次级动作：取消、返回、关闭、卡片内操作。白底 + 0.5px 描边 | 138 |
| `outline` | 需要更明确边界但没有填充时。用于可反复出现的动作，替代 `neutral` 的纸面感 | 5 |
| `ghost` | 无底色，悬停才出底。列表行内、工具栏、可以重复出现的文字动作 | 55 |
| `ghost-muted` | 比 `ghost` 更弱，图标默认 muted 色。不抢注意力的图标按钮：标题栏、行尾、卡片角 | 127 |
| `ghost-faint` | 最弱，纯装饰性图标，不承载主要动作 | 3 |
| `ghost-danger` | 行内破坏性动作：菜单项、列表行删除。不弹确认 | 5 |
| `danger` | 破坏性动作的最终确认：删除对话框的确认键 | 8 |
| `warning` | 不可逆但非删除：重置、覆盖、断开 | — |
| `loading` | 不是颜色变体，是禁用交互的加载态。**必须与原变体叠用**，单独用会丢失语义 | — |

判定规则：

1. 先问“这屏想让用户点哪个”。答案只许一个，用它 `submit` 或 `contrast`。
2. 其余按钮降到 `neutral`（有边界的次要动作）或 `ghost` / `ghost-muted`（无边界）。
3. 同一行、同一组按钮高度必须一致，`data-size` 取同一个值。
4. 纯图标一律用 `icon-button-v2`，不要 `button-v2` + 只有图标。
5. 菜单行、下拉项、列表行不是按钮，不要塞 `button-v2` 进去，用 `menu-v2-item` 或行样式。
6. 一个视图里实心按钮最多一个。实心旁边放 `neutral` 或 `ghost`，绝不放第二个实心。
7. `danger` 只在确认对话框里出现，`ghost-danger` 只在行内出现。两者不能互换。

尺寸：

- `small`（26）：表格行、工具栏、密集列表、对话框底部的小动作。
- `normal`（30）：对话框底部、设置行、大多数表单。
- `large`（32）：空状态主按钮、首次使用引导、唯一的页级动作。

**图标按钮** `[data-component="icon-button-v2"]`：圆角 `--radius-md`，容器 20/24/28，图标居中，无可见焦点环。

**输入框** `[data-component="text-input-v2"]`：小尺寸，圆角 `--radius-lg`（12px），高度 24/32，保留焦点环。搜索框同样是 `--radius-lg`，不许做成胶囊——它必须和同一行其它输入框、下拉框对齐。命令面板、新会话位置选择器、设置页搜索、模型卡片的搜索框都按这个走。

**composer / 大输入卡片**：圆角 `--radius-2xl`（24px）。卡片的填充、边缘、阴影画在同一个 wrapper 上，内部 `[data-component="composer"]` 用 `border-radius: inherit`，不要在内部再写一次圆角。单行形态（`--radius-composer-single-line`）同样是 24px，不要退回胶囊。

**下拉选择** `[data-component="select-v2"]` 的触发器与输入框同档 `--radius-lg`，因为它外观上就是一个输入框；选项列表里的行仍是 `--radius-md`。

**分段控件** `[data-component="segmented-control-v2"]`：互斥的分类切换只有这一个实现。轨道 `--radius-md`，选中段 `--radius-sm`（内缩 2px，与轨道同心），指示器滑动 `spring visualDuration 0.15`。只有两档尺寸：

| `size` | 高度 | 段内边距 | 字号 | 场景 |
| --- | --- | --- | --- | --- |
| 默认 | 28 | 0 12 | 13 | 对话框、设置页、页面级分类 |
| `compact` | 24 | 0 10 | 12 | 工具栏、列表页头、紧凑行 |

规则：

1. 只要满足“同一组选项、互斥、切换后同一区域内容变化”，就用 `SegmentedControl`，不要手写 `<div class="…">` + `<button aria-pressed>`。
2. 宽度由内容决定（组件默认 `width: auto`）；需要铺满时加 `segmented-control-v2--full-width`，不要写死像素。
3. 段内允许放图标与计数（如 `已选 12`），但段本身不接受局部圆角、高度、字号覆盖。缺一个尺寸就加 `size` 档，不要在调用点写 CSS。
4. 页面级的分页签（带栏高、底边线、内容区）仍用 `Tabs`；`SegmentedControl` 只做轻量分类，不承载页面容器。
5. 页面级分类放在标题之下、内容之上，左对齐，宽度只包住标签（`align-self: flex-start`）。放在标题之上、或被 flex 列拉成整行长条，都会让它读成分栏而不是切换。
6. 分类名只出现一次：标题写页面名、分类写在按钮上。标题和按钮都写「插件」，用户会以为有两个入口。


**设置行与设置列表**：一律 `SettingsRow` + `SettingsList`，不要手写行。行标题 `14px/400`（`--v2-text-text-base`），行描述 `13px/400`（muted），行最小高度 56，控件列右对齐。分组标题只有一种：`13px/400` + muted + `--line-height-compact`（`.settings-section-title`），禁止再写 12px/500 之类的变体。

**对话框表单字段**：竖向堆叠，标签 `13px/500` + 控件，字段内间距 6、字段之间 16。它比设置行紧凑一档是因为没有「标题 + 描述」两级结构，不是风格偏差；两者共用同一套圆角、描边与控件高度。

**卡片**：实色背景 + `--radius-lg` + `--v2-elevation-raised` 或内描边。不加模糊。

**菜单/下拉**：容器 `surface-strong` + `radius-popover` + `elevation-floating`；行 `--radius-md`，高度 30 或 26，悬停用 `--v2-overlay-simple-overlay-hover`。

**弹窗**：遮罩 `--v2-overlay-dialog-scrim` + `--v2-overlay-dialog-scrim-blur`；容器 `surface-sheet`（深 44% / 浅 58%）+ `blur-sheet`（见第 3 节的完整链）+ `radius-popover` + `elevation-sheet`（不再叠 inset 描边）；内部区块圆角不得大于外壳。

**Toast**：与弹窗同配方，`radius-popover`。

**Tooltip**：`surface-strong` + `radius-popover`，不留胶囊。

## 11. 状态

- 悬停：`--v2-overlay-simple-overlay-hover`；按下：`--v2-overlay-simple-overlay-pressed`。
- 选中：使用对应的 `[aria-selected="true"]`、`[aria-current]`、`[data-selected]`，并同时改变文字色与背景，不要只改背景。
- 禁用：`opacity: 0.4` 或 `--v2-text-text-faint`，不加额外边框。
- 危险操作：`--v2-state-fg-danger` 文字 + `--v2-state-bg-danger` 底。
- 产品决定：控件不画焦点环，只有文本输入保留；键盘焦点仍必须可见地移动。
- 焦点环宽度只有 **2px**，颜色只有两种：控件用 `--v2-border-border-focus`（实色 accent），紧凑图标按钮用 `--v2-focus-ring-color`（45% 柔环）。`3px` 已全部消除。
- 会被容器裁掉的控件（输入框内的小按钮、表格单元格）用 `outline: 1px solid var(--v2-border-border-focus)` + `outline-offset: -1px`，这是唯一允许 1px 的焦点场景。
- 焦点环不改变布局：`outline` 不占空间，不要用 `box-shadow` 模拟或加 padding 让位。

## 12. 降级

- `prefers-reduced-transparency: reduce`：模糊置为 `none`，`surface` 与 `surface-strong` 切换到不透明孪生 `--v2-material-surface-opaque` / `--v2-material-surface-strong-opaque`。已在 `packages/ui/src/styles/base.css` 全局实现，新加的浮层只要用 token 就自动生效。
- `prefers-reduced-motion: reduce`：所有 `transition` / `animation` 归零或改为瞬时，循环动画必须停止。
- `forced-colors`：依赖内描边而非背景色表达边界。

## 13. 提交前检查

- [ ] 没有新增 `border-radius` 字面量，没有新增 `9999px`。
- [ ] 没有新增 `font-size` / `line-height` 字面量超出第 8 节的表。
- [ ] 浮层用了 `surface-strong` + `blur-thick` + `radius-popover`。
- [ ] 卡片没有加模糊。
- [ ] 按钮和行状元素不是胶囊。
- [ ] 颜色取自语义 token，没有 `rgba()` / `#hex`。
- [ ] 阴影取自四档 token。
- [ ] 动效时长属于第 9 节。
- [ ] 语义色只走 `critical` / `warning` / `success` / `info` 四组，没有直用红黄绿蓝调色板。
- [ ] 错误只呈现一次，且落在字段、区域、toast、对话框四层里正确的一层。
- [ ] 确认框只用于不可撤销的破坏性操作，取消在左、危险键在右。
- [ ] 在 Electron 客户端 `bun run dev:desktop` 里实际看过浅色与深色。

其中一半由脚本兜底，不靠人眼：`script/check-design-language.ts` 扫 `packages/{ui,app,session-ui,gui-plugins,desktop}` 的 `.css` 与 `.tsx`，命中即 error、退出码非 0。

| 规则 | 拦什么 |
| --- | --- |
| `radius-literal` | `border-radius` 不是 `var(--radius-*)`，或简写里出现档位外的像素 |
| `font-size-literal` / `line-height-literal` | CSS 字号、行高超出第 8 节阶梯 |
| `spacing-literal` | `padding` / `margin` / `gap` 落在 1px 内边距与 4px 网格之外 |
| `palette-direct` | 直用 `var(--v2-red-*)` 一类调色板 |
| `z-index-literal` | `z-index` 不是 `var(--layer-*)`（组件内部相对层叠 1/2/3/-1 放行） |
| `tone-per-value` | 组件 CSS 里出现 `[data-tone="warning"]` 这类逐档枚举 |
| `tailwind-typography` | TSX 里 `text-[…px]` / `leading-[…px]` 超出阶梯 |

白名单只有三处，且都写在脚本里：装饰色允许 `packages/theme/src/styles/`、`knowledge.css`、`session-status.css`、`quote-highlight.css`；`50%` 只允许光球；`[data-tone="…"]` 只允许 `patterns/semantic-tone.css`。全量跑 `bun script/check-design-language.ts`，只查改动加 `--changed --base=<ref>`；两者都已接进 `bun run lint` 与 `bun run lint:changed`。

## 14. 语义色

四组语义，只有这四组：`critical`（红）、`warning`（黄）、`success`（绿）、`info`（蓝）。每组各带 `surface-*`、`text-on-*`、`border-*`、`icon-*` 四个角色，每角色三档 `base` / `weak` / `strong`。

含义固定，不许借用：

| 组 | 只表示 | 不表示 |
| --- | --- | --- |
| `critical` | 错误、失败、破坏、不可逆 | "重要"、强调、品牌 |
| `warning` | 可能出问题、需要留意、降级运行 | 破坏性操作（那是 `critical`） |
| `success` | 已完成、成功 | "正常运行"、在线（那是中性状态点） |
| `info` | 中性告知、提示、引导 | 成功（那是 `success`） |

取用规则：

1. 组件里禁止直接写 `--v2-red-*`、`--v2-yellow-*`、`--v2-green-*`、`--v2-blue-*`，一律走语义 token。已登记的例外只有装饰用途：知识库分类色、引用高亮、光球、状态渐变。
2. 文字压在语义底上，必须用 `--text-on-*-*`，不要自己算对比度。
3. 描边用 `--border-*-base`，悬停 `--border-*-hover`，选中 `--border-*-selected`。
4. 图标用 `--icon-*-base`。
5. 链接、选中态、强调用 `--*-accent`，不要拿 `blue-*` 调色板顶替。
6. 一个元素上不同时出现两种语义色。

落地只有一条链路，不要自己接第二条：

- 一组色调只在 `--v2-state-*`（`bg` / `fg` / `border`，浅深各一套）里定义一次。
- `patterns/semantic-tone.css` 把 `--v2-state-*` 映射成 `--tone-surface` / `--tone-text` / `--tone-border` / `--tone-icon`，并按 `data-tone="critical|warning|success|info"` 分发。
- 组件只做两件事：容器上给 `data-tone`，内部需要着色时读 `var(--tone-*)`；规则必须是值无关的 `[data-tone]`，不许再写 `[data-tone="warning"]`（`tone-per-value` 规则拦这个）。
- 没有容器可依附的单点颜色（表单报错、状态圆点、toast）直接读 `--v2-state-*`，不要再造第三套语义名。

## 15. 反馈与错误

按"错误归属哪一层"选形态，从上往下够用就停：

| 层级 | 形态 | 场景 | 要求 |
| --- | --- | --- | --- |
| 字段 | 输入框 `data-invalid` + 下方 11px 红字 | 单个字段校验失败 | 错误紧贴字段，不弹 toast |
| 区域 | 行内错误块（图标 + 一句说明 + 可选重试） | 某个面板、卡片、列表加载或保存失败 | `role="alert"`；可重试的必须给重试按钮 |
| 操作 | toast | 用户主动发起、结果不在当前视野的操作失败 | 不抢焦点、不自动关闭前打断输入 |
| 阻断 | 对话框 | 必须用户决策才能继续 | 失败时停留在对话框内并显示错误 |

规则：

- 能放进字段的错误，不要升级成 toast。
- 同一个错误只呈现一次。不要 toast、行内、日志三连。
- 错误文案说清"发生了什么 + 下一步怎么办"，不甩堆栈和内部 ID；技术细节放进可展开区域或日志。
- 成功默认静默。只有结果离开当前视野（导出文件、复制、后台任务完成）才给 toast。
- 不许空 `catch`；异步失败必须落到上面某一层。
- 加载态按根 `AGENTS.md`：AI 在跑用点阵 `Spinner`，其它一律 `Loader`。

## 16. 确认对话

只有**同时满足**两条才弹确认框：

1. 操作不可撤销（删除、覆盖、清空、断开、退出登录）。
2. 且会造成数据或状态的破坏。

只是"重要"或"少见"的操作不弹确认，改成可撤销（提供撤销入口）。

规则：

- 顺序：取消在左 `neutral`，确认在右。
- 破坏性确认按钮用 `danger`；非破坏性的二次确认用 `contrast`。
- 取消按钮 `autofocus`；危险按钮不自动聚焦。
- 标题写成"动词 + 对象"，例如"删除 Provider？"，不写"确定吗？"。
- 正文列出具体后果；涉及数量用 `language.plural`。
- 确认按钮文字就是动词（"删除"），不写"确定"。
- 提交成功后才关闭；失败时留在对话框内、在 footer 显示错误并恢复按钮。
- 不使用输入框要求用户输入名称来确认（这是把确认成本转嫁给用户），除非平台有硬性要求。

## 17. CSS 落位规则

规范类的 CSS 只有一个家：`packages/ui/src/styles/patterns/`。它由 `styles/index.css` 在 `layer(components)` 末尾统一引入。

| 文件 | 管什么 |
| --- | --- |
| `patterns/semantic-tone.css` | `[data-tone]` 四组语义的 text/icon/surface/border 映射 |
| `patterns/feedback.css` | 字段错误、区域错误块、对话框内联错误 |
| `patterns/confirm-dialog.css` | 确认对话框 footer 的行结构与危险键约束 |
| `patterns/layers.css` | 九档 `--layer-*` 层叠 token |

### 组件放哪

通用组件只有一份，在 `packages/ui/src`。一个组件一个目录，目录名即组件名：

```
packages/ui/src/<group>/<name>/
  <name>.tsx
  <name>.css
  <name>.stories.tsx
  <name>.test.ts
```

`<group>` ∈ `actions` / `forms` / `navigation` / `overlays` / `feedback` / `data-display` / `typography` / `layout` / `components`。分组职责与完整清单写在 `packages/ui/AGENTS.md`，那是组件落位的唯一来源。

规则：

1. 引用只走包入口 `@vulkara/ui/<name>`，不写深路径，不跨包引源码。
2. 先找现有组件，再决定是否新建。同一种交互第二次出现时，它必须是共享组件，不能复制一份。
3. 组件需要新尺寸或新状态时，给它加属性（`size`、`data-tone`、`data-schema`），在组件内部映射到 CSS。
4. `app` 与 `gui-plugins` 只写页面布局与编排，不定义基础控件。
5. 组件 CSS 只写自己的布局、尺寸、间距。语义色、错误样式、确认框结构一律引用 patterns 里的规则，不在组件里重写。
6. `packages/app` 与 `packages/gui-plugins` 不允许为单个对话框再写一份 footer alert 或错误块样式。需要一个新变体时，先扩展 patterns，再在调用处加属性（如 `data-tone-surface`）。
7. 新组件用 `data-tone="critical|warning|success|info"` 标语义；`danger` 是 `critical` 的别名，留给历史调用。
8. 数值型 `data-tone`（`0..7` 分类色、`busy`/`flag` 状态点）不是语义 tone，patterns 的规则用 `:is()` 限定具名值，不会误伤它们。
9. 通用规则加了新选择器后，必须在 Electron 里确认没有选中无关元素。
10. 调用点需要不同的尺寸、间距或状态时，先给通用组件加属性，由组件内部映射到样式。**不许在调用点覆盖组件的圆角、高度、字号、指示器。**

**`--v2-state-*` 是遗留别名。** 它和 `--surface-*` / `--text-on-*` / `--border-*` / `--icon-*` 是两套并行 token，目前仍被 43 处引用。新代码只用后者；两者不要混用在同一个组件里。

## 18. 已知未完成

1. 组件内 165 处字面颜色（`replica.css` 51、`markdown.css` 22、`ssh.css` 12 为主）待逐处替换，需同时验证深色。
2. `--v2-text-text-*` 这类双前缀命名尚未重命名，属于历史遗留，不影响本规范执行。
3. 9 条组件内 `[data-tone="warning|danger"]` 规则仍各自定义语义色（`workspace.css` 2、`scheduled.css` 2、`settings.css` 1、`wsl/dialog.css` 1 等），待迁到 `patterns/semantic-tone.css` 并加 `data-tone-surface`。

已完成的收敛：全部 CSS 圆角与字号改为引用 token 或收敛到阶梯；浮层统一 `surface-strong` + `blur-thick` + `radius-popover`；`replica` / `settings` / `spotlight` / 命令面板 / 附件缩略图等私有圆角变量全部指向全局档位；动效时长收敛到 85/120/150/200/240/480ms；TSX 内的 `text-[…px]`、`leading-[…px]`、`rounded-full` 已按本规范校正；间距离群值（5/14/28px）已归并，padding/margin/gap 只剩阶梯内的值；z-index 跨组件层叠收进 `patterns/layers.css` 的九档 token，`outline: 3px` 已清零。

自写分类按钮已收编：定时任务频率、知识库任务与文件筛选、记忆作用域、探索分组全部改用 `SegmentedControl`；`kb-tabs` 死代码与 `session-review-diff-style` 的局部覆盖已删除。页面级分页签仍用 `Tabs`，不与分段控件混用。
