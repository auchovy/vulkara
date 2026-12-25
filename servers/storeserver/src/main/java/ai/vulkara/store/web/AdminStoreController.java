package ai.vulkara.store.web;

import ai.vulkara.store.StoreProperties;
import ai.vulkara.store.artifact.Artifact;
import ai.vulkara.store.artifact.ArtifactRepository;
import ai.vulkara.store.artifact.ChunkedUploads;
import ai.vulkara.store.artifact.DownloadStats;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * The admin console's live view: active transfers, download counters and the limits this process actually runs with.
 * Behind the same admin token as the write surface, because the data directory and token presence are operator facts.
 */
@RestController
@RequestMapping("/api/admin")
public class AdminStoreController {

  private final StoreProperties properties;
  private final ArtifactRepository artifacts;
  private final DownloadStats downloads;
  private final Transfers activeDownloads;
  private final ChunkedUploads uploads;
  private final int threadsMax;
  private final int maxConnections;

  public AdminStoreController(
      StoreProperties properties,
      ArtifactRepository artifacts,
      DownloadStats downloads,
      Transfers activeDownloads,
      ChunkedUploads uploads,
      @Value("${server.tomcat.threads.max:200}") int threadsMax,
      @Value("${server.tomcat.max-connections:8192}") int maxConnections) {
    this.properties = properties;
    this.artifacts = artifacts;
    this.downloads = downloads;
    this.activeDownloads = activeDownloads;
    this.uploads = uploads;
    this.threadsMax = threadsMax;
    this.maxConnections = maxConnections;
  }

  @GetMapping("/transfers")
  public Map<String, Object> transfers() {
    return Map.of("downloads", activeDownloads.snapshot(), "uploads", uploads.list());
  }

  @GetMapping("/stats")
  public Stats stats() {
    var items = downloads.list();
    return new Stats(
        items,
        items.stream().mapToLong(DownloadStats.Stat::requests).sum(),
        items.stream().mapToLong(DownloadStats.Stat::bytes).sum());
  }

  @GetMapping("/system")
  public SystemView system() {
    var root = Path.of(properties.dataDir()).toAbsolutePath().normalize();
    var all = artifacts.listAll();
    return new SystemView(
        properties.version(),
        properties.publicUrl() == null ? "" : properties.publicUrl(),
        root.toString(),
        threadsMax,
        maxConnections,
        new UploadPolicy(
            ChunkedUploads.MULTIPART_THRESHOLD_BYTES,
            ChunkedUploads.RECOMMENDED_CHUNK_BYTES,
            ChunkedUploads.MIN_CHUNK_BYTES,
            ChunkedUploads.MAX_CHUNK_BYTES,
            ChunkedUploads.RECOMMENDED_CONCURRENCY,
            ChunkedUploads.MAX_BYTES),
        new Storage(
            directoryBytes(root),
            diskTotal(root),
            diskUsable(root),
            all.stream().mapToLong(Artifact::size).sum(),
            all.size()),
        activeDownloads.snapshot().size(),
        uploads.list().size(),
        new Credentials(hasText(properties.downloadToken()), hasText(properties.fleetToken())),
        Instant.now());
  }

  public record Stats(List<DownloadStats.Stat> items, long requests, long bytes) {}

  public record UploadPolicy(
      long multipartThresholdBytes,
      int chunkBytes,
      int minChunkBytes,
      int maxChunkBytes,
      int concurrency,
      long maxFileBytes) {}

  public record Storage(
      long dataDirBytes,
      long diskTotalBytes,
      long diskUsableBytes,
      long artifactBytes,
      int artifactCount) {}

  public record Credentials(boolean downloadToken, boolean fleetToken) {}

  public record SystemView(
      String version,
      String publicUrl,
      String dataDir,
      int threadsMax,
      int maxConnections,
      UploadPolicy upload,
      Storage storage,
      int activeDownloads,
      int activeUploads,
      Credentials credentials,
      Instant time) {}

  private static boolean hasText(String value) {
    return value != null && !value.isBlank();
  }

  private static long directoryBytes(Path root) {
    try (var stream = Files.walk(root)) {
      return stream
          .filter(Files::isRegularFile)
          .mapToLong(
              path -> {
                try {
                  return Files.size(path);
                } catch (IOException e) {
                  return 0;
                }
              })
          .sum();
    } catch (IOException e) {
      return 0;
    }
  }

  private static long diskTotal(Path root) {
    try {
      return Files.getFileStore(root).getTotalSpace();
    } catch (IOException e) {
      return 0;
    }
  }

  private static long diskUsable(Path root) {
    try {
      return Files.getFileStore(root).getUsableSpace();
    } catch (IOException e) {
      return 0;
    }
  }
}
