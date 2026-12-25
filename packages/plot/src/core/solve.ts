// PMT ISSUE [261225]: dragging a variable-driven point needs to invert one coordinate expression for the variable
// that moves it; a bracket + bisection search handles linear and curved expressions without symbolic inversion.
export type SolveInput = {
  readonly evaluate: (value: number) => number
  readonly current: number
  readonly target: number
  readonly min: number
  readonly max: number
}

const SAMPLES = 128

const TOLERANCE = 1e-9

export function solveInRange(input: SolveInput): number | undefined {
  const { evaluate, current, target, min, max } = input

  if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) return undefined

  // PMT ISSUE [261225]: prefer the root closest to the current value when an expression has several crossings.
  const distanceTo = (value: number) => Math.abs(value - (Number.isFinite(current) ? current : value))

  // PMT ISSUE [261225]: non-finite samples mark a domain break instead of a root.
  const errorAt = (value: number) => {
    const result = evaluate(value)

    return Number.isFinite(result) ? result - target : undefined
  }

  const atCurrent = Number.isFinite(current) ? errorAt(current) : undefined

  if (atCurrent !== undefined && Math.abs(atCurrent) < TOLERANCE) return current

  let best: number | undefined
  let bestDistance = Number.POSITIVE_INFINITY
  let bestSample = min
  let bestSampleError = Number.POSITIVE_INFINITY

  const consider = (candidate: number | undefined) => {
    if (candidate === undefined) return
    const distance = distanceTo(candidate)

    if (distance < bestDistance) {
      best = candidate
      bestDistance = distance
    }
  }

  let previousValue = min
  let previousError = errorAt(min)

  for (let index = 0; index <= SAMPLES; index++) {
    const value = index === 0 ? min : min + ((max - min) * index) / SAMPLES
    const error = index === 0 ? previousError : errorAt(value)

    if (error !== undefined) {
      const magnitude = Math.abs(error)

      if (magnitude < bestSampleError) {
        bestSample = value
        bestSampleError = magnitude
      }

      if (magnitude < TOLERANCE) consider(value)

      if (previousError !== undefined && previousError * error < 0) {
        consider(bisect(evaluate, target, previousValue, value, previousError, error))
      }
    }

    previousValue = value
    previousError = error
  }

  if (best !== undefined) return best

  // PMT ISSUE [261225]: no finite sample means the expression is undefined across the whole range.
  if (bestSampleError === Number.POSITIVE_INFINITY) return undefined

  // A target met without a sign change (a tangent touch) is found by minimizing the error near the best sample.
  const step = (max - min) / SAMPLES

  // PMT ISSUE [261225]: refine around the closest sample with a golden-section search.
  const refined = minimize(
    evaluate,
    target,
    Math.max(min, bestSample - step),
    Math.min(max, bestSample + step),
  )

  if (refined === undefined) return undefined
  const tolerance = 1e-6 * Math.max(1, Math.abs(target))

  return Math.abs(refined.error) <= tolerance ? refined.value : undefined
}

function bisect(
  evaluate: (value: number) => number,
  target: number,
  low: number,
  high: number,
  lowError: number,
  highError: number,
): number | undefined {
  let left = low
  let right = high
  let leftValue = lowError
  let rightValue = highError

  for (let iteration = 0; iteration < 80; iteration++) {
    const middle = (left + right) / 2
    const value = evaluate(middle)

    if (!Number.isFinite(value)) return undefined
    const error = value - target

    if (Math.abs(error) < 1e-10 || right - left < 1e-12) return middle

    if (leftValue * error <= 0) {
      right = middle
      rightValue = error
    } else {
      left = middle
      leftValue = error
    }
  }

  return rightValue !== undefined ? (left + right) / 2 : undefined
}

function minimize(
  evaluate: (value: number) => number,
  target: number,
  low: number,
  high: number,
): { readonly value: number; readonly error: number } | undefined {
  const ratio = (Math.sqrt(5) - 1) / 2

  // PMT ISSUE [261225]: undefined samples count as the worst error so minimization avoids domain breaks.
  const magnitudeAt = (value: number) => {
    const result = evaluate(value)

    return Number.isFinite(result) ? Math.abs(result - target) : Number.POSITIVE_INFINITY
  }

  let left = low
  let right = high
  let innerLeft = right - ratio * (right - left)
  let innerRight = left + ratio * (right - left)
  let leftMagnitude = magnitudeAt(innerLeft)
  let rightMagnitude = magnitudeAt(innerRight)

  for (let iteration = 0; iteration < 96; iteration++) {
    if (leftMagnitude < rightMagnitude) {
      right = innerRight
      innerRight = innerLeft
      rightMagnitude = leftMagnitude
      innerLeft = right - ratio * (right - left)
      leftMagnitude = magnitudeAt(innerLeft)
    } else {
      left = innerLeft
      innerLeft = innerRight
      leftMagnitude = rightMagnitude
      innerRight = left + ratio * (right - left)
      rightMagnitude = magnitudeAt(innerRight)
    }
  }

  const value = (left + right) / 2
  const result = evaluate(value)

  return Number.isFinite(result) ? { value, error: result - target } : undefined
}
