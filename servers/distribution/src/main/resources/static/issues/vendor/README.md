# milkdown.js

`../editor.js` 的唯一依赖，打包了 Milkdown 7 的 core / utils / preset-commonmark / preset-gfm /
plugin-history / plugin-upload，以及编辑器插件用到的 `prosemirror` 状态与视图 API。
是构建产物，不要手改。

入口只需要导出编辑器用到的那部分 API，保持产物最小：

```js
export { Editor, defaultValueCtx, editorViewCtx, rootCtx } from "@milkdown/kit/core";
export { $prose, getMarkdown, replaceAll } from "@milkdown/kit/utils";
export { commonmark, remarkPreserveEmptyLinePlugin } from "@milkdown/kit/preset/commonmark";
export { gfm } from "@milkdown/kit/preset/gfm";
export { history } from "@milkdown/kit/plugin/history";
export { upload, uploadConfig } from "@milkdown/kit/plugin/upload";
export { Plugin, TextSelection } from "@milkdown/kit/prose/state";
export { Decoration, DecorationSet } from "@milkdown/kit/prose/view";
export { keymap } from "@milkdown/kit/prose/keymap";
export { baseKeymap } from "@milkdown/kit/prose/commands";
```

升级或调整依赖后重新生成：

```sh
mkdir -p /tmp/milkdown-bundle && cd /tmp/milkdown-bundle
bun add @milkdown/kit
# 把上面的导出写进 entry.js
bun build entry.js --format=esm --minify --target=browser \
  --outfile=<repo>/servers/distribution/src/main/resources/static/issues/vendor/milkdown.js
```

产物约 513 KB（gzip 约 154 KB）。`remarkPreserveEmptyLinePlugin` 必须导出：
`editor.js` 把它从 commonmark 预设里摘掉，否则空段落会以 ` <br /> ` 的形式写进 Markdown。
