---
name: Plot
category: data
description: "Use when the user asks to draw, plot, or visualize a function, curve, or equation graph in Vulkara. Covers the `plot` code block syntax: expressions, named functions, vertical lines, parameter sliders, constants, and built-in math functions."
icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="7" fill="#2563eb"/><path d="M5.6 18.4H18.4M5.6 18.4V5.6" fill="none" stroke="#bfdbfe" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/><path d="M7.5 16.7a4.5 4.5 0 0 1 9 0" fill="none" stroke="#ffffff" stroke-width="1.6" stroke-linecap="round"/></svg>'
---

<!--
  Built-in skill package. The frontmatter above is parsed by SkillPackage; the body below is what the model loads.
  Written in English on purpose: it is prompt-side material.
-->

# Draw function graphs with `plot` blocks

Vulkara's Markdown renders a fenced code block tagged `plot` as an interactive function graph: drag to pan, wheel to
zoom, zoom/reset/full-screen buttons, and sliders for parameters. When the user asks to draw a function, plot a curve,
or visualize an equation, answer with a `plot` block instead of HTML, SVG, canvas, an image, or LaTeX.

```plot
y = a sin(b x)
a = 2 [0, 5, 0.5]
b = 1 [-3, 3, 0.1]
```

## Statements

One statement per line. Blank lines are ignored. `//` or `#` starts a comment that runs to the end of the line. Write
plain math notation (`2x` or `2 * x`, `x^2`, `sqrt(x)`), never LaTeX.

| Statement             | Meaning                                                                                                     |
| --------------------- | ----------------------------------------------------------------------------------------------------------- |
| `y = x^2`             | Curve over `x`                                                                                              |
| `x^2 + 1`             | Bare expression, same as `y = x^2 + 1`                                                                      |
| `f(x) = x^2 - 1`      | Named one-argument function; call it as `f(2)` or `f(x)` on later lines. A later definition wins.           |
| `x = 2`               | Vertical line. The right side must not use `x`.                                                             |
| `a = 2`               | Parameter slider with initial value 2.                                                                      |
| `a = 2 [0, 5, 0.5]`   | Parameter slider with explicit `[min, max, step]`; `step` may be omitted. Requires `min < max`, `step > 0`. |
| `c = 2a`              | Derived parameter that follows `a`; it gets no slider of its own.                                           |

Free variables become sliders automatically with initial value 1 and a default `[-10, 10]` range. Parameters may appear
in curves, vertical lines, named functions, and other parameters. Functions and parameters may be defined after the
line that uses them.

## Expressions

- Operators: `+`, `-`, `*`, `/`, `^` (right-associative), parentheses, and unary minus.
- Implicit multiplication: `2x`, `a(x + 1)`, `sin 2x`, `(x + 1)(x - 1)`. A single-letter name followed by `(` multiplies;
  an unknown multi-letter name followed by `(` is an error.
- Constants: `pi`, `π`, `tau`, `τ`, `e`.
- Built-in functions: `sin cos tan csc sec cot asin arcsin acos arccos atan arctan sinh cosh tanh asinh acosh atanh
  sqrt cbrt abs exp ln log log10 log2 floor ceil round sign min max atan2`. `log(x)` is base 10; `log(x, base)` uses the
  given base.
- Names start with a letter (non-ASCII letters included) or `_`, then letters, digits, or `_`. `e`, `pi`, `tau`, and
  built-in function names are reserved everywhere: never use them as a parameter, function name, or function argument.
  `x` and `y` cannot name a parameter or function either, but may be a function's argument.

## Limits

The graph shows single-variable functions only. It does not support implicit equations (`x^2 + y^2 = 1`), inequalities,
piecewise definitions, sums, arrays, or LaTeX. A named function takes exactly one argument.

## Examples

Compare curves and mark a vertical line:

```plot
y = x^2 - 2
y = 2x + 1
x = 1
```

A parameterized family:

```plot
f(x) = a x^2 + b x + c
y = f(x)
a = 1 [-5, 5, 0.1]
b = 0 [-5, 5, 0.1]
c = -2 [-5, 5, 0.1]
```

Reuse a named function with a shifting constant:

```plot
f(x) = sin(x)
g(x) = f(x) + k
y = g(x)
k = 1 [-2, 2, 0.1]
```
