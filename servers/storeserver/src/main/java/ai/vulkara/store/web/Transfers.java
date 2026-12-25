package ai.vulkara.store.web;

import ai.vulkara.store.artifact.Artifact;
import ai.vulkara.store.artifact.DownloadStats;
import java.time.Instant;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;
import org.springframework.stereotype.Component;

/**
 * The downloads currently on the wire. Every streaming response body is one entry while it runs, so the admin console
 * can see which files the server's threads are busy with and how far each connection has read. Finished transfers are
 * folded into {@link DownloadStats} and leave the table.
 */
@Component
public class Transfers {

  private final ConcurrentHashMap<String, Active> active = new ConcurrentHashMap<>();
  private final DownloadStats stats;

  public Transfers(DownloadStats stats) {
    this.stats = stats;
  }

  public record Snapshot(
      String id,
      String artifactId,
      Artifact.Kind kind,
      String name,
      String fileName,
      String client,
      long start,
      long end,
      long sent,
      long artifactSize,
      Instant startedAt) {}

  /** One response body. Only {@link Downloads} holds it, advancing the byte count as the socket drains. */
  public static final class Active {
    private final String id = UUID.randomUUID().toString().substring(0, 8);
    private final Artifact artifact;
    private final String client;
    private final long start;
    private final long length;
    private final long artifactSize;
    private final Instant startedAt = Instant.now();
    private final AtomicLong sent = new AtomicLong();

    private Active(
        Artifact artifact, String client, long start, long length, long artifactSize) {
      this.artifact = artifact;
      this.client = client;
      this.start = start;
      this.length = length;
      this.artifactSize = artifactSize;
    }

    public void advance(long bytes) {
      if (bytes > 0) sent.addAndGet(bytes);
    }

    private Snapshot snapshot() {
      return new Snapshot(
          id,
          artifact.artifactId(),
          artifact.kind(),
          artifact.name(),
          artifact.fileName(),
          client,
          start,
          start + length - 1,
          sent.get(),
          artifactSize,
          startedAt);
    }
  }

  public Active begin(
      Artifact artifact, String client, long start, long length, long artifactSize) {
    var transfer = new Active(artifact, client, start, length, artifactSize);
    active.put(transfer.id, transfer);
    return transfer;
  }

  public void finish(Active transfer) {
    if (active.remove(transfer.id) == null) {
      return;
    }
    stats.record(transfer.artifact.id(), transfer.sent.get());
  }

  public List<Snapshot> snapshot() {
    return active.values().stream()
        .map(Active::snapshot)
        .sorted(Comparator.comparing(Snapshot::startedAt))
        .toList();
  }
}
