/**
 * 终端式方块光标。
 *
 * 浏览器只允许改插入符的颜色，改不了形状：原生插入符永远是一根竖线。所以这里把原生
 * 插入符设成透明，另画一个方块盖在字符上——difference 混合让方块下的字符反色，和终端一致。
 *
 * 位置一律是视口坐标，方块 fixed 挂在 body 上；在 <dialog> 里的输入框要挂进 dialog，
 * 否则会被模态层的遮罩盖住。ProseMirror 用 coordsAtPos 定位（见 editor.js），
 * 普通输入框靠测量光标前那段文字的宽度算出来。
 */

const CELL = "0";

export function createBlockCaret(host = document.body) {
  const node = document.createElement("span");
  node.className = "block-caret";
  node.hidden = true;
  node.setAttribute("aria-hidden", "true");
  host.append(node);

  return {
    /** @param {{ left: number, top: number, width: number, height: number } | null} rect */
    place(rect) {
      if (!rect) {
        node.hidden = true;
        return;
      }
      node.hidden = false;
      node.style.transform = `translate(${rect.left}px, ${rect.top}px)`;
      node.style.width = `${rect.width}px`;
      node.style.height = `${rect.height}px`;
    },
    destroy() {
      node.remove();
    },
  };
}

const installed = new WeakSet();
let ruler;

/** 画布量字宽：字体取输入框自己的，前缀有多宽，插入符就落在多远。 */
function textWidth(text, font) {
  ruler ??= document.createElement("canvas").getContext("2d");
  ruler.font = font;
  return ruler.measureText(text).width;
}

/** 接管页面上所有单行文本输入框：标题、署名、搜索都用同一个方块。 */
export function installBlockCarets(root = document) {
  const selector = 'input[type="text"], input[type="search"], input:not([type])';
  for (const input of root.querySelectorAll(selector)) attach(input);
}

function attach(input) {
  if (installed.has(input)) return;
  installed.add(input);

  // 交给脚本置灰：脚本没跑起来时原生插入符照常工作，不会出现「一个光标都没有」。
  input.style.caretColor = "transparent";
  const caret = createBlockCaret(input.closest("dialog") ?? document.body);

  const sync = () => {
    if (!input.matches(":focus") || input.selectionStart !== input.selectionEnd) {
      caret.place(null);
      return;
    }

    const style = getComputedStyle(input);
    const box = input.getBoundingClientRect();
    if (!box.width || !box.height) {
      caret.place(null);
      return;
    }

    const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const borderLeft = parseFloat(style.borderLeftWidth) || 0;
    const borderTop = parseFloat(style.borderTopWidth) || 0;
    const borderBottom = parseFloat(style.borderBottomWidth) || 0;
    const padLeft = parseFloat(style.paddingLeft) || 0;
    const padTop = parseFloat(style.paddingTop) || 0;
    const padBottom = parseFloat(style.paddingBottom) || 0;
    const start = input.selectionStart;

    // 输入框只会横向滚，前缀宽度减掉 scrollLeft 就是光标相对内容框的位置。
    const left =
      box.left + borderLeft + padLeft - input.scrollLeft + textWidth(input.value.slice(0, start), font);
    const width = textWidth(input.value.slice(start, start + 1) || CELL, font);
    const contentHeight = box.height - borderTop - borderBottom - padTop - padBottom;
    const height = Math.min(contentHeight, parseFloat(style.lineHeight) || contentHeight);

    // 文字滚出框外时方块不该挂在框外面。
    if (left < box.left + borderLeft || left + width > box.right - borderLeft) {
      caret.place(null);
      return;
    }

    caret.place({
      left,
      top: box.top + borderTop + padTop + (contentHeight - height) / 2,
      width,
      height,
    });
  };

  // 光标移动、文字变化、滚动都合并到下一帧再量，避免一次按键量好几遍。
  let frame = 0;
  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      sync();
    });
  };

  for (const name of ["input", "keyup", "mouseup", "click", "select", "focus", "blur", "compositionend"]) {
    input.addEventListener(name, schedule);
  }
  window.addEventListener("scroll", schedule, true);
  window.addEventListener("resize", schedule);
}
