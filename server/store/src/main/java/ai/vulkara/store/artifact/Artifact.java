package ai.vulkara.store.artifact;

import java.time.Instant;

/**
 * One published file. A plugin version, a skill version and an app build file each get a row; the row is the index
 * entry, the bytes live under {@code store.data-dir/files}.
 */
public record Artifact(
    String id,
    Kind kind,
    String artifactId,
    String version,
    String channel,
    String platform,
    String name,
    String fileName,
    String storagePath,
    String sha256,
    long size,
    String metadata,
    boolean published,
    Instant createdAt) {

  public enum Kind {
    plugin,
    skill,
    app
  }
}
