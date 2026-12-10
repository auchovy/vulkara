/**
 * 单窗 Markdown 编辑器，基于 Milkdown（ProseMirror + remark 的封装）。
 *
 * 编辑时文档就是渲染后的结构：`**粗体**` 一闭合就连同标记一起变成 strong 节点，
 * 光标进出不会再跳回源码，Backspace 也不会吃掉看不见的 `*`。
 * 提交时由 remark 序列化回标准 Markdown，与库里已有的存储格式一致。
 *
 * 输入规则、撤销、粘贴、图片上传的拦截都由 Milkdown 提供，这里只做页面相关的配置。
 * 注意：纯文本粘贴保持原样，不按 Markdown 解析（见 README）。vendor/milkdown.js 是打包产物，见同目录 README。
 */
import {
  $prose,
  Decoration,
  DecorationSet,
  Editor,
  Plugin,
  TextSelection,
  commonmark,
  defaultValueCtx,
  editorViewCtx,
  gfm,
  getMarkdown,
  history,
  keymap,
  baseKeymap,
  remarkPreserveEmptyLinePlugin,
  replaceAll,
  rootCtx,
  upload,
  uploadConfig,
} from "./vendor/milkdown.js?v=12";
import { createBlockCaret } from "./caret.js?v=1";

const imageTypes = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/**
 * Milkdown 默认用一行 `<br />` 占位空段落，那是它自己的往返约定。
 * 这里存的 Markdown 还要给页面渲染器和 API 用，空段落不该变成 HTML，所以摘掉这个插件：
 * 空段落在序列化时退化成空行，重新加载时被折叠掉——本来也没有别的含义。
 * `$remark` 导出的是插件数组，得逐个按身份比对。
 */
const emptyLinePlugins = new Set(remarkPreserveEmptyLinePlugin);
const preset = commonmark.filter((plugin) => !emptyLinePlugins.has(plugin));

/**
 * 代码块的开合都用回车，和 Typora 的习惯一致。
 *
 * Milkdown 自带的输入规则只认带空格的 ` ```js `，段尾直接回车会留下字面量；
 * 而代码块经常是最后一个节点，不给出口容易被困在里面（库自带的是 Mod-Enter）。
 */
const fenceKeys = $prose(
  () =>
    new Plugin({
      props: {
        handleKeyDown(view, event) {
          if (event.key !== "Enter" || event.shiftKey || event.metaKey || event.ctrlKey) {
            return false;
          }

          const { $from } = view.state.selection;
          const paragraph = $from.parent;

          if (paragraph.type.name === "paragraph") {
            if (paragraph.textContent !== "```" || $from.parentOffset !== 3) return false;
            const start = $from.before();
            const tr = view.state.tr.replaceWith(
              start,
              $from.after(),
              view.state.schema.nodes.code_block.create(),
            );
            tr.setSelection(TextSelection.near(tr.doc.resolve(start + 1)));
            view.dispatch(tr);
            return true;
          }

          if (paragraph.type.name !== "code_block") return false;

          const before = paragraph.textBetween(0, $from.parentOffset, "\n", "\n");
          const lineStart = before.lastIndexOf("\n") + 1;
          if (before.slice(lineStart) !== "```") return false;

          // 连前面那个换行一起删，否则代码块末尾会多出一个空行。
          const cut = lineStart > 0 ? lineStart - 1 : 0;
          const tr = view.state.tr.delete($from.start() + cut, $from.pos);
          const after = tr.mapping.map($from.after());
          tr.insert(after, view.state.schema.node("paragraph"));
          tr.setSelection(TextSelection.near(tr.doc.resolve(after + 1)));
          view.dispatch(tr.scrollIntoView());
          return true;
        },
      },
    }),
);

/** 空文档时的占位提示。Milkdown 没有现成的 placeholder，一个装饰插件就够。 */
const placeholder = (text) =>
  $prose(
    () =>
      new Plugin({
        props: {
          decorations(state) {
            const first = state.doc.firstChild;
            if (!first || state.doc.childCount !== 1) return null;
            if (first.type.name !== "paragraph" || first.content.size > 0) return null;
            return DecorationSet.create(state.doc, [
              Decoration.node(0, first.nodeSize, {
                class: "is-empty",
                "data-placeholder": text,
              }),
            ]);
          },
        },
      }),
  );

/**
 * 终端式方块光标。
 *
 * 浏览器不让我们改插入符的形状，只能改颜色，所以由 caret.js 画一个跟随选区的方块：
 * 盖住哪个字就把哪个字反色，和终端一致。方块挂在 body 上而不是 contenteditable 里
 * ——放进去会被 ProseMirror 当成正文读进来。
 */
