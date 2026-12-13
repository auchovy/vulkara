package ai.vulkara.distribution.fleet;

import java.time.Instant;

/** One machine that talks to this store. The fleet token is shared, so the id is a claim, not a login. */
public record FleetMachine(String id, String name, String version, String platform, Instant lastSeen) {}
