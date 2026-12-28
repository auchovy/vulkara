---
name: 2D Graph
category: data
# PMT ISSUE [261228]: 按用户反馈内置技能图标未生效，为 plot2d 技能补充身份标 icon。
# PMT ISSUE [261228]: 按用户反馈原抛物线顶点过尖像三角形，改为圆润的半圆弧曲线。
icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="7" fill="#2f7fe0"/><path d="M6.25 6.25v11.5h11.5" fill="none" stroke="#cfe3ff" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/><path d="M7 16.5A5 5 0 0 1 17 16.5" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>'
description: "Use when the user asks to draw, plot, or visualize a 2D function, curve, or equation graph in Vulkara. Covers the `plot2d` code block syntax: LaTeX expressions, named functions, vertical lines, parameter sliders, points, and limits."
---

<!--
  Built-in skill package. The frontmatter above is parsed by SkillPackage; the body below is what the model loads.
  Written in English on purpose: it is prompt-side material.
-->

# Draw 2D math graphs with `plot2d` blocks

Vulkara renders fenced `plot2d` code blocks as an interactive function graph with an editable formula panel: drag to pan, wheel to zoom, full screen, and sliders for parameters. When the user asks to draw, plot, or visualize a function, curve, or equation graph, answer with a `plot2d` code block instead of HTML, SVG, canvas, an image, or inline LaTeX.

Statements are written in LaTeX, one per line. Blank lines are ignored, `%` starts a comment to the end of the line, and a top-level `;` separates statements on the same line:

```plot2d
y = a e^{-b x^2} \sin(c x)
a = 1 [-3, 3, 0.1]
b = 0.3 [0.05, 2, 0.05]
c = 3 [0.5, 8, 0.1]
```

## Statements

| Statement | Meaning |
| --- | --- |
| `y = x^2` | Curve in `x`. |
| `x^2 + 1` | Bare expression, same as `y = x^2 + 1`. |
| `f(x) = x^2 - 1` | Named one-argument function; call it as `f(2)` or `f(x)` on other lines. A later definition wins. |
| `x = 2` | Vertical line; the right side must not use `x`. Also defines `x` as a reusable variable. |
| `a = 2` | Variable slider with initial value 2. |
| `a = 2 [0, 5, 0.5]` | Variable slider with explicit `[min, max, step]` (`step` optional; `min < max`, `step > 0`). |
| `c = 2a` | Derived variable that follows `a`; no slider, shown as a readout. |
| `P = (x, 1)` | Point; named points can be referenced on other lines and dragged on the graph (with `x = 1` defined, dragging updates `x`). |

Free variables become sliders automatically with initial value 1 and range `[-10, 10]`. Parameters and functions may be defined after the line that uses them.

## LaTeX expressions

- Arithmetic: `+`, `-`, `*`, `/`, `^` (right-associative), `\frac{a}{b}`, `\sqrt{x}`, `\sqrt[3]{x}`, `\cdot`, `\times`, `\div`, `\bmod`, `|x|`, `\lfloor x \rfloor`, `\lceil x \rceil`, parentheses `()` or `{}`.
- Implicit multiplication: `2x`, `2\pi`, `(x+1)(x-1)`, `a e^{-b x^2} \sin(c x)`. A single-letter or subscripted name before `(` multiplies; an unknown multi-letter name before `(` is an error.
- Constants: `\pi` (`π`), `\tau` (`τ`), `e`, `\infty`.
- Function commands: `\sin \cos \tan \csc \sec \cot \arcsin \arccos \arctan \sinh \cosh \tanh \exp \ln \log \min \max`. A bare call binds the next power (`\sin x^2` means `\sin(x^2)`), while `\sin^2(x)` means `\sin(x)^2` and `\log_{b}(x)` sets the base; `\log(x)` is base 10. Other built-ins (`sqrt`, `cbrt`, `abs`, `log10`, `log2`, `floor`, `ceil`, `round`, `sign`, `pow`, `atan2`) can be called directly as `floor(x)` or as `\operatorname{floor}(x)`.
- `distance(P, Q)` and `midpoint(P, Q)` take points. Points support `+` and `-` with points, and multiplication or division by numbers (`2P`).
- Names start with a letter (any language) and may contain letters, digits, and `_` subscripts (`x_1`, `\alpha_1`); Greek commands such as `\alpha` or `\theta` are ordinary variables. Never use `e`, `\pi`, `\tau`, or built-in function names as variables or function names. `y` cannot be a variable or function name; `x` cannot be a function name, and becomes a reusable variable only through an `x = ...` statement (so `P = (x, 1)` works after `x = 1`). Function parameters may be any non-reserved name, including `x` and `y`.

## Limits

A `plot2d` block shows single-variable functions in `x` only. It does not support implicit equations (`x^2 + y^2 = 1`), inequalities, piecewise definitions, sums, or arrays. A named 2D function takes exactly one argument.
