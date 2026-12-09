/**
 * 聊天主界面的样式。
 *
 * 与 `design/chat-demo.html` 逐条对应，只做三件事：
 * 1. 把 `:root` / `body` 收进 `.hytim-shell`，避免污染宿主应用；
 * 2. 去掉演示切换器的样式；
 * 3. 末尾补上设计稿里靠数据才能触发的几条（折叠、定位闪烁、@ 选人、图片）。
 *
 * 颜色一个都不写死在组件里：深色由 `.hytim-shell[data-theme="dark"]` 覆盖同一组变量。
 */
export const css = `
/* ============================================================================
   值班台账 · 虹云通
   纸白底，页眉一道封红，未读用荧光笔划过摘要。
   日期用仿宋（公文日期），其余系统黑体。全页只让红色出现三次：
   页眉那道线、@ 提醒、分界说明。
   ========================================================================= */
.hytim-shell {
  color-scheme: light;

  --paper: #ffffff;
  --chrome: #f3f5f7;
  --ink: #1b2430;
  --muted: #55636f;
  --line: #e4e8ec;
  --line-soft: #edf0f3;
  --seal: #c33a2e;
  --seal-ink: #b03227;
  --seal-bg: #fbe9e6;
  --mark: #ffe873;
  --bubble: #f2f4f6;
  --bubble-self: #dfeaf4;
  --link: #2e5f8a;

  --face-a-bg: #e6f2e8;
  --face-a-fg: #2f6b3f;
  --face-b-bg: #eceff2;
  --face-b-fg: #4d5a66;

  --hover: #ebeef1;
  --media: #e3e7ea;
  --media-a: #dde8e0;
  --tint: #fafbfc;
  --ink-hover: #2a3542;
  --disabled: #c8d0d7;
  --disabled-ink: #ffffff;
  --online: #3ba55d;
  --sk-1: #eef1f4;
  --sk-2: #f7f9fa;
  --shadow: rgba(27, 36, 48, 0.08);
  --shadow-lg: rgba(27, 36, 48, 0.1);
  /* 弹窗遮罩：浅色压暗、深色压得更狠；不能用 --ink，它在深色下是浅色文字。 */
  --veil: rgba(20, 27, 36, 0.2);
  --focus-ring: rgba(46, 95, 138, 0.16);
  --grip: #c9d1d8;

  --sans: "MiSans", "HarmonyOS Sans SC", "PingFang SC", system-ui, "Microsoft YaHei", sans-serif;
  --ledger: "FangSong", "STFangsong", "仿宋", "FangSong_GB2312", serif;

  --r-row: 8px;
  --r-face: 10px;
  --r-bubble: 12px;
  --r-tip: 4px;

  --rail: 296px;
  --panel: 320px;
  --chrome-h: 62px;

  display: grid;
  position: relative;
  grid-template-columns: var(--rail) minmax(0, 1fr);
  height: 100%;
  min-height: 0;
  /* 底色跟左栏一致：聊天区的圆角就是从这层底色里挖出来的。 */
  background: var(--chrome);
  color: var(--ink);
  font-family: var(--sans);
  font-size: 15px;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
}

.hytim-shell[data-panel="open"] {
  grid-template-columns: var(--rail) minmax(0, 1fr) var(--panel);
}

/* 两条栏都没有时整页只有一张纸，不需要再垫一层左栏底色。 */
.hytim-shell[data-blank="true"] { grid-template-columns: minmax(0, 1fr); background: var(--paper); }

.hytim-shell[data-blank="true"] > .rail,
.hytim-shell[data-blank="true"] > .desk,
.hytim-shell[data-blank="true"] > .panel { display: none; }

/* 窄版（右侧边栏）：只有对话一栏，左栏与资料栏都不在，纸的边缘也不需要再抬起来。 */
.hytim-shell[data-compact="true"] { grid-template-columns: minmax(0, 1fr); }
.hytim-shell[data-compact="true"] .desk { border-top-left-radius: 0; box-shadow: none; }
.hytim-shell[data-compact="true"] .head { padding: 0 12px; }
.hytim-shell[data-compact="true"] .stream { padding-inline: 14px; }
.hytim-shell[data-compact="true"] .composer { padding: 8px 14px 12px; }
/* 窄版标题行放不下分类标签：让名字自己截断，按钮一个不少。 */
.hytim-shell[data-compact="true"] .head .pill { display: none; }
.hytim-shell[data-compact="true"] .head-text { min-width: 0; }
.hytim-shell[data-compact="true"] .head-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hytim-shell[data-compact="true"] .head-meta { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* 窄版切换会话：标题旁的下拉按钮。 */
.hytim-shell .head-switch {
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: var(--r-row);
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

.hytim-shell .head-switch:hover { background: var(--hover); color: var(--ink); }
.hytim-shell .head-switch svg { width: 16px; height: 16px; }

/* 夜间值班室：不是纯黑，是低亮度的纸灰；红色提亮，荧光笔换成暗金笔迹 */
.hytim-shell[data-theme="dark"] {
  color-scheme: dark;

  --paper: #1a1e23;
  --chrome: #0d1013;
  --ink: #e3e8ed;
  --muted: #96a2ae;
  --line: #303740;
  --line-soft: #262c33;
  --seal: #d7564a;
  --seal-ink: #e88a80;
  --seal-bg: #39221f;
  --mark: #6b5616;
  --bubble: #2a3038;
  --bubble-self: #29384a;
  --link: #86b6da;

  --face-a-bg: #22342a;
  --face-a-fg: #93cfa4;
  --face-b-bg: #2b3138;
  --face-b-fg: #b6c0c9;

  --hover: #1f252b;
  --media: #2f363e;
  --media-a: #26332b;
  --tint: #1f252b;
  --ink-hover: #f0f3f6;
  --disabled: #343a41;
  --disabled-ink: #7c8792;
  --online: #4ecb71;
  --sk-1: #262c33;
  --sk-2: #303740;
  --shadow: rgba(0, 0, 0, 0.45);
  --shadow-lg: rgba(0, 0, 0, 0.5);
  --veil: rgba(4, 6, 8, 0.58);
  --focus-ring: rgba(134, 182, 218, 0.25);
  --grip: #49525c;
}

.hytim-shell,
.hytim-shell *,
.hytim-shell *::before,
.hytim-shell *::after { box-sizing: border-box; }

/* 宿主在插件页外层禁选了文字；聊天正文要能划词复制，控件再逐个关回去。 */
.hytim-shell { user-select: text; }

.hytim-shell button,
.hytim-shell .face,
.hytim-shell .msg-face-btn,
.hytim-shell .msg-meta,
.hytim-shell .stamp,
.hytim-shell .day,
.hytim-shell .badge,
.hytim-shell .menu,
.hytim-shell .profile { user-select: none; }

.hytim-shell ::selection { background: color-mix(in srgb, var(--link) 22%, transparent); }

.hytim-shell[data-theme="dark"] ::selection { background: color-mix(in srgb, var(--link) 32%, transparent); }

.hytim-shell button,
.hytim-shell textarea { font: inherit; color: inherit; }

.hytim-shell :focus-visible {
  outline: 2px solid var(--seal-ink);
  outline-offset: 2px;
}

.hytim-shell .sr-only {
  position: absolute;
  width: 1px; height: 1px;
  margin: -1px; padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

/* ── 左栏 ─────────────────────────────────────────────────────────────── */
.hytim-shell .rail {
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--chrome);
}

/* 左栏与聊天区之间的拖动手柄：不画线，只在两栏中间露出一枚胶囊。胶囊按整扇窗垂直居中，
   所以要减掉顶栏占的高度，而不是按页面本身居中。命中区 8px 比胶囊宽，方便抓住。
   胶囊三态：平时透明、悬浮或聚焦时变灰、按住拖动时变白并带阴影。 */
.hytim-shell .splitter {
  position: absolute;
  inset-block: 0;
  inset-inline-start: calc(var(--rail) - 4px);
  z-index: 9;
  width: 8px;
  cursor: col-resize;
  touch-action: none;
  outline: none;
  -webkit-app-region: no-drag;
}

.hytim-shell .splitter::after {
  content: "";
  position: absolute;
  inset-block-start: calc(50% - var(--titlebar-height, 48px) / 2);
  inset-inline-start: calc(50% - 1.5px);
  width: 3px;
  height: 40px;
  border-radius: 999px;
  background: var(--grip);
  opacity: 0;
  translate: 0 -50%;
  transition: opacity 120ms ease-out, background-color 120ms ease-out, box-shadow 120ms ease-out;
}

.hytim-shell .splitter:hover::after,
.hytim-shell .splitter:focus-visible::after { opacity: 1; }

.hytim-shell .splitter:focus-visible::after { box-shadow: 0 0 0 2px var(--focus-ring); }

.hytim-shell .splitter[data-dragging="true"]::after {
  background: #fff;
  box-shadow: 0 0 0 0.5px rgb(0 0 0 / 8%), 0 1px 4px rgb(0 0 0 / 14%);
  opacity: 1;
}

/* 拖动中整页不选中文字、光标保持双向箭头，鼠标移出分隔线也不丢拖拽。 */
.hytim-shell[data-resizing="true"] { user-select: none; cursor: col-resize; }

.hytim-shell .brand {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 0 0 auto;
  height: var(--chrome-h);
  padding: 0 16px 0 20px;
  border-bottom: 2px solid var(--seal);
  overflow: hidden;
}

.hytim-shell .brand-text { min-width: 0; }

.hytim-shell .brand-name {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  letter-spacing: 0.01em;
  white-space: nowrap;
}

.hytim-shell .brand-sub {
  overflow: hidden;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 顶栏右侧：未读总数与一键已读。窄栏时只让副标题让位，控件不换行。 */
.hytim-shell .brand-tools {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  white-space: nowrap;
}

.hytim-shell .brand-count {
  color: var(--seal-ink);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.hytim-shell .brand-readall {
  padding: 2px 6px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--paper);
  color: var(--muted);
  font-size: 12px;
  cursor: pointer;
}

.hytim-shell .brand-readall:hover { border-color: var(--muted); color: var(--ink); }

.hytim-shell .search {
  position: relative;
  flex: 0 0 auto;
  margin: 12px 16px 0;
}

.hytim-shell .search input {
  width: 100%;
  height: 38px;
  padding: 0 52px 0 12px;
  border: 1px solid transparent;
  border-radius: var(--r-row);
  background: var(--paper);
  color: var(--ink);
  font-size: 13px;
}

.hytim-shell .search input::placeholder { color: var(--muted); }

.hytim-shell .search input:focus {
  border-color: var(--muted);
  box-shadow: 0 0 0 2px var(--focus-ring);
  outline: none;
}

.hytim-shell .search kbd {
  position: absolute;
  top: 10px;
  right: 10px;
  padding: 1px 5px;
  border: 1px solid var(--line);
  border-radius: 4px;
  color: var(--muted);
  font-family: inherit;
  font-size: 12px;
  pointer-events: none;
}

.hytim-shell .ledger,
.hytim-shell .hits {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 4px 10px 16px;
  scrollbar-gutter: stable;
}

.hytim-shell .search-empty {
  padding: 28px 12px;
  color: var(--muted);
  font-size: 13px;
  text-align: center;
}

.hytim-shell .search-empty strong { display: block; margin-bottom: 4px; color: var(--ink); font-weight: 500; }

.hytim-shell .rail-foot {
  flex: 0 0 auto;
  padding: 10px 20px 14px;
  border-top: 1px solid var(--line);
  color: var(--muted);
  font-size: 12px;
  line-height: 1.5;
}

.hytim-shell .rail-foot strong { color: var(--ink); font-weight: 500; }

.hytim-shell .rail-foot button {
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 2px;
}

.hytim-shell .rail-foot button:hover { color: var(--ink); }
.hytim-shell .rail-foot button:disabled { opacity: 0.45; cursor: not-allowed; }

.hytim-shell .day {
  padding: 16px 8px 4px;
  color: var(--muted);
  font-family: var(--ledger);
  font-size: 13px;
  letter-spacing: 0.03em;
}

.hytim-shell .entry {
  display: grid;
  grid-template-columns: 36px minmax(0, 1fr);
  align-items: start;
  gap: 10px;
  width: 100%;
  padding: 8px;
  border: 0;
  border-radius: var(--r-row);
  background: transparent;
  text-align: start;
  cursor: pointer;
}

.hytim-shell .entry:not([aria-current="true"]):hover { background: var(--hover); }

/* 头像单独一层：点它看资料，点行里其他位置才是切会话。 */
.hytim-shell .entry-face {
  display: block;
  border-radius: var(--r-face);
  cursor: pointer;
}

.hytim-shell .entry[aria-current="true"] {
  background: var(--paper);
  box-shadow: inset 2px 0 0 var(--seal), inset 0 0 0 1px var(--line);
}

.hytim-shell .face {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: var(--r-face);
  background: var(--face-b-bg);
  color: var(--face-b-fg);
  font-size: 13px;
  font-weight: 600;
  letter-spacing: -0.02em;
  overflow: hidden;
}

.hytim-shell .face[data-hue="a"] { background: var(--face-a-bg); color: var(--face-a-fg); }

/* 群聊默认头像：24px 画布铺满头像框，不随成员变化。 */
.hytim-shell .face--group { background: transparent; }
.hytim-shell .face--group svg,
.hytim-shell .head-face svg { display: block; width: 100%; height: 100%; }

.hytim-shell .face--sm {
  width: 30px;
  height: 30px;
  border-radius: 9px;
  font-size: 12px;
}

.hytim-shell .entry-text { min-width: 0; }

.hytim-shell .entry-head {
  display: flex;
  align-items: baseline;
  gap: 6px;
}

.hytim-shell .entry-kind {
  flex: 0 0 auto;
  width: 12px;
  height: 12px;
  color: var(--muted);
}

/* 置顶 / 免打扰：只在会话头上放一个小标记，不占摘要行。 */
.hytim-shell .entry-mark {
  display: inline-grid;
  place-items: center;
  flex: 0 0 auto;
  width: 12px;
  height: 12px;
  color: var(--muted);
}

.hytim-shell .entry-mark svg { width: 12px; height: 12px; }

.hytim-shell .entry-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hytim-shell .entry[data-unread="true"] .entry-name { font-weight: 600; }

.hytim-shell .entry-time {
  flex: 0 0 auto;
  color: var(--muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.hytim-shell .entry-line {
  display: flex;
  align-items: center;
  min-width: 0;
  margin-top: 2px;
  min-height: 20px;
}

.hytim-shell .entry-preview {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  color: var(--muted);
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 荧光笔只涂文字本身，笔迹不满行盒，短句也不会拖一条到行尾 */
.hytim-shell .hl {
  padding: 0 1px;
  background-image: linear-gradient(
    180deg,
    transparent 10%,
    var(--mark) 10%,
    var(--mark) 90%,
    transparent 90%
  );
  box-decoration-break: clone;
  color: var(--ink);
}

.hytim-shell .entry[data-unread="true"] .entry-preview { color: var(--ink); }

.hytim-shell .draft-mark {
  margin-right: 5px;
  color: var(--seal-ink);
  font-size: 12px;
}

.hytim-shell .badge {
  flex: 0 0 auto;
  width: 18px;
  margin-left: 8px;
  color: var(--seal-ink);
  font-size: 12px;
  font-weight: 600;
  line-height: 18px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.hytim-shell .badge--count {
  border-radius: 9px;
  background: var(--ink);
  color: var(--paper);
  font-weight: 500;
  text-align: center;
}

/* 搜索结果 */
.hytim-shell .hit {
  display: block;
  width: 100%;
  padding: 9px 8px;
  border: 0;
  border-radius: var(--r-row);
  background: transparent;
  text-align: start;
  cursor: pointer;
}

.hytim-shell .hit:hover { background: var(--hover); }

.hytim-shell .hit-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.hytim-shell .hit-name { flex: 1 1 auto; font-size: 13px; font-weight: 500; }
.hytim-shell .hit-time { flex: 0 0 auto; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }

.hytim-shell .hit-text {
  display: block;
  margin-top: 2px;
  overflow: hidden;
  color: var(--muted);
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hytim-shell .hit mark { padding: 0 2px; background: var(--mark); color: var(--ink); }

/* 通讯录命中：头像 + 姓名 + 工号/部门，与消息命中同一种行。 */
.hytim-shell .hit--person {
  display: flex;
  align-items: center;
  gap: 9px;
}

.hytim-shell .hit-person {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.hytim-shell .hit-meta {
  overflow: hidden;
  color: var(--muted);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hytim-shell .hits-section {
  padding: 8px 8px 2px;
  color: var(--muted);
  font-size: 12px;
}

.hytim-shell .hits-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  padding: 14px 8px 6px;
  color: var(--muted);
  font-size: 12px;
}

.hytim-shell .hits-head b { color: var(--ink); font-weight: 500; }

/* ── 中栏 ─────────────────────────────────────────────────────────────── */
.hytim-shell .desk {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--paper);
  /* 聊天区是浮在左栏底色上的一张纸：抬起左上角、给一道很淡的边影，和目录分开。 */
  border-top-left-radius: 12px;
  box-shadow: -1px 0 0 var(--line-soft), -6px 0 14px -10px var(--shadow);
  overflow: hidden;
}

.hytim-shell .head {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 0 0 auto;
  height: var(--chrome-h);
  padding: 0 16px 0 20px;
  border-bottom: 1px solid var(--line);
}

.hytim-shell .head-face {
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  width: 34px;
  height: 34px;
  border-radius: var(--r-face);
  background: var(--face-a-bg);
  color: var(--face-a-fg);
  font-size: 12px;
  font-weight: 600;
  overflow: hidden;
}

.hytim-shell .head-text { min-width: 0; }

.hytim-shell .head-name {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  line-height: 1.3;
}

.hytim-shell .head-name span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hytim-shell .head-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.4;
}

.hytim-shell .pill {
  padding: 0 6px;
  border: 1px solid var(--line);
  border-radius: 9px;
  font-size: 12px;
  line-height: 16px;
}

.hytim-shell .head-actions {
  display: flex;
  gap: 2px;
  margin-left: auto;
}

.hytim-shell .icon-btn {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border: 0;
  border-radius: var(--r-row);
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

.hytim-shell .icon-btn:hover { background: var(--chrome); color: var(--ink); }
.hytim-shell .icon-btn svg { width: 17px; height: 17px; }

.hytim-shell .stream-wrap {
  position: relative;
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
}

.hytim-shell .stream {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 0 28px;
  scrollbar-gutter: stable;
}

.hytim-shell .flow {
  display: flex;
  flex-direction: column;
  min-height: 100%;
  justify-content: flex-end;
  padding-bottom: 46px;
}

.hytim-shell .more {
  align-self: center;
  margin: 14px 0 4px;
  padding: 2px 10px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--muted);
  font-size: 13px;
  cursor: pointer;
}

.hytim-shell .more:hover { background: var(--chrome); color: var(--ink); }
.hytim-shell .more:disabled { cursor: default; opacity: 0.7; }

.hytim-shell .stamp {
  margin: 10px 0 18px;
  color: var(--muted);
  font-family: var(--ledger);
  font-size: 13px;
  letter-spacing: 0.04em;
  text-align: center;
}

.hytim-shell .system {
  margin: 0 0 16px;
  color: var(--muted);
  font-size: 13px;
  text-align: center;
}

/* 「对方正在输入中」：挂在消息流末尾，与对方气泡左缘对齐（32px 头像 + 10px 间距）。
   它不是一条消息，所以不占气泡位、不画底色，只有小字和三个呼吸点。 */
.hytim-shell .typing {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 6px 0 0 42px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.4;
}

.hytim-shell .typing-dots {
  display: inline-flex;
  gap: 3px;
}

.hytim-shell .typing-dots i {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: currentColor;
  animation: hytim-typing 1.2s ease-in-out infinite;
}

.hytim-shell .typing-dots i:nth-child(2) { animation-delay: 0.16s; }
.hytim-shell .typing-dots i:nth-child(3) { animation-delay: 0.32s; }

@keyframes hytim-typing {
  0%, 60%, 100% { opacity: 0.25; transform: translateY(0); }
  30% { opacity: 1; transform: translateY(-2px); }
}

.hytim-shell .system b { color: var(--ink); font-weight: 500; }

.hytim-shell .divider {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  margin: 20px 0 16px;
  color: var(--seal-ink);
  font-size: 12px;
}

.hytim-shell .divider::before,
.hytim-shell .divider::after {
  content: "";
  flex: 0 0 28px;
  height: 1px;
  background: var(--seal-bg);
}

.hytim-shell .msg {
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr);
  gap: 10px;
  /* 行距只有两档：同一个人连续发言留一道窄缝，换人或隔了 5 分钟以上空出一段。
     不用隐藏的 meta 撑间距——grouped 消息根本不渲染 meta，否则气泡会贴死。 */
  margin: 0;
  border-radius: 10px;
  outline: none;
}

/* 新的一组：换人，或者距上一条超过 5 分钟。 */
.hytim-shell .msg:not([data-grouped="true"]) { margin-top: 8px; }

/* 多选：行首插一列复选框，不盖住头像与正文。 */
.hytim-shell .msg[data-picking="true"] { grid-template-columns: 16px 32px minmax(0, 1fr); }
.hytim-shell .msg[data-picking="true"][data-self="true"] { grid-template-columns: 16px minmax(0, 1fr); }
.hytim-shell .msg .pick {
  align-self: start;
  margin-top: 8px;
  accent-color: var(--accent);
  cursor: pointer;
}
.hytim-shell .msg[data-picked="true"] { background: color-mix(in srgb, var(--accent) 6%, transparent); }

/* 组内：同人连续的文字、文件、图片之间留一道缝，不能贴成一块。
   组头自带 24px 的 meta，所以组间看起来约 32px，这里 12px 仍紧于换人。 */
.hytim-shell .msg[data-grouped="true"] { margin-top: 12px; }

/* 消息行本身可以被键盘聚焦（Shift+F10 开菜单），聚焦只给一圈浅环，不抢气泡的颜色。 */
.hytim-shell .msg:focus-visible { box-shadow: 0 0 0 2px var(--focus-ring); }

.hytim-shell .msg-face-btn {
  display: block;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: var(--r-face);
  background: none;
  cursor: pointer;
}

.hytim-shell .msg-face {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: var(--r-face);
  background: var(--face-b-bg);
  color: var(--face-b-fg);
  font-size: 12px;
  font-weight: 600;
  overflow: hidden;
}

.hytim-shell .msg-face[data-hue="a"] { background: var(--face-a-bg); color: var(--face-a-fg); }

.hytim-shell .msg-body { min-width: 0; }

.hytim-shell .msg-meta {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 3px;
}

.hytim-shell .msg-name { font-size: 13px; font-weight: 500; }

.hytim-shell .msg-time {
  color: var(--muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

/* 连续同人：头像位保留，隐去重复的头像与名字，整块收紧 */
.hytim-shell .msg[data-grouped="true"] .msg-face,
.hytim-shell .msg[data-grouped="true"] .msg-face-btn,
.hytim-shell .msg[data-grouped="true"] .msg-meta { visibility: hidden; }

.hytim-shell .bubble {
  display: inline-block;
  max-width: min(780px, 86%);
  padding: 8px 13px;
  border-radius: var(--r-bubble);
  border-top-left-radius: var(--r-tip);
  background: var(--bubble);
  font-size: 15px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.hytim-shell .bubble--block { display: block; }
.hytim-shell .bubble--w { width: min(420px, 100%); }
.hytim-shell .bubble--prose { width: min(560px, 100%); }

.hytim-shell .bubble a { color: var(--link); text-underline-offset: 2px; }

.hytim-shell .at {
  padding: 0;
  border-radius: 0;
  background: none;
  color: var(--accent);
  font-weight: 500;
}

.hytim-shell .at[data-me="true"] {
  padding: 0 4px;
  border-radius: var(--r-tip);
  background: var(--seal-bg);
  color: var(--seal-ink);
}

.hytim-shell .msg[data-self="true"] {
  grid-template-columns: minmax(0, 1fr);
}

.hytim-shell .msg[data-self="true"] .msg-body {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
}

.hytim-shell .msg[data-self="true"] .bubble {
  border-top-left-radius: var(--r-bubble);
  border-top-right-radius: var(--r-tip);
  background: var(--bubble-self);
}

.hytim-shell .msg[data-self="true"] .msg-meta { align-self: flex-end; }

/* 回执入口：气泡右下一行小字，只有自己发出的消息才有。它是常驻说明，不是悬浮工具，
   所以不占额外高度，也不随悬浮显示/隐藏。 */
.hytim-shell .receipt-line {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-top: 3px;
  padding: 2px 0;
  border: 0;
  background: none;
  color: var(--muted);
  font-family: inherit;
  font-size: 11px;
  line-height: 16px;
  cursor: pointer;
}

.hytim-shell .receipt-line:hover { color: var(--link); }
.hytim-shell .receipt-line b { color: var(--link); font-weight: 500; }
/* 补不回来的回执仍然可以点开看说明与重试，只是不抢注意力。 */
.hytim-shell .receipt-line[data-kind="unavailable"] { color: var(--muted); }
.hytim-shell .receipt-line[data-kind="unavailable"]:hover { color: var(--ink); }

/* 回执弹窗：遮罩只压暗一点，弹窗与整页同一张纸，靠边框和阴影分层。 */
.hytim-shell .receipt-veil {
  position: fixed;
  inset: 0;
  z-index: 40;
  display: grid;
  place-items: center;
  padding: 24px;
  background: var(--veil);
}

.hytim-shell .receipt {
  display: flex;
  flex-direction: column;
  width: min(380px, 100%);
  max-height: min(560px, 100%);
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--r-bubble);
  background: var(--paper);
  box-shadow: 0 18px 48px -24px var(--shadow-lg);
  outline: none;
}

.hytim-shell .receipt-head {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 12px 14px 9px;
}

.hytim-shell .receipt-head strong { font-size: 14px; font-weight: 600; }

.hytim-shell .receipt-head .sum {
  color: var(--muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.hytim-shell .receipt-head .x {
  margin-left: auto;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--muted);
  font-family: inherit;
  font-size: 14px;
  line-height: 18px;
  cursor: pointer;
}

.hytim-shell .receipt-head .x:hover { background: var(--hover); color: var(--ink); }

.hytim-shell .receipt-search {
  margin: 0 14px 8px;
  padding: 5px 9px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--tint);
  color: var(--ink);
  font-family: inherit;
  font-size: 12px;
}

.hytim-shell .receipt-search::placeholder { color: var(--muted); }

.hytim-shell .receipt-body { overflow-y: auto; padding: 0 6px 8px; }

.hytim-shell .pgroup {
  margin: 6px 8px 2px;
  color: var(--muted);
  font-size: 11px;
  letter-spacing: 0.04em;
}

.hytim-shell .people { margin: 0; padding: 0; list-style: none; }

.hytim-shell .people li {
  display: grid;
  grid-template-columns: 26px minmax(0, 1fr) auto;
  align-items: center;
  gap: 9px;
  padding: 5px 8px;
  border-radius: 6px;
}

.hytim-shell .people li:hover { background: var(--hover); }

.hytim-shell .pface {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: var(--r-row);
  background: var(--face-b-bg);
  color: var(--face-b-fg);
  font-size: 10px;
  font-weight: 600;
  overflow: hidden;
}

.hytim-shell .pface[data-hue="a"] { background: var(--face-a-bg); color: var(--face-a-fg); }
.hytim-shell .people li[data-unread="true"] .pface { background: var(--hover); color: var(--muted); }

.hytim-shell .pname {
  overflow: hidden;
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hytim-shell .pside { color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; }

.hytim-shell .receipt-state {
  margin: 0;
  padding: 16px 14px 18px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
  text-align: center;
}

.hytim-shell .receipt-state p { margin: 0 0 10px; }

.hytim-shell .receipt-retry {
  padding: 4px 12px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--paper);
  color: var(--ink);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.hytim-shell .receipt-retry:hover { background: var(--hover); }

.hytim-shell .receipt-foot {
  padding: 8px 14px 11px;
  border-top: 1px solid var(--line-soft);
  color: var(--muted);
  font-size: 11px;
  line-height: 1.5;
}

.hytim-shell .expand {
  display: block;
  margin-top: 6px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--link);
  font-size: 13px;
  cursor: pointer;
}

/* 文件卡：气泡里的子块，用一条淡线分隔，不套第二层卡片 */
.hytim-shell .file {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  margin-top: 9px;
  padding-top: 9px;
  border: 0;
  border-top: 1px solid color-mix(in srgb, var(--ink) 9%, transparent);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.hytim-shell .file:hover .file-name { color: var(--accent); }
.hytim-shell .file:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: 6px;
}

.hytim-shell .file-mark {
  display: grid;
  place-items: center;
  flex: 0 0 30px;
  width: 30px;
  height: 30px;
  border-radius: 7px;
  background: var(--paper);
  border: 1px solid var(--line);
  color: var(--muted);
  font-size: 12px;
}

.hytim-shell .file-text { min-width: 0; overflow: hidden; }

.hytim-shell .file-name {
  display: block;
  overflow: hidden;
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hytim-shell .file-size {
  display: block;
  color: var(--muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

/* 内置看图：一层压暗的浮层，图按屏幕铺满，点击任意处关闭。 */
.hytim-shell .viewer {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: grid;
  place-items: center;
  padding: 40px;
  background: color-mix(in srgb, var(--ink) 78%, transparent);
  backdrop-filter: blur(6px);
  cursor: zoom-out;
}
.hytim-shell .viewer img {
  max-width: 100%;
  max-height: 100%;
  border-radius: 10px;
  box-shadow: 0 24px 80px #00000055;
  object-fit: contain;
}
.hytim-shell .viewer-close {
  position: absolute;
  top: 16px;
  right: 16px;
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border: 1px solid color-mix(in srgb, var(--paper) 32%, transparent);
  border-radius: 50%;
  background: color-mix(in srgb, var(--ink) 40%, transparent);
  color: var(--paper);
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}
.hytim-shell .viewer-close:hover { background: color-mix(in srgb, var(--ink) 60%, transparent); }

/* 图片 */
.hytim-shell .shots {
  display: grid;
  gap: 3px;
  width: 100%;
  margin-top: 9px;
  overflow: hidden;
  border-radius: var(--r-row);
}

.hytim-shell .shot {
  display: grid;
  place-items: center;
  aspect-ratio: 4 / 3;
  background: var(--media);
  color: var(--muted);
  font-size: 12px;
}

.hytim-shell .shot[data-hue="a"] { background: var(--media-a); }

/* 语音 / 通话 / 合并转发 */
.hytim-shell .capsule {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 132px;
  padding: 7px 12px;
  border-radius: var(--r-bubble);
  border-top-left-radius: var(--r-tip);
  background: var(--bubble);
  font-size: 14px;
}

.hytim-shell .capsule button {
  padding: 0;
  border: 0;
  background: none;
  color: var(--link);
  font-size: 13px;
  cursor: pointer;
}

.hytim-shell .capsule .hint { color: var(--muted); font-size: 12px; }

.hytim-shell .capsule .wave { display: flex; align-items: center; gap: 2px; }

.hytim-shell .capsule .wave i {
  width: 2px;
  height: 10px;
  background: var(--muted);
  border-radius: 1px;
}

.hytim-shell .capsule .wave i:nth-child(2) { height: 15px; }
.hytim-shell .capsule .wave i:nth-child(3) { height: 7px; }
.hytim-shell .capsule .wave i:nth-child(4) { height: 12px; }

.hytim-shell .merge-card {
  display: block;
  width: min(320px, 100%);
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--r-row);
  background: var(--paper);
  text-align: start;
  cursor: pointer;
}

.hytim-shell .merge-card:hover { background: var(--chrome); }

/* ── 应用消息卡片 
   外部系统（观测服务等）推送的告警/通知：纸色留白 + 细边框，
   字段按登记单排成「标签 | 值」两列，长文本自然换行，不用气泡形状。 */
.hytim-shell .app-card {
  width: min(520px, 100%);
  padding: 14px 16px 12px;
  border: 1px solid var(--line);
  border-radius: var(--r-row);
  background: var(--tint);
}

.hytim-shell .app-card-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.hytim-shell .app-card-name { color: var(--muted); font-size: 12px; }

.hytim-shell .app-card-icon {
  width: 18px;
  height: 18px;
  border-radius: 4px;
  object-fit: cover;
}

.hytim-shell .app-card-tag {
  padding: 0 6px;
  border: 1px solid var(--line);
  border-radius: 3px;
  color: var(--muted);
  font-size: 11px;
  line-height: 1.7;
}

.hytim-shell .app-card-title {
  margin: 0 0 10px;
  color: var(--ink);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.6;
}

.hytim-shell .app-card-fields {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
}

.hytim-shell .app-card-headline {
  margin: 0 0 4px;
  color: var(--ink);
  font-size: 14px;
  font-weight: 500;
  line-height: 1.6;
  word-break: break-word;
}

.hytim-shell .app-card-summary {
  margin: 0 0 10px;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.7;
  word-break: break-word;
}

.hytim-shell .app-card-group {
  margin-top: 4px;
  color: var(--muted);
  font-size: 12px;
  font-weight: 500;
}

.hytim-shell .app-card-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}

.hytim-shell .app-card-action {
  padding: 5px 14px;
  border: 1px solid var(--line);
  border-radius: var(--r-tip);
  background: var(--paper);
  color: var(--link);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.hytim-shell .app-card-action:hover:not(:disabled) {
  border-color: var(--link);
  background: color-mix(in srgb, var(--link) 8%, var(--paper));
}

.hytim-shell .app-card-action:disabled { color: var(--muted); cursor: default; }

.hytim-shell .app-card-field {
  display: grid;
  grid-template-columns: 84px minmax(0, 1fr);
  gap: 10px;
  align-items: baseline;
}

.hytim-shell .app-card-field dt { color: var(--muted); font-size: 12px; }

.hytim-shell .app-card-field dd {
  margin: 0;
  color: var(--ink);
  font-size: 13px;
  line-height: 1.7;
  word-break: break-word;
}

.hytim-shell .app-card-more {
  margin-top: 10px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--link);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.hytim-shell .app-card-more:hover { text-decoration: underline; }

.hytim-shell .merge-title { font-size: 13px; font-weight: 500; }
.hytim-shell .merge-text {
  margin-top: 3px;
  overflow: hidden;
  color: var(--muted);
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hytim-shell .unknown {
  display: inline-block;
  padding: 8px 13px;
  border: 1px dashed var(--line);
  border-radius: var(--r-bubble);
  color: var(--muted);
  font-size: 13px;
}

.hytim-shell .unknown b { color: var(--ink); font-weight: 500; }

/* 回到底部 */
.hytim-shell .jump {
  position: absolute;
  right: 22px;
  bottom: 16px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--line);
  border-radius: 16px;
  background: var(--paper);
  box-shadow: 0 2px 10px var(--shadow);
  color: var(--ink);
  font-size: 13px;
  cursor: pointer;
}

/* ── 输入区 ───────────────────────────────────────────────────────────── */
.hytim-shell .composer {
  flex: 0 0 auto;
  padding: 10px 20px 14px;
  border-top: 1px solid var(--line);
  background: var(--paper);
}

/* 多选条：贴在输入区上方，与输入区同底色。 */
.hytim-shell .pickbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 0 0 auto;
  padding: 8px 20px;
  border-top: 1px solid var(--line);
  background: var(--tint);
}

.hytim-shell .pickbar-count { flex: 1 1 auto; color: var(--muted); font-size: 13px; }

.hytim-shell .pickbar-go,
.hytim-shell .pickbar-cancel {
  padding: 4px 12px;
  border: 1px solid var(--line);
  border-radius: var(--r-tip);
  background: var(--paper);
  color: var(--ink);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.hytim-shell .pickbar-go {
  border-color: var(--accent);
  background: var(--accent);
  color: #fff;
}

.hytim-shell .pickbar-go:disabled { opacity: .5; cursor: default; }

/* 合并转发：选目标会话。 */
.hytim-shell .forward-dialog { max-height: min(70vh, 560px); }

.hytim-shell .forward-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  overflow: auto;
  padding: 4px 6px 10px;
}

.hytim-shell .forward-target {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px;
  border: 0;
  border-radius: var(--r-row);
  background: transparent;
  color: var(--ink);
  font-family: inherit;
  text-align: start;
  cursor: pointer;
}

.hytim-shell .forward-target:hover { background: var(--hover); }
.hytim-shell .forward-name { flex: 1 1 auto; font-size: 13px; }
.hytim-shell .forward-meta { color: var(--muted); font-size: 12px; }

.hytim-shell .ai-draft {
  margin-bottom: 8px;
  padding: 10px 12px;
  border-left: 2px solid var(--seal);
  background: var(--tint);
}

.hytim-shell .ai-draft-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: 13px;
  font-weight: 500;
}

.hytim-shell .ai-draft-head span { color: var(--muted); font-size: 12px; font-weight: 400; }

.hytim-shell .ai-draft-text {
  margin: 4px 0 8px;
  max-width: 62ch;
  font-size: 14px;
  line-height: 1.6;
}

.hytim-shell .ai-draft-actions { display: flex; gap: 6px; }

.hytim-shell .draft-btn {
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--paper);
  color: var(--ink);
  font-size: 12px;
  cursor: pointer;
}

.hytim-shell .draft-btn:hover { border-color: var(--muted); }

.hytim-shell .draft-btn[data-primary="true"] {
  border-color: var(--ink);
  background: var(--ink);
  color: var(--paper);
}

.hytim-shell .draft-btn[data-primary="true"]:hover { background: var(--ink-hover); }

.hytim-shell .send-note {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 6px;
  color: var(--muted);
  font-size: 12px;
}

.hytim-shell .send-note b { color: var(--ink); font-weight: 500; }
.hytim-shell .send-note button {
  padding: 0;
  border: 0;
  background: none;
  color: var(--link);
  font-size: 12px;
  cursor: pointer;
}

.hytim-shell .send-note-extra { margin-left: auto; opacity: 0.85; }

/* 待发送的附件：粘贴进来先挂在这，按发送才随文字一起出去。 */
.hytim-shell .attachments {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 8px;
}

.hytim-shell .attachment {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr) auto;
  grid-template-rows: auto auto;
  align-items: center;
  column-gap: 8px;
  max-width: 260px;
  padding: 6px 8px;
  border: 1px solid var(--line);
  border-radius: var(--r-row);
  background: var(--chrome);
}

.hytim-shell .attachment-thumb,
.hytim-shell .attachment-file {
  grid-column: 1;
  grid-row: 1 / span 2;
  width: 40px;
  height: 40px;
  border-radius: 4px;
  object-fit: cover;
  background: var(--paper);
}

.hytim-shell .attachment-file {
  display: grid;
  place-items: center;
  color: var(--muted);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.hytim-shell .attachment-name {
  grid-column: 2;
  grid-row: 1;
  overflow: hidden;
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hytim-shell .attachment-size {
  grid-column: 2;
  grid-row: 2;
  color: var(--muted);
  font-size: 11px;
}

.hytim-shell .attachment-remove {
  grid-column: 3;
  grid-row: 1 / span 2;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}

.hytim-shell .attachment-remove:hover { color: var(--ink); }

.hytim-shell .box {
  position: relative;
  border: 1px solid var(--line);
  border-radius: var(--r-row);
  background: var(--chrome);
}

.hytim-shell .box:focus-within { border-color: var(--muted); background: var(--paper); }

.hytim-shell .box textarea {
  display: block;
  width: 100%;
  min-height: 62px;
  max-height: 148px;
  padding: 10px 12px 0;
  border: 0;
  background: transparent;
  font-size: 15px;
  line-height: 1.6;
  resize: none;
  outline: none;
}

.hytim-shell .box textarea::placeholder { color: var(--muted); }

.hytim-shell .box[data-locked="true"] textarea { cursor: not-allowed; }

.hytim-shell .tools {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 4px 8px 8px;
}

.hytim-shell .tool {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--muted);
  cursor: pointer;
}

.hytim-shell .tool:hover:not(:disabled) { background: var(--paper); color: var(--ink); }
.hytim-shell .tool:disabled { opacity: 0.45; cursor: not-allowed; }
.hytim-shell .tool svg { width: 16px; height: 16px; }

.hytim-shell .tools-hint {
  margin-left: 8px;
  color: var(--muted);
  font-size: 12px;
}

.hytim-shell .send {
  height: 28px;
  margin-left: auto;
  padding: 0 14px;
  border: 0;
  border-radius: 6px;
  background: var(--ink);
  color: var(--paper);
  font-size: 13px;
  cursor: pointer;
}

.hytim-shell .send:disabled { background: var(--disabled); color: var(--disabled-ink); cursor: not-allowed; }

/* ── 右侧资料 ─────────────────────────────────────────────────────────── */
.hytim-shell .panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--paper);
  border-left: 1px solid var(--line);
}

.hytim-shell .panel[hidden] { display: none; }

.hytim-shell .panel-head {
  display: flex;
  align-items: center;
  flex: 0 0 auto;
  height: var(--chrome-h);
  padding: 0 10px 0 20px;
  border-bottom: 1px solid var(--line);
  font-size: 14px;
  font-weight: 600;
}

.hytim-shell .panel-head .icon-btn { margin-left: auto; }

.hytim-shell .panel-body { flex: 1 1 auto; overflow: auto; padding: 18px 20px 24px; }

.hytim-shell .subject {
  display: flex;
  align-items: center;
  gap: 12px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--line);
}

.hytim-shell .subject-name { margin: 0; font-size: 15px; font-weight: 600; }
.hytim-shell .subject-meta { color: var(--muted); font-size: 12px; }

.hytim-shell .section {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin: 20px 0 6px;
  font-size: 13px;
  font-weight: 600;
}

.hytim-shell .section span { color: var(--muted); font-size: 12px; font-weight: 400; }

.hytim-shell .person {
  display: grid;
  grid-template-columns: 30px minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  padding: 6px 0;
}

.hytim-shell .person-name { display: flex; align-items: center; gap: 6px; font-size: 13px; }
.hytim-shell .person-role { color: var(--muted); font-size: 12px; }

.hytim-shell .dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--online);
}

.hytim-shell .panel-note {
  margin: 22px 0 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.7;
}

/* ── 独立视图：空态 / 加载 / 错误 ─────────────────────────────────────── */
.hytim-shell .blank {
  position: relative;
  display: grid;
  place-items: center;
  padding: 40px 32px;
  background: var(--paper);
}

.hytim-shell .blank[hidden] { display: none; }

.hytim-shell .blank-brand {
  position: absolute;
  top: 22px;
  left: 32px;
  color: var(--muted);
  font-size: 13px;
}

/* 加载态画成外壳骨架，而不是整页一个转圈 */
.hytim-shell .blank--frame {
  grid-template-columns: var(--rail) minmax(0, 1fr);
  place-items: stretch;
  padding: 0;
}

.hytim-shell .sk-rail {
  padding: 22px 20px;
  border-right: 1px solid var(--line);
  background: var(--chrome);
}

.hytim-shell .sk-desk { display: flex; flex-direction: column; padding: 22px 28px 40px; }

.hytim-shell .sk-desk .inner {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 720px;
  margin-top: auto;
}

.hytim-shell .sk-hint {
  margin: auto;
  color: var(--muted);
  font-size: 13px;
}

.hytim-shell .blank-inner {
  width: min(520px, 100%);
  padding-left: 20px;
  border-left: 2px solid var(--seal);
}

.hytim-shell .blank-title { margin: 0 0 8px; font-size: 20px; font-weight: 600; }
.hytim-shell .blank-body { margin: 0 0 18px; color: var(--muted); font-size: 14px; line-height: 1.75; }
.hytim-shell .blank-body code { font-family: inherit; color: var(--ink); }

.hytim-shell .blank-actions { display: flex; align-items: center; gap: 10px; }

/* 登录页：一张值班登记单。整页纸色，内容靠左，装订线是一道封红。 */
.hytim-shell .blank--auth {
  place-items: center start;
  padding: 0 clamp(32px, 11vw, 148px);
}

.hytim-shell .blank--auth .blank-inner { width: min(440px, 100%); }

.hytim-shell .blank--auth .blank-title {
  margin-bottom: 10px;
  font-size: 24px;
  line-height: 1.35;
  letter-spacing: -0.01em;
}

.hytim-shell .blank--auth .blank-body {
  max-width: 46ch;
  margin-bottom: 28px;
  font-size: 14px;
  line-height: 1.8;
}

/* 表单按纸质登记单排：字段之间用留白分开，输入区只有一条下划线，聚焦时下划线变封红。 */
.hytim-shell .login-form {
  display: flex;
  flex-direction: column;
  gap: 20px;
  margin-bottom: 18px;
}

.hytim-shell .login-field { display: flex; flex-direction: column; gap: 8px; }

.hytim-shell .login-label { color: var(--muted); font-size: 12px; letter-spacing: 0.02em; }

.hytim-shell .login-input {
  width: 100%;
  height: 40px;
  padding: 0;
  border: 0;
  border-bottom: 1px solid var(--line);
  border-radius: 0;
  background: transparent;
  color: var(--ink);
  font-family: inherit;
  font-size: 15px;
}

.hytim-shell .login-input::placeholder { color: var(--muted); opacity: 0.7; }

.hytim-shell .login-input:focus {
  border-bottom-color: var(--seal);
  outline: none;
}

.hytim-shell .login-input:disabled { color: var(--muted); cursor: not-allowed; }

.hytim-shell .button:disabled { opacity: 0.45; cursor: not-allowed; }

/* 失败原因按批注排：左侧一道封红，底色是淡淡的一层，不抢标题的位置。 */
.hytim-shell .login-error {
  margin: 0;
  padding: 10px 12px;
  border-left: 2px solid var(--seal);
  border-radius: 0 var(--r-tip) var(--r-tip) 0;
  background: var(--seal-bg);
  color: var(--seal-ink);
  font-size: 13px;
  line-height: 1.7;
}

/* 排查信息默认收起，登录页只留账号、密码与登录。 */
.hytim-shell .login-meta {
  margin-top: 26px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.8;
}

.hytim-shell .login-meta summary { cursor: pointer; }

.hytim-shell .login-meta p { margin: 8px 0 0; }

.hytim-shell .login-meta code {
  color: var(--ink);
  font-family: inherit;
  word-break: break-all;
}

/* 主界面顶部的「通道未登录」提示：不挡内容，只把失败原因和登录入口摆在眼前。 */
.hytim-shell .auth-banner {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 0 0 auto;
  padding: 8px 20px;
  border-bottom: 1px solid var(--line);
  background: var(--chrome);
  color: var(--seal-ink);
  font-size: 13px;
  line-height: 1.6;
}

.hytim-shell .auth-banner span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hytim-shell .auth-banner button { flex: 0 0 auto; }

.hytim-shell .button {
  height: 34px;
  padding: 0 16px;
  border: 0;
  border-radius: 6px;
  background: var(--ink);
  color: var(--paper);
  font-size: 13px;
  cursor: pointer;
}

.hytim-shell .button:hover { background: var(--ink-hover); }

.hytim-shell .ghost {
  height: 34px;
  padding: 0 12px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--paper);
  color: var(--muted);
  font-size: 13px;
  cursor: pointer;
}

.hytim-shell .ghost:hover { border-color: var(--muted); color: var(--ink); }

.hytim-shell details.tech { margin-top: 16px; color: var(--muted); font-size: 12px; }
.hytim-shell details.tech summary { cursor: pointer; }
.hytim-shell details.tech pre {
  margin: 8px 0 0;
  padding: 10px 12px;
  overflow: auto;
  border-radius: 6px;
  background: var(--chrome);
  color: var(--ink);
  font-size: 12px;
  line-height: 1.6;
}

/* 骨架 */
.hytim-shell .sk {
  height: 12px;
  margin-bottom: 10px;
  border-radius: 6px;
  background: linear-gradient(90deg, var(--sk-1), var(--sk-2), var(--sk-1));
  background-size: 200% 100%;
  animation: hytim-sk 1.4s linear infinite;
}
.hytim-shell .sk.w60 { width: 60%; }
.hytim-shell .sk.w40 { width: 40%; }
.hytim-shell .sk.w80 { width: 80%; }
.hytim-shell .sk.tall { height: 56px; border-radius: var(--r-bubble); }

@keyframes hytim-sk { from { background-position: 0 0; } to { background-position: -200% 0; } }

.hytim-shell [hidden] { display: none !important; }

/* ── 产品补充：设计稿里靠交互才出现的东西 ─────────────────────────────── */

/* 长文先折六行，展开按钮接管剩余内容。按钮不能一起被裁掉，所以裁的是里面的文字块。 */
.hytim-shell .bubble-text {
  display: inline;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.hytim-shell .bubble-text[data-clamped="true"] {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 6;
  overflow: hidden;
}

/* 从搜索结果或「定位」跳过来时，目标消息闪一下，眼睛能接住 */
.hytim-shell .msg[data-flash="true"] .bubble,
.hytim-shell .msg[data-flash="true"] .merge-card,
.hytim-shell .msg[data-flash="true"] .capsule,
.hytim-shell .msg[data-flash="true"] .unknown {
  animation: hytim-flash 1.6s ease-out;
}

@keyframes hytim-flash {
  0%, 40% { box-shadow: 0 0 0 2px var(--seal); }
  100% { box-shadow: 0 0 0 2px transparent; }
}

/* 图片真的读出来以后铺满格子 */
.hytim-shell .shot {
  padding: 0;
  border: 0;
  cursor: pointer;
}

.hytim-shell .shot:disabled { cursor: default; }

.hytim-shell .shot img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.hytim-shell .face img,
.hytim-shell .msg-face img,
.hytim-shell .head-face img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

/* ── 合并消息弹窗：宽卡列出解开的条目，图片取回后内联 
   （veil 与回执弹窗共用 .receipt-veil / .receipt，这里只放宽面板尺寸）。 */
.hytim-shell .merge-dialog { width: min(460px, 100%); max-height: min(620px, 100%); }

.hytim-shell .merge-body { flex: 1; overflow-y: auto; padding: 4px 14px 14px; }

.hytim-shell .md-item { padding: 8px 0; }
.hytim-shell .md-item + .md-item { border-top: 1px solid var(--line-soft); }
.hytim-shell .md-who { display: flex; align-items: baseline; gap: 8px; font-size: 12px; font-weight: 500; }
.hytim-shell .md-time { color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; }
.hytim-shell .md-text { margin-top: 3px; color: var(--muted); font-size: 13px; overflow-wrap: anywhere; }
.hytim-shell .md-shot { display: block; margin-top: 6px; max-width: 280px; border-radius: var(--r-row); }

.hytim-shell .merge-error { margin-top: 6px; color: var(--seal-ink); font-size: 12px; }

/* @ 选人：挂在输入框上方，键盘也能选 */
.hytim-shell .mention-pop {
  position: absolute;
  bottom: calc(100% + 6px);
  left: 0;
  z-index: 5;
  width: min(260px, 100%);
  max-height: 220px;
  overflow: auto;
  padding: 4px;
  border: 1px solid var(--line);
  border-radius: var(--r-row);
  background: var(--paper);
  box-shadow: 0 8px 24px var(--shadow-lg);
}

.hytim-shell .mention-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: 6px;
  background: none;
  text-align: start;
  font-size: 13px;
  cursor: pointer;
}

.hytim-shell .mention-item:hover,
.hytim-shell .mention-item[data-active="true"] { background: var(--hover); }
.hytim-shell .mention-item small { color: var(--muted); font-size: 12px; }

.hytim-shell .mention-empty { padding: 10px 8px; color: var(--muted); font-size: 12px; }

.hytim-shell .attach-error { margin-top: 6px; color: var(--seal-ink); font-size: 12px; }

/* 右键菜单：跟随指针弹出，贴边由 menu.tsx 在渲染后夹进视口。条目 28px，与宿主菜单同规格。 */
.hytim-shell .menu {
  position: fixed;
  z-index: 60;
  min-width: 176px;
  padding: 4px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--paper);
  box-shadow: 0 10px 30px var(--shadow-lg), 0 1px 3px var(--shadow);
  outline: none;
}

.hytim-shell .menu-item {
  display: flex;
  align-items: center;
  width: 100%;
  height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: 5px;
  background: none;
  color: var(--ink);
  font-size: 13px;
  text-align: start;
  cursor: pointer;
}

.hytim-shell .menu-item[data-active="true"] { background: var(--hover); }

.hytim-shell .menu-rule { height: 1px; margin: 4px 2px; background: var(--line); }

/* 用户卡片：点头像浮出，Esc 或点外部关闭，焦点回到头像。 */
.hytim-shell .profile {
  position: fixed;
  z-index: 60;
  width: 244px;
  padding: 14px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--paper);
  box-shadow: 0 10px 30px var(--shadow-lg), 0 1px 3px var(--shadow);
  outline: none;
}

.hytim-shell .profile-who {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.hytim-shell .profile-face {
  width: 40px;
  height: 40px;
  border-radius: 12px;
  font-size: 15px;
}

.hytim-shell .profile-id { min-width: 0; }

.hytim-shell .profile-name {
  display: flex;
  align-items: center;
  gap: 6px;
  overflow: hidden;
  font-size: 14px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hytim-shell .profile-state {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 4px;
  color: var(--muted);
  font-size: 11px;
  font-weight: 400;
}

.hytim-shell .profile-state::before {
  content: "";
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--muted);
}

.hytim-shell .profile-state[data-online="true"] { color: var(--online); }
.hytim-shell .profile-state[data-online="true"]::before { background: var(--online); }

.hytim-shell .profile-account {
  margin-top: 2px;
  overflow: hidden;
  color: var(--muted);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hytim-shell .profile-dept {
  margin-top: 2px;
  color: var(--muted);
  font-size: 12px;
}

.hytim-shell .profile-actions {
  display: flex;
  gap: 6px;
  margin-top: 12px;
}

.hytim-shell .profile-primary {
  flex: 1 1 auto;
  height: 30px;
  border: 0;
  border-radius: 6px;
  background: var(--ink);
  color: var(--paper);
  font-size: 13px;
  cursor: pointer;
}

.hytim-shell .profile-primary:hover { background: var(--ink-hover); }

.hytim-shell .profile-ghost {
  flex: 0 0 auto;
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: none;
  color: var(--muted);
  font-size: 13px;
  cursor: pointer;
}

.hytim-shell .profile-ghost:hover { border-color: var(--muted); color: var(--ink); }

.hytim-shell .profile-note {
  margin: 8px 0 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.5;
}

@media (max-width: 1024px) {
  .hytim-shell[data-panel="open"] { grid-template-columns: var(--rail) minmax(0, 1fr); }
  .hytim-shell .panel { position: fixed; top: 0; right: 0; bottom: 0; width: var(--panel); z-index: 30; box-shadow: -10px 0 30px var(--shadow-lg); }
}

@media (max-width: 760px) {
  .hytim-shell { grid-template-columns: minmax(0, 1fr); }
  .hytim-shell .rail { display: none; }
  .hytim-shell .splitter { display: none; }
  /* 没有左栏时聊天区铺满整扇窗，不再需要从底色里浮起来。 */
  .hytim-shell .desk { border-top-left-radius: 0; box-shadow: none; }
  .hytim-shell .stream { padding: 0 16px; }
  .hytim-shell .composer { padding: 8px 12px 10px; }
}

@media (prefers-reduced-motion: reduce) {
  .hytim-shell *,
  .hytim-shell *::before,
  .hytim-shell *::after { animation: none !important; transition: none !important; }
}

@media print {
  .hytim-shell { height: auto; }
  .hytim-shell .stream,
  .hytim-shell .ledger,
  .hytim-shell .panel-body { overflow: visible; }
  .hytim-shell .hl,
  .hytim-shell .at,
  .hytim-shell .badge--count,
  .hytim-shell .brand { print-color-adjust: exact; }
}
`
