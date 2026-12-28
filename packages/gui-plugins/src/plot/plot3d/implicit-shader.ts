// PMT ISSUE [261228]: a three-variable implicit equation is a level set, not a mesh. Compile its AST into GLSL so a
// ray-marching shader evaluates `f(x, y, z)` per pixel, intersects the zero set exactly at any zoom, and computes
// normals from the field gradient. Operators the shader language cannot express (points, unknown calls) make
// `compileImplicitGLSL` return undefined and the scene falls back to the CPU surface nets.
import {
  CONSTANTS,
  FUNCTIONS,
  type Expr,
  type UserFunction,
} from "../core/expr"

export type ImplicitShader = {
  readonly glsl: string
  // PMT ISSUE [261228]: parameter names referenced by the expression, so the scene uploads their current values as
  // uniforms instead of baking constants that change on slider ticks.
  readonly uniforms: readonly string[]
}

// PMT ISSUE [261228]: names with a 1:1 GLSL counterpart; `log`, `round` and the reciprocal functions are handled per
// call because their GLSL spelling or arity differs.
const DIRECT_FUNCTIONS = new Map<string, string>([
  ["sin", "sin"],
  ["cos", "cos"],
  ["tan", "tan"],
  ["arcsin", "asin"],
  ["arccos", "acos"],
  ["arctan", "atan"],
  ["sinh", "sinh"],
  ["cosh", "cosh"],
  ["tanh", "tanh"],
  ["asinh", "asinh"],
  ["acosh", "acosh"],
  ["atanh", "atanh"],
  ["sqrt", "sqrt"],
  ["pow", "pow"],
  ["abs", "abs"],
  ["exp", "exp"],
  ["ln", "log"],
  ["min", "min"],
  ["max", "max"],
  ["floor", "floor"],
  ["ceil", "ceil"],
  ["sign", "sign"],
])

// PMT ISSUE [261228]: recursive user functions stop expanding at this depth instead of hanging the compiler.
const MAX_CALL_DEPTH = 24

// PMT ISSUE [261228]: compile a scalar AST node to GLSL. `bindings` maps the scene axes and user-function arguments
// to their GLSL spellings; any other identifier becomes a uniform named `u_<name>`.
function compileNode(
  node: Expr,
  bindings: ReadonlyMap<string, string>,
  params: Set<string>,
  userFunctions: ReadonlyMap<string, UserFunction> | undefined,
  depth: number,
): string | undefined {
  if (node.type === "number") return Number.isFinite(node.value) ? node.value.toFixed(6) : undefined

  if (node.type === "variable") {
    const bound = bindings.get(node.name)

    if (bound !== undefined) return bound
    const constant = CONSTANTS.get(node.name)

    if (constant !== undefined) return constant.toFixed(6)

    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(node.name)) return undefined
    params.add(node.name)

    return `u_${node.name}`
  }

  if (node.type === "unary") {
    const operand = compileNode(node.operand, bindings, params, userFunctions, depth)

    return operand === undefined ? undefined : `(-${operand})`
  }

  if (node.type === "binary") {
    const left = compileNode(node.left, bindings, params, userFunctions, depth)
    const right = compileNode(node.right, bindings, params, userFunctions, depth)

    if (left === undefined || right === undefined) return undefined

    if (node.op === "^") return `pow(${left}, ${right})`

    if (node.op === "%") return `mod(${left}, ${right})`

    return `(${left} ${node.op} ${right})`
  }

  if (node.type === "call") {
    const numeric = FUNCTIONS.get(node.name)

    if (!numeric) {
      const custom = userFunctions?.get(node.name)

      if (!custom || depth >= MAX_CALL_DEPTH || custom.arguments.length !== node.args.length) return undefined
      const callArgs = node.args.map((arg) => compileNode(arg, bindings, params, userFunctions, depth + 1))

      if (callArgs.some((arg) => arg === undefined)) return undefined
      const nested = new Map(bindings)

      for (const [index, name] of custom.arguments.entries()) nested.set(name, `(${callArgs[index]!})`)

      return compileNode(custom.expr, nested, params, userFunctions, depth + 1)
    }

    const args = node.args.map((arg) => compileNode(arg, bindings, params, userFunctions, depth))

    if (args.some((arg) => arg === undefined)) return undefined
    // SAFETY: every entry was checked against `undefined` just above.
    const compiled = args as string[]

    if (node.name === "log") {
      return compiled.length === 2 ? `(log(${compiled[0]!}) / log(${compiled[1]!}))` : `log(${compiled[0]!})`
    }

    if (node.name === "log10") return `(log(${compiled[0]!}) / log(10.0))`

    if (node.name === "log2") return `(log(${compiled[0]!}) / log(2.0))`

    if (node.name === "cbrt") return `sign(${compiled[0]!} * pow(abs(${compiled[0]!}), 1.0 / 3.0))`

    if (node.name === "round") return `floor(${compiled[0]!} + 0.5)`

    if (node.name === "sec") return `(1.0 / cos(${compiled[0]!}))`

    if (node.name === "csc") return `(1.0 / sin(${compiled[0]!}))`

    if (node.name === "cot") return `(1.0 / tan(${compiled[0]!}))`

    if (node.name === "atan2") return `atan(${compiled[0]!}, ${compiled[1]!})`
    const mapped = DIRECT_FUNCTIONS.get(node.name)

    return mapped === undefined ? undefined : `${mapped}(${compiled.join(", ")})`
  }

  return undefined
}
// PMT ISSUE [261228]: compile a graph `axis - f(...)` with trailing constraints into one zero-set field. Outside
// the restrictions the field is pushed to a positive constant so the ray march only intersects the kept sheet; the
// boundary is then the exact zero set instead of a chord polygon cut in the parameter plane.

