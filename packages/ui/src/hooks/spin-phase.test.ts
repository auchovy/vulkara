import { expect, test } from "bun:test"
import { pinSpinPhase } from "./spin-phase"

test("pins only running infinite loops to the timeline origin", () => {
  const animation = (iterations: number, startTime: number | null, playState: AnimationPlayState = "running") => ({
    startTime,
    playState,
    effect: { getTiming: () => ({ iterations }) },
  })

  const loops = [animation(Infinity, 1234), animation(Infinity, 87)]
  const fade = animation(1, 1234)
  // A loop hidden by its state holds at its current time; setting a start time would resume it and drop the pause.
  const paused = animation(Infinity, null, "paused")

  pinSpinPhase({ getAnimations: () => [...loops, fade, paused] })

  expect(loops.map((loop) => loop.startTime)).toEqual([0, 0])
  expect(fade.startTime).toBe(1234)
  expect(paused.startTime).toBe(null)
})
