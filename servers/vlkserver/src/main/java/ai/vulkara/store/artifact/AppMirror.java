package ai.vulkara.store.artifact;

import java.time.Instant;

/**
 * One download address for an installer. The package itself stays on whichever host the address points at, so the
 * store only holds the label and the URL the download page shows.
 */
public record AppMirror(
    String id,
    String channel,
    String platform,
    String version,
    String name,
    String url,
    boolean published,
    Instant createdAt) {}
