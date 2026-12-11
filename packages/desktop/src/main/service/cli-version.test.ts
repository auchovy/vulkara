import { describe, expect, test } from "bun:test"
import { heldServicePid, keptStages, serviceVersion, stageMatches, shouldRetryEnsure } from "./cli-version"

describe("cli-version", () => {
  test.each([
    { channel: "beta" as const, isolated: false, mode: "initial" as const, version: "0.0.0-beta-2", expected: undefined },
    { channel: "beta" as const, isolated: true, mode: "initial" as const, version: "0.0.0-beta-2", expected: "0.0.0-beta-2" },
    { channel: "prod" as const, isolated: false, mode: "initial" as const, version: "2.0.32", expected: "2.0.32" },
  ])("serviceVersion($channel, isolated=$isolated) -> $expected", (input) => {
    expect(serviceVersion(input)).toBe(input.expected)
  })

  test.each([
    { bundled: "0.0.0-beta-2", running: "0.0.0-beta-1", expected: ["0.0.0-beta-2-arm64", "0.0.0-beta-1-arm64"] },
    { bundled: "0.0.0-beta-2", running: "0.0.0-beta-2", expected: ["0.0.0-beta-2-arm64"] },
    { bundled: "2.0.32", running: undefined, expected: ["2.0.32-arm64"] },
  ])("keptStages($bundled, $running)", (input) => {
    expect(keptStages(input.bundled, input.running, "arm64")).toEqual(input.expected)
  })

  test.each([
    { staged: "242630608:1765000000000", identity: "242630608:1765000000000", expected: true },
    // A rebuild of the same version leaves the stage name identical, so the identity has to reject the old copy.
    { staged: "242630608:1765000000000", identity: "232631040:1765000100000", expected: false },
    { staged: "", identity: "232631040:1765000100000", expected: false },
    { staged: "", identity: "", expected: false },
  ])("stageMatches($staged, $identity) -> $expected", (input) => {
    expect(stageMatches(input.staged, input.identity)).toBe(input.expected)
  })

  test.each([
    { version: undefined, message: "Background service failed to start", expected: true },
    { version: undefined, message: "Timed out waiting for the background service to start", expected: true },
    {
      version: undefined,
      message:
        "Timed out waiting for the background service to start\nA server already holds this environment; another process is serving C:\\data\\vulkara-local.db.",
      expected: true,
    },    {
      version: undefined,
      message: "Background service uses an incompatible health protocol. Update this client or explicitly restart the service.",
      expected: false,
    },
    { version: "2.0.32", message: "Background service failed to start", expected: false },
  ])("shouldRetryEnsure($version, $message) -> $expected", (input) => {
    expect(shouldRetryEnsure(input.version, input.message)).toBe(input.expected)
  })

  test.each([
    {
      message:
        "Managed service port 13420 on 127.0.0.1 is already in use by PID 15560 (/Users/ekko/Library/Application Support/changhong.vulkara.desktop/cli/3.6.0-x64/vulkara-cli serve --service).",
      expected: 15560,
    },
    {
      message:
        "Managed service port 3084 on 0.0.0.0 is already in use by PID 812 (C:\\Program Files\\nodejs\\bun.exe run --cwd C:\\src\\packages\\cli src/index.ts serve --service).",
      expected: 812,
    },
    {
      message: "Managed service port 13420 on 127.0.0.1 is already in use by PID 9000 (/usr/bin/python3 serve).",
      expected: undefined,
    },
    {
      message:
        "A server already holds this environment; another process is serving C:\\data\\vulkara-local.db.\nManaged service port 3084 on 0.0.0.0 is already in use by PID 4242 (/opt/vulkara-cli serve --service).",
      expected: 4242,
    },
    { message: "Managed service port 13420 on 127.0.0.1 is already in use by another process.", expected: undefined },
    {
      message:
        "A server already holds this environment; another process is serving C:\\data\\vulkara.db.\nAnother vulkara server is already running for this environment (database C:\\data\\vulkara.db, pid 5151, started 2026-12-11T01:00:00.000Z). Only one server may run per environment.",
      expected: 5151,
    },
    { message: "Timed out waiting for the background service to start", expected: undefined },
  ])("heldServicePid($message) -> $expected", (input) => {
    expect(heldServicePid(input.message)).toBe(input.expected)
  })
})
