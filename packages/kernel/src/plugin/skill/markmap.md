---
name: Mind Map
category: productivity
# PMT ISSUE [261228]: 按用户反馈内置技能图标未生效，为 markmap 技能补充身份标 icon。
icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="7" fill="#e07a2f"/><path d="M6.4 12H18M6.4 12L18 6M6.4 12L18 18" fill="none" stroke="#8a3d08" stroke-width="1.3" stroke-linecap="round"/><circle cx="6.4" cy="12" r="2.4" fill="#ffffff" stroke="#8a3d08" stroke-width="1.2"/><circle cx="18" cy="6" r="2" fill="#fff3e4" stroke="#8a3d08" stroke-width="1.2"/><circle cx="18" cy="12" r="2" fill="#fff3e4" stroke="#8a3d08" stroke-width="1.2"/><circle cx="18" cy="18" r="2" fill="#fff3e4" stroke="#8a3d08" stroke-width="1.2"/></svg>'
description: "Use when the user asks for a mind map, brain map, outline diagram, or knowledge map in Vulkara. Covers the `markmap` code block syntax: Markdown outline nodes, frontmatter options, and limits."
---

<!--
  Built-in skill package. The frontmatter above is parsed by SkillPackage; the body below is what the model loads.
  Written in English on purpose: it is prompt-side material.
-->

# Draw mind maps with `markmap` blocks

Vulkara renders fenced `markmap` code blocks as an interactive mind map: drag to pan, Ctrl/Cmd + wheel to zoom, click a node to fold or unfold it, and use an ordinary wheel to scroll the page. When the user asks for a mind map (思维导图), brain map, outline diagram, or knowledge map, answer with a `markmap` code block instead of Mermaid, HTML, SVG, ASCII art, or an image.

The block body is a Markdown outline: headings and nested list items become nodes in their nesting order, and node text supports inline Markdown such as bold, italic, inline code, and links. Keep every node short; long text wraps at the default 320px node width, so each node should be a concise phrase rather than a paragraph.

```markmap
# 中心主题

## 分支一
- 要点
- 要点

## 分支二
- 要点
  - 子要点
```

An optional YAML frontmatter at the top of the block sets `markmap` options. `maxWidth` sets the node width in px; `initialExpandLevel` folds deeper levels at load (`-1` expands every level):

```markmap
---
markmap:
  maxWidth: 280
  initialExpandLevel: 2
---
# 主题
- 要点
```

Raw HTML is shown as text, and external assets such as KaTeX and syntax highlighters are not loaded: `[x]` checkboxes and LaTeX math render as plain text. A `markmap` block is not a graph; use `plot2d` or `plot3d` for functions and surfaces.