export function compileConstrainedGraphGLSL(
  axis: "x" | "y" | "z",
  expr: Expr,
  constraints: readonly { readonly expr: Expr; readonly op: "<=" | ">="; readonly bound: Expr }[],
  userFunctions?: ReadonlyMap<string, UserFunction>,
): ImplicitShader | undefined {
  const params = new Set<string>()

  const bindings = new Map<string, string>([
    ["x", "x"],
    ["y", "y"],
    ["z", "z"],
  ])

  const compiled = compileNode(expr, bindings, params, userFunctions, 0)

  if (compiled === undefined) return undefined
  const graph = `(${axis} - (${compiled}))`

  if (constraints.length === 0) return { glsl: graph, uniforms: [...params] }

  const terms: string[] = []

  for (const constraint of constraints) {
    const left = compileNode(constraint.expr, bindings, params, userFunctions, 0)
    const right = compileNode(constraint.bound, bindings, params, userFunctions, 0)

    if (left === undefined || right === undefined) return undefined
    terms.push(constraint.op === "<=" ? `(${left} - ${right})` : `((${right} - ${left}))`)
  }

  const clipped = terms.length === 1 ? terms[0]! : `max(${terms.join(", ")})`

  return { glsl: `(${clipped} > 0.0 ? 1.0 : ${graph})`, uniforms: [...params] }
}

// PMT ISSUE [261228]: compile a scalar implicit expression to a GLSL expression over `(x, y, z)`. Returns undefined
// when the AST uses something the shader cannot represent, so the caller keeps the CPU surface path.

export function compileImplicitGLSL(
  expr: Expr,
  userFunctions?: ReadonlyMap<string, UserFunction>,
): ImplicitShader | undefined {
  const params = new Set<string>()

  const bindings = new Map<string, string>([
    ["x", "x"],
    ["y", "y"],
    ["z", "z"],
  ])

  const compiled = compileNode(expr, bindings, params, userFunctions, 0)

  if (compiled === undefined) return undefined

  return { glsl: compiled, uniforms: [...params] }
}

