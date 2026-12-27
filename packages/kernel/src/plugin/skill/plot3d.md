---
name: 3D Graph
category: data
description: "Use when the user asks to draw, plot, or visualize a 3D surface or a function of two variables in Vulkara. Covers the `plot3d` code block syntax: surfaces, named multi-argument functions, space points, sliders, and limits."
---

<!--
  Built-in skill package. The frontmatter above is parsed by SkillPackage; the body below is what the model loads.
  Written in English on purpose: it is prompt-side material.
-->

# Draw 3D math graphs with `plot3d` blocks

Vulkara renders fenced `plot3d` code blocks as an interactive 3D graph with the same editable LaTeX panel, sliders and full screen as `plot2d`; drag to orbit the camera and scroll to zoom. When the user asks to draw, plot, or visualize a surface or any function of two variables, answer with a `plot3d` code block instead of HTML, SVG, canvas, an image, or inline LaTeX.

The statement syntax is the same as `plot2d`, with `x` and `y` free on every surface. Surfaces are drawn over `x, y` in `[-5, 5]`:

```plot3d
z = a \sin(x) \cos(y)
a = 1 [-3, 3, 0.1]
f(x, y) = x^2 - y^2
z = f(x, y)
P = (1, 2, 3)
```

| Statement | Meaning |
| --- | --- |
| `z = x^2 + y^2` | Surface plot of `z` in `x` and `y`. |
| `x^2 + y^2` | Bare expression, same as `z = x^2 + y^2`. |
| `f(x, y) = x^2 y` | Named multi-argument function; call it as `f(1, 2)` on other lines. A later definition wins. |
| `P = (1, 2, 3)` | Space point; named points can be referenced on other lines. |
| `a = 1 [0, 5, 0.1]` | Variable slider; derived variables and automatic sliders work as in `plot2d`. |

`x`, `y` and `z` are reserved in 3D and cannot be redefined. `plot3d` does not support implicit equations, inequalities, piecewise definitions, sums, or arrays.
