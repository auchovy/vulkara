// PMT ISSUE [261228]: cover the looping timeline math that drives any parameter slider's animation.
import { describe, expect, test } from "bun:test"
import { advanceTime, TIMELINE_PERIOD_SECONDS, TIMELINE_SPEEDS } from "./timeline"

describe("parameter timeline", () => {
  test("advances proportionally to the period and speed", () => {
    expect(advanceTime(0, 0, 0, Math.PI * 2, 1)).toBe(0)
    expect(advanceTime(0, TIMELINE_PERIOD_SECONDS / 2, 0, Math.PI * 2, 1)).toBeCloseTo(Math.PI, 10)
    expect(advanceTime(0, TIMELINE_PERIOD_SECONDS / 4, 0, Math.PI * 2, 2)).toBeCloseTo(Math.PI, 10)
  })

  test("wraps around the range when playback passes the end", () => {
    expect(advanceTime(6.2, 1, 0, 6.28, 1)).toBeCloseTo(0.705, 5)
    expect(advanceTime(6.28, 0, 0, 6.28, 1)).toBeCloseTo(0, 10)
    expect(advanceTime(6.2, 1, 0, 6.28, TIMELINE_SPEEDS[0])).toBeCloseTo(0.3125, 5)
  })

  test("folds an out-of-range or invalid start into the range", () => {
    expect(advanceTime(-1, 0, 0, 6.28, 1)).toBeCloseTo(5.28, 10)
    expect(advanceTime(Number.NaN, 0, 0, 6.28, 1)).toBeCloseTo(0, 10)
    expect(advanceTime(0, 1, 2, 2, 1)).toBe(2)
  })
})