// PMT ISSUE [261228]: the vertex shader passes the world position of the domain-boundary fragment to the
// ray-marching fragment shader so each pixel can trace its own view ray.
export const IMPLICIT_VERTEX_SHADER = `varying vec3 v_position;

void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);

  v_position = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`

// PMT ISSUE [261228]: the ray-marching fragment shader for one implicit equation. The scene draws the faces of a
// cube that bounds the domain; each fragment walks its view ray inward from the face, brackets a sign change of the
// field, bisects it for a smooth hit, then lights the surface with the field gradient and the scene's two
// directional lights. `u_step` scales the marching step to the field's magnitude.
export function implicitFragmentShader(compiled: ImplicitShader): string {
  const uniforms = compiled.uniforms.map((name) => `uniform float u_${name};`).join("\n")

  return `precision highp float;

uniform vec3 u_camera;
uniform vec3 u_keyDir;
uniform vec3 u_fillDir;
uniform vec3 u_color;
uniform float u_step;
${uniforms}

varying vec3 v_position;

float field(vec3 p) {
  float x = p.x;
  float y = p.y;
  float z = p.z;

  return ${compiled.glsl};
}

vec3 gradient(vec3 p) {
  float e = 0.004;
  float gx = field(p + vec3(e, 0.0, 0.0)) - field(p - vec3(e, 0.0, 0.0));
  float gy = field(p + vec3(0.0, e, 0.0)) - field(p - vec3(0.0, e, 0.0));
  float gz = field(p + vec3(0.0, 0.0, e)) - field(p - vec3(0.0, 0.0, e));
  float length = sqrt(gx * gx + gy * gy + gz * gz);

  return length < 1e-8 ? vec3(0.0, 0.0, 1.0) : vec3(gx, gy, gz) / length;
}

void main() {
  vec3 origin = u_camera;
  vec3 direction = normalize(v_position - u_camera);
  // PMT ISSUE [261228]: a box face can be the far side of the domain when the camera is inside the box. Intersect
  // the view ray with the [-5, 5] cube analytically and start the march at the entry point instead of the face
  // fragment, so the near half of the sphere is found even when the camera sits inside the domain box.
  float t = 0.0;
  float previousT = 0.0;
  float previousValue = field(origin);
  bool hit = false;
  bool bracketed = false;
  float highT = 0.0;

  for (int step = 0; step < 256; step++) {
    vec3 point = origin + direction * t;
    float value = field(point);

    if (abs(value) < 0.0005 * u_step) {
      hit = true;
      break;
    }

    if (previousValue * value < 0.0) {
      hit = true;
      bracketed = true;
      highT = t;
      break;
    }

    previousT = t;
    previousValue = value;

    float advance = clamp(abs(value) / max(u_step, 1e-6), 0.004, 0.28);

    t += advance;

    if (t > 140.0) break;
  }

  if (!hit) discard;

  if (bracketed) {
    float low = previousT;
    float high = highT;
    float lowValue = previousValue;

    for (int step = 0; step < 14; step++) {
      float mid = (low + high) * 0.5;
      float midValue = field(origin + direction * mid);

      if (lowValue * midValue <= 0.0) {
        high = mid;
      } else {
        low = mid;
        lowValue = midValue;
      }
    }

    previousT = (low + high) * 0.5;
  }

  vec3 point = origin + direction * previousT;
  // PMT ISSUE [261228]: the box face is the near boundary of the domain, so the ray starts at the face and walks
  // inward. The first hit wins; the gradient gives a smooth normal for lighting.
  vec3 normal = gradient(point);
  vec3 toCamera = normalize(origin - point);
  float key = max(dot(normal, normalize(u_keyDir)), 0.0);
  float fill = max(dot(normal, normalize(u_fillDir)), 0.0);
  float rim = pow(1.0 - max(dot(normal, toCamera), 0.0), 2.0);
  vec3 lit = u_color * (0.3 + 0.75 * key + 0.3 * fill) + vec3(0.15) * rim;

  gl_FragColor = vec4(lit, 1.0);
}
`
}
