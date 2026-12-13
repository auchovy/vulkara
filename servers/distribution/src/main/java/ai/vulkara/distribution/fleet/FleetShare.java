package ai.vulkara.distribution.fleet;

import java.time.Instant;

/**
 * One session package on its way from one machine to another. The body never lives here: this row is the index a
 * heartbeat reads, and the sessions sit in a file until the target reports a result.
 */
public record FleetShare(
    String id,
    String sourceId,
    String targetId,
    String sessionId,
    String title,
    String status,
    String error,
    Instant createdAt,
    Instant updatedAt) {

  public static final String PENDING = "pending";
}