const blockCaret = $prose(
  () =>
    new Plugin({
      view(view) {
        const caret = createBlockCaret();
        const fallback = parseFloat(getComputedStyle(view.dom).fontSize) * 0.6;

        /** 光标处一个字符的宽度：量相邻字符的坐标差，量不到（空段落、行首尾）退回半个字宽。 */
        const cellWidth = (pos) => {
          const at = view.coordsAtPos(pos);
          for (const neighbor of [pos + 1, pos - 1]) {
            if (neighbor < 0 || neighbor > view.state.doc.content.size) continue;
            const there = view.coordsAtPos(neighbor);
            if (Math.abs(there.top - at.top) > 1) continue;
            const advance = Math.abs(there.left - at.left);
            if (advance > 1) return advance;
          }
          return fallback;
        };

        const sync = () => {
          const { selection } = view.state;
          if (!view.hasFocus() || !selection.empty) {
            caret.place(null);
            return;
          }
          const at = view.coordsAtPos(selection.head);
          caret.place({
            left: at.left,
            top: at.top,
            width: cellWidth(selection.head),
            height: at.bottom - at.top,
          });
        };

        // 滚动、窗口尺寸、焦点变化都不会走 update，统一合并到下一帧。
        let frame = 0;
        const schedule = () => {
          if (frame) return;
          frame = requestAnimationFrame(() => {
            frame = 0;
            sync();
          });
        };
        window.addEventListener("scroll", schedule, true);
        window.addEventListener("resize", schedule);
        view.dom.addEventListener("focus", schedule);
        view.dom.addEventListener("blur", schedule);

        return {
          update: schedule,
          destroy() {
            caret.destroy();
            window.removeEventListener("scroll", schedule, true);
            window.removeEventListener("resize", schedule);
            view.dom.removeEventListener("focus", schedule);
            view.dom.removeEventListener("blur", schedule);
            if (frame) cancelAnimationFrame(frame);
          },
        };
      },
    }),
);

/**
 * @param {HTMLElement} container
 * @param {{ upload: (file: File) => Promise<{ url: string, fileName?: string }>, onError: (message: string) => void }} options
 */
export function createEditor(container, { upload: sendImage, onError }) {
  let editor = null;

  const ready = Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, container);
      ctx.set(defaultValueCtx, "");
      ctx.update(uploadConfig.key, (previous) => ({
        ...previous,
        uploader: async (files, schema) => {
          const nodes = [];
          for (const file of files) {
            if (!imageTypes.has(file.type)) {
              onError("只支持 PNG、JPEG、GIF、WebP 图片");
              continue;
            }
            try {
              const attachment = await sendImage(file);
              nodes.push(
                schema.nodes.image.create({
                  src: attachment.url,
                  alt: attachment.fileName || "图片",
                }),
              );
            } catch (failure) {
              onError(failure.message);
            }
          }
          return nodes;
        },
        uploadWidgetFactory: (pos, spec) => {
          const widget = document.createElement("span");
          widget.className = "upload-widget";
          widget.textContent = "上传中…";
          return Decoration.widget(pos, widget, spec);
        },
      }));
    })
    .use(preset)
    .use(gfm)
    .use(history)
    // Milkdown 每个节点只注册了自己的快捷键，没装 ProseMirror 的 baseKeymap：
    // 删字符是浏览器原生行为，但「退格跳出引用、合并段落、删整块」这类结构操作没人接，
    // 空引用里按退格会彻底卡死。这里只取官方的这两个键——整张表挂上去的话，
    // 它的 Enter（splitBlock）会抢在预设的列表续行、代码块换行之前，把结构拆坏。
    .use($prose(() => keymap({ Backspace: baseKeymap.Backspace, Delete: baseKeymap.Delete })))
    .use(upload)
    .use(fenceKeys)
    .use(placeholder(container.dataset.placeholder || ""))
    .use(blockCaret)
    .create()
    .then((created) => {
      editor = created;
    });

  // 编辑器创建是异步的，页面在创建完成前就可能调用这些方法。
  const whenReady = (action) => {
    if (editor) {
      action(editor);
      return;
    }
    void ready.then(() => action(editor));
  };

  // 点到外壳上不属于 contenteditable 的空白（Milkdown 的 .milkdown 层、
  // 或者容器自己的内边距）时，浏览器会把焦点交给 body，看上去就是点了没反应。
  // 这里接管这类点击，把光标放到正文末尾再聚焦，长度不合的容器也点得进去。
  container.addEventListener("mousedown", (event) => {
    if (event.target.closest(".ProseMirror")) return;
    event.preventDefault();
    whenReady((instance) =>
      instance.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        view.dispatch(
          view.state.tr
            .setSelection(TextSelection.atEnd(view.state.doc))
            .scrollIntoView(),
        );
        view.focus();
      }),
    );
  });

  return {
    value: () =>
      editor ? editor.action(getMarkdown()).replace(/\n+$/, "") : "",
    reset: () => whenReady((instance) => instance.action(replaceAll(""))),
    set: (markdown) => whenReady((instance) => instance.action(replaceAll(markdown))),
    focus: () =>
      whenReady((instance) =>
        instance.action((ctx) => ctx.get(editorViewCtx).focus()),
      ),
  };
}
