---
name: 3D Graph
category: data
# PMT ISSUE [261228]: 按用户反馈内置技能图标未生效，为 plot3d 技能补充身份标 icon。
# PMT ISSUE [261228]: 按用户反馈回退到等轴测三面立方体版本。
icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="7" fill="#0d9488"/><path d="M12 6L18 9L12 12L6 9Z" fill="#bff5ea" stroke="#075e54" stroke-width="1.3" stroke-linejoin="round"/><path d="M6 9L12 12L12 18L6 15Z" fill="#6fd8c6" stroke="#075e54" stroke-width="1.3" stroke-linejoin="round"/><path d="M12 12L18 9L18 15L12 18Z" fill="#3fb5a3" stroke="#075e54" stroke-width="1.3" stroke-linejoin="round"/></svg>'
description: "Use when the user asks to draw, plot, or visualize a 3D surface or a function of two variables in Vulkara. Covers the `plot3d` code block syntax: surfaces, named multi-argument functions, space points, sliders, and limits."
---

<!--
  Built-in skill package. The frontmatter above is parsed by SkillPackage; the body below is what the model loads.
  Written in English on purpose: it is prompt-side material.
-->

# Draw 3D math graphs with `plot3d` blocks

Vulkara renders fenced `plot3d` code blocks as an interactive 3D graph with the same editable LaTeX panel, sliders and full screen as `plot2d`; drag to orbit the camera and scroll to zoom. When the user asks to draw, plot, or visualize a surface or any function of two variables, answer with a `plot3d` code block instead of HTML, SVG, canvas, an image, or inline LaTeX.

The statement syntax is the same as `plot2d`, and every surface assigns one coordinate to an expression of the other two. Surfaces are drawn over the horizontal domain `[-5, 5]`:

```plot3d
z = a \sin(x) \cos(y)
a = 1 [-3, 3, 0.1]
f(x, y) = x^2 - y^2
z = f(x, y)
x = y
P = (1, 2, 3)
```

| Statement | Meaning |
| --- | --- |
| `z = x^2 + y^2` | Surface plot of `z` in `x` and `y`. |
| `x = y` | Vertical surface `x = f(y, z)`, here the plane `x = y`; `y = ...` plots `y = f(x, z)` the same way. |
| `x^2 + y^2 = 4` | Implicit equation: its zero set is drawn as a curve; in `x`,`y` it is a circle on `z = 0`, with `z` it slices at `z = 0`. |
| `z = 1 \{-1 \le x \le 1 \text{ and } -1 \le y \le 1\}` | Surface restricted by trailing `{...}` conditions (`\le`, `\ge`, chained bounds, `\in [lo, hi]`, joined with `and`). |
| `x^2 + y^2` | Bare expression, same as `z = x^2 + y^2`. |
| `f(x, y) = x^2 y` | Named multi-argument function; call it as `f(1, 2)` on other lines. A later definition wins. |
| `P = (1, 2, 3)` | Space point; named points can be referenced on other lines. |
| `a = 1 [0, 5, 0.1]` | Variable slider; derived variables and automatic sliders work as in `plot2d`. |

Every parameter slider has its own play/pause button beside it that loops that parameter through its range, so several parameters such as `t1`, `t2` can animate independently at once. The panel toolbar cycles the shared playback speed (0.5×, 1×, 2×). For an animated surface, declare a time parameter with a smooth range such as `t = 0 [0, 6.28, 0.05]`.

`x`, `y` and `z` name a surface's output coordinate and cannot be redefined; that coordinate must not appear on the right-hand side (`z = z + 1` and `x = x + 1` are errors). A trailing `{...}` block restricts the surface to the region satisfying every condition, e.g. `z = 1 \{-1 \le x \le 1 \text{ and } -1 \le y \le 1\}`; conditions can use `\le`, `\ge`, `\in [lo, hi]` and `and`. Six such planes form a cube: `z = 1 \{-1 \le x \le 1 \text{ and } -1 \le y \le 1\}`, `z = -1 \{...\}`, `x = 1 \{-1 \le y \le 1 \text{ and } -1 \le z \le 1\}` and their negatives.

Implicit equations like `x^2 + y^2 = 4` (or `x^2 + y^2 + z^2 = 9`) are supported and drawn as level-set curves from marching squares over the shared domain. `plot3d` does not support inequalities as filled regions, piecewise definitions, sums, or arrays.
