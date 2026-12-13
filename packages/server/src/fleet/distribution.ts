export * as Distribution from "./distribution.js"

import { Session } from "@vulkara/schema/session"
import { Effect, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"

/**
 * The distribution service's short-lived relay. A share lives as one JSON file on the distribution service for at most a day; the
 * service never interprets the transcript, it only hands it to the destination machine and forgets it once reported.
 */

/** Baked in so a fresh install joins the fleet with no setup. The fleet is single-owner; see the distribution service token. */
export const DISTRIBUTION_URL = "https://distribution.tianhan.cc"
export const TOKEN = "885fae58f960315478fe9aec75c1a421"

const TIMEOUT = "30 seconds"

const Peer = Schema.Struct({ id: Schema.String, name: Schema.String })

const Machine = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  // Registration only requires a name; machines added by hand or by an older client may not report the rest.
  version: Schema.String.pipe(Schema.optional),
  platform: Schema.String.pipe(Schema.optional),
  lastSeen: Schema.String,
})
export interface Machine extends Schema.Schema.Type<typeof Machine> {}

const Incoming = Schema.Struct({
  id: Schema.String,
  source: Peer,
  sessionID: Session.ID,
  title: Schema.String,
  createdAt: Schema.String,
})
export interface Incoming extends Schema.Schema.Type<typeof Incoming> {}

const Outgoing = Schema.Struct({
  id: Schema.String,
  target: Peer,
  sessionID: Session.ID,
  title: Schema.String,
  status: Schema.Literals(["pending", "imported", "failed"]),
  error: Schema.String.pipe(Schema.optional),
})
export interface Outgoing extends Schema.Schema.Type<typeof Outgoing> {}

export const Heartbeat = Schema.Struct({
  machines: Schema.Array(Machine),
  incoming: Schema.Array(Incoming),
  outgoing: Schema.Array(Outgoing),
})
export interface Heartbeat extends Schema.Schema.Type<typeof Heartbeat> {}

const Share = Schema.Struct({
  id: Schema.String,
  status: Schema.Literals(["pending", "imported", "failed"]),
  sessionID: Session.ID.pipe(Schema.optional),
  sessions: Schema.Array(Schema.Json).pipe(Schema.optional),
  error: Schema.String.pipe(Schema.optional),
})
export interface Share extends Schema.Schema.Type<typeof Share> {}

export interface Registration {
  readonly name: string
  readonly version: string
  readonly platform: string
}

export interface Result {
  readonly status: "imported" | "failed"
  readonly sessionID?: string
  readonly error?: string
}

export type Distribution = ReturnType<typeof make>

export const make = (http: HttpClient.HttpClient) => {
  const client: HttpClient.HttpClient = HttpClient.filterStatusOk(http)

  const request = (method: "GET" | "PUT" | "POST", machineID: string, path: string, body?: unknown) => {
    const url = new URL(path, DISTRIBUTION_URL)
    const base =
      method === "GET"
        ? HttpClientRequest.get(url)
        : method === "PUT"
          ? HttpClientRequest.put(url)
          : HttpClientRequest.post(url)
    return base.pipe(
      HttpClientRequest.setHeader("authorization", `Bearer ${TOKEN}`),
      HttpClientRequest.setHeader("x-vulkara-machine", machineID),
      HttpClientRequest.acceptJson,
      body === undefined ? (self) => self : HttpClientRequest.bodyJsonUnsafe(body),
    )
  }

  const execute = <A>(
    method: "GET" | "PUT" | "POST",
    machineID: string,
    path: string,
    schema: Schema.Codec<A, unknown, never>,
    body?: unknown,
  ): Effect.Effect<A, Error> =>
    client.execute(request(method, machineID, path, body)).pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
      Effect.timeout(TIMEOUT),
      Effect.mapError((cause) => new Error(`distribution request failed: ${method} ${path}`, { cause })),
    )

  const send = (
    method: "GET" | "PUT" | "POST",
    machineID: string,
    path: string,
    body?: unknown,
  ): Effect.Effect<void, Error> =>
    client.execute(request(method, machineID, path, body)).pipe(
      Effect.asVoid,
      Effect.timeout(TIMEOUT),
      Effect.mapError((cause) => new Error(`distribution request failed: ${method} ${path}`, { cause })),
    )

  return {
    register: (machineID: string, registration: Registration) =>
      send("PUT", machineID, `/api/v1/fleet/machines/${machineID}`, registration),
    heartbeat: (machineID: string) =>
      execute("POST", machineID, `/api/v1/fleet/machines/${machineID}/heartbeat`, Heartbeat),
    createShare: (
      machineID: string,
      input: {
        readonly id: string
        readonly target: string
        readonly sessionID: string
        readonly title: string
        readonly sessions: ReadonlyArray<unknown>
      },
    ) => execute("POST", machineID, "/api/v1/fleet/shares", Schema.Struct({ id: Schema.String }), input),
    getShare: (machineID: string, id: string) => execute("GET", machineID, `/api/v1/fleet/shares/${id}`, Share),
    reportResult: (machineID: string, id: string, result: Result) =>
      send("POST", machineID, `/api/v1/fleet/shares/${id}/result`, result),
  }
}
