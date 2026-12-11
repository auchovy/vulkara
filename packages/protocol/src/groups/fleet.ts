import { Session } from "@vulkara/schema/session"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiSchema, OpenApi } from "effect/http-api"
import { InvalidRequestError, ServiceUnavailableError, SessionNotFoundError } from "../errors.js"

const EXPERIMENTAL = "Experimental: may change without notice."

/** A machine the distribution service knows about; `online` follows its heartbeat window. */
export const FleetMachine = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  platform: Schema.String,
  version: Schema.String,
  lastSeen: Schema.String,
  online: Schema.Boolean,
}).annotate({ identifier: "Fleet.Machine" })
export interface FleetMachine extends Schema.Schema.Type<typeof FleetMachine> {}

const FleetPeer = Schema.Struct({ id: Schema.String, name: Schema.String })

/** A share this machine sent but has not seen a terminal result for. */
export const FleetOutgoing = Schema.Struct({
  id: Schema.String,
  target: FleetPeer,
  sessionID: Session.ID,
  title: Schema.String,
  status: Schema.Literals(["pending", "imported", "failed"]),
  error: Schema.String.pipe(Schema.optional),
}).annotate({ identifier: "Fleet.Outgoing" })
export interface FleetOutgoing extends Schema.Schema.Type<typeof FleetOutgoing> {}

/** A share another machine sent here and the local import has not finished reporting. */
export const FleetIncoming = Schema.Struct({
  id: Schema.String,
  source: FleetPeer,
  sessionID: Session.ID,
  title: Schema.String,
  createdAt: Schema.String,
}).annotate({ identifier: "Fleet.Incoming" })
export interface FleetIncoming extends Schema.Schema.Type<typeof FleetIncoming> {}

export const FleetStatus = Schema.Struct({
  machine: Schema.Struct({ id: Schema.String, name: Schema.String, platform: Schema.String, version: Schema.String }),
  /** False when the distribution service was unreachable for the last heartbeat; the other arrays are then stale. */
  reachable: Schema.Boolean,
  machines: Schema.Array(FleetMachine),
  incoming: Schema.Array(FleetIncoming),
  outgoing: Schema.Array(FleetOutgoing),
}).annotate({ identifier: "Fleet.Status" })
export interface FleetStatus extends Schema.Schema.Type<typeof FleetStatus> {}

const annotations = (identifier: string, summary: string, description: string) =>
  OpenApi.annotations({
    identifier: `experimental.fleet.${identifier}`,
    summary,
    description: `${description} ${EXPERIMENTAL}`,
    transform: (operation) => ({ ...operation, tags: ["experimental"] }),
  })

/** Lives in the `server.experimental` group (see `groups/experimental.ts`). */
export const FleetEndpoints = [
  HttpApiEndpoint.get("fleet.status", "/api/experimental/fleet/status", {
    success: Schema.Struct({ data: FleetStatus }),
  }).annotateMerge(
    annotations(
      "status",
      "Read fleet status",
      "List the registered machines and the shares moving between them, as of the last heartbeat.",
    ),
  ),
  HttpApiEndpoint.post("fleet.setEnabled", "/api/experimental/fleet/enabled", {
    payload: Schema.Struct({ enabled: Schema.Boolean }),
    success: HttpApiSchema.NoContent,
  }).annotateMerge(
    annotations(
      "setEnabled",
      "Enable or disable fleet membership",
      "Start or stop registration and heartbeats for this server. The desktop app applies its cross-device switch here.",
    ),
  ),
  HttpApiEndpoint.post("fleet.share", "/api/experimental/fleet/share", {
    payload: Schema.Struct({
      sessionID: Session.ID,
      target: Schema.String.annotate({ description: "Machine ID of the destination." }),
    }),
    success: Schema.Struct({ data: Schema.Struct({ id: Schema.String }) }),
    error: [InvalidRequestError, SessionNotFoundError, ServiceUnavailableError],
  }).annotateMerge(
    annotations(
      "share",
      "Share session",
      "Send a session, and the ancestors an importer needs, to another registered machine. The destination imports it, keeps its own location, and compacts it once.",
    ),
  ),
]
