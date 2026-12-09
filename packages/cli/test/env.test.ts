import { expect, test } from "bun:test"
import { Env } from "../src/env"

test("session environment omits server credentials", () => {
  const previousPassword = process.env.VULKARA_PASSWORD
  const previousLegacyPassword = process.env.VULKARA_SERVER_PASSWORD
  const previousValue = process.env.VULKARA_SESSION_ENV_TEST
  process.env.VULKARA_PASSWORD = "password"
  process.env.VULKARA_SERVER_PASSWORD = "legacy"
  process.env.VULKARA_SESSION_ENV_TEST = "included"

  const environment = Env.session()

  if (previousPassword === undefined) delete process.env.VULKARA_PASSWORD
  else process.env.VULKARA_PASSWORD = previousPassword
  if (previousLegacyPassword === undefined) delete process.env.VULKARA_SERVER_PASSWORD
  else process.env.VULKARA_SERVER_PASSWORD = previousLegacyPassword
  if (previousValue === undefined) delete process.env.VULKARA_SESSION_ENV_TEST
  else process.env.VULKARA_SESSION_ENV_TEST = previousValue

  expect(environment.VULKARA_PASSWORD).toBeUndefined()
  expect(environment.VULKARA_SERVER_PASSWORD).toBeUndefined()
  expect(environment.VULKARA_SESSION_ENV_TEST).toBe("included")
})
