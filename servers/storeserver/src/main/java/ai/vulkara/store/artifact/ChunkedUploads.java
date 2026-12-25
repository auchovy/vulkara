package ai.vulkara.store.artifact;

import ai.vulkara.store.StoreProperties;
import ai.vulkara.store.bundle.PackageException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.PostConstruct;
import java.io.IOException;
import java.io.InputStream;
import java.nio.channels.FileChannel;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.time.Duration;
import java.time.Instant;
import java.util.Comparator;
import java.util.List;
import java.util.NoSuchElementException;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.IntStream;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.util.FileSystemUtils;
import org.springframework.web.server.ResponseStatusException;

/**
 * A large upload cut into fixed-size chunks, so one file can be carried over several connections at once and a
 * dropped connection costs only the chunks still in flight.
 *
 * <p>A session is a directory of numbered part files and the metadata beside them; that is all the state there is, so
 * a client that comes back after a lost connection asks the session what it already has and sends the rest. Nothing
 * is assembled before every chunk is present, and the assembled file then goes through the same validation as a
 * single-request upload — a chunk can arrive but the package still has to prove itself.
 */
@Service
public class ChunkedUploads {

  /** The ceiling the multipart form is held to; one byte of headroom is not worth a second limit. */
  public static final long MAX_BYTES = 1024L * 1024 * 1024;

  public static final int MIN_CHUNK_BYTES = 1024 * 1024;
  public static final int MAX_CHUNK_BYTES = 64 * 1024 * 1024;

  /**
   * The shape the admin page uploads with: below the threshold one multipart request is cheaper than a session, above
   * it 8MiB chunks over four connections keep the server's worker pool busy. Reported by /api/admin/system so the page
   * never has to guess what the server accepts.
   */
  public static final long MULTIPART_THRESHOLD_BYTES = 16L * 1024 * 1024;
  public static final int RECOMMENDED_CHUNK_BYTES = 8 * 1024 * 1024;
  public static final int RECOMMENDED_CONCURRENCY = 4;

  /** 256KB per read keeps a 1GiB chunk from being 130k syscalls. */
  private static final int COPY_BUFFER = 256 * 1024;

  /** A session nobody finished in half a day is not going to be finished; its bytes go back to the disk. */
  private static final Duration TTL = Duration.ofHours(12);

  private static final String META = "session.json";

  private final ArtifactService artifacts;
  private final ObjectMapper json;
  private final Path sessions;
  /** Assembling twice would publish one upload as two artifacts; the winner keeps the session. */
  private final Set<UUID> assembling = ConcurrentHashMap.newKeySet();

  public ChunkedUploads(ArtifactService artifacts, StoreProperties properties, ObjectMapper json) {
    this.artifacts = artifacts;
    this.json = json;
    this.sessions =
        Path.of(properties.dataDir()).toAbsolutePath().normalize().resolve("files/.tmp/uploads");
  }

  @PostConstruct
  void prepare() throws IOException {
    Files.createDirectories(sessions);
    sweep();
  }

  @Scheduled(fixedDelay = 3_600_000)
  public void sweep() {
    if (!Files.isDirectory(sessions)) {
      return;
    }

    var cutoff = Instant.now().minus(TTL);
    try (var directories = Files.list(sessions)) {
      for (var directory : directories.toList()) {
        try {
          if (!Files.isDirectory(directory)
              || Files.getLastModifiedTime(directory).toInstant().isAfter(cutoff)) {
            continue;
          }
          FileSystemUtils.deleteRecursively(directory);
        } catch (IOException ignored) {
          // A session another request is still writing to will be swept on a later pass.
        }
      }
    } catch (IOException ignored) {
      // Failing to sweep only costs disk, and the next hourly pass tries again.
    }
  }

  /**
   * What the client asks to publish. The kind-specific fields are the same names the multipart form uses, and they
   * are checked here rather than after a gigabyte has landed.
   */
  public record Request(
      String kind,
      String fileName,
      long size,
      int chunkSize,
      String id,
      String version,
      String channel,
      String platform) {}

  public record Session(
      UUID id,
      Artifact.Kind kind,
      String fileName,
      long size,
      int chunkSize,
      String artifactId,
      String version,
      String channel,
      String platform) {

    public int chunks() {
      return (int) ((size + chunkSize - 1) / chunkSize);
    }
  }

  public record Started(UUID id, int chunkSize, int chunks, long size) {}

  public record Status(
      UUID id,
      Artifact.Kind kind,
      String fileName,
      long size,
      int chunkSize,
      int chunks,
      List<Integer> received) {}

  public record Progress(UUID id, int chunks, List<Integer> received) {}

  /** One open session as the admin console needs it: what it is uploading and how far it got. */
  public record Summary(
      UUID id,
      Artifact.Kind kind,
      String fileName,
      long size,
      int chunkSize,
      int chunks,
      int received,
      String artifactId,
      String version,
      String channel,
      String platform,
      Instant updatedAt) {}

  public Started create(Request body) {
    var kind = kind(body.kind());
    var fileName = ArtifactService.safeFileName(body.fileName());

    if (body.size() < 1 || body.size() > MAX_BYTES) {
      throw new PackageException("size must be between 1 byte and 1024MB");
    }
    if (body.chunkSize() < MIN_CHUNK_BYTES || body.chunkSize() > MAX_CHUNK_BYTES) {
      throw new PackageException("chunkSize must be between 1MiB and 64MiB");
    }
    checkTarget(kind, fileName, body);

    var session =
        new Session(
            UUID.randomUUID(),
            kind,
            fileName,
            body.size(),
            body.chunkSize(),
            text(body.id()),
            text(body.version()),
            text(body.channel()),
            text(body.platform()));

    try {
      Files.createDirectories(directory(session.id()));
      json.writeValue(metadata(session.id()).toFile(), session);
    } catch (IOException e) {
      throw new PackageException("cannot start an upload session: " + e.getMessage());
    }

    return new Started(session.id(), session.chunkSize(), session.chunks(), session.size());
  }

  public Status status(UUID id) {
    var session = load(id);
    return new Status(
        id,
        session.kind(),
        session.fileName(),
        session.size(),
        session.chunkSize(),
        session.chunks(),
        received(session));
  }

  /** Sessions still open, newest activity first; a client that lost its session id can find it here. */
  public List<Summary> list() {
    if (!Files.isDirectory(sessions)) {
      return List.of();
    }
    try (var directories = Files.list(sessions)) {
      return directories
          .filter(Files::isDirectory)
          .map(this::summary)
          .flatMap(Optional::stream)
          .sorted(Comparator.comparing(Summary::updatedAt).reversed())
          .toList();
    } catch (IOException e) {
      return List.of();
    }
  }

  private Optional<Summary> summary(Path directory) {
    UUID id;
    try {
      id = UUID.fromString(directory.getFileName().toString());
      var metadata = directory.resolve(META);
      if (!Files.isRegularFile(metadata)) {
        return Optional.empty();
      }
      var session = json.readValue(metadata.toFile(), Session.class);
      var updatedAt = Files.getLastModifiedTime(directory).toInstant();
      var received =
          indices(session).filter(index -> Files.isRegularFile(directory.resolve(index + ".part"))).count();
      return Optional.of(
          new Summary(
              id,
              session.kind(),
              session.fileName(),
              session.size(),
              session.chunkSize(),
              session.chunks(),
              (int) received,
              session.artifactId(),
              session.version(),
              session.channel(),
              session.platform(),
              updatedAt));
    } catch (IOException | IllegalArgumentException e) {
      return Optional.empty();
    }
  }

  public Progress writeChunk(UUID id, int index, InputStream body) {
    var session = load(id);
    if (index < 0 || index >= session.chunks()) {
      throw new IllegalArgumentException("chunk index out of range: " + index);
    }

    var expected = chunkLength(session, index);
    var directory = directory(id);

    try {
      // 先写成临时文件再改名：同一个分片重发时，读到的永远是完整的一片，不会是写了一半的那份。
      var staged = Files.createTempFile(directory, "chunk-", ".part");
      try {
        try (body; var out = Files.newOutputStream(staged)) {
          var buffer = new byte[COPY_BUFFER];
          int read;
          while ((read = body.read(buffer)) >= 0) {
            out.write(buffer, 0, read);
          }
        }
        var actual = Files.size(staged);
        if (actual != expected) {
          throw new PackageException(
              "chunk " + index + " is " + actual + " bytes, expected " + expected);
        }
        Files.move(staged, part(id, index), StandardCopyOption.REPLACE_EXISTING);
      } finally {
        Files.deleteIfExists(staged);
      }
    } catch (IOException e) {
      throw new PackageException("cannot store chunk " + index + ": " + e.getMessage());
    }

    return new Progress(id, session.chunks(), received(session));
  }

  public Artifact complete(UUID id) {
    var session = load(id);
    if (!assembling.add(id)) {
      throw new ResponseStatusException(HttpStatus.CONFLICT, "this upload is already being assembled");
    }

    try {
      var missing = missing(session);
      if (!missing.isEmpty()) {
        throw new ResponseStatusException(
            HttpStatus.CONFLICT,
            missing.size() + " chunks are missing, first is " + missing.getFirst());
      }

      var assembled = assemble(session);
      try {
        var artifact = publish(session, assembled);
        discardQuietly(id);
        return artifact;
      } finally {
        Files.deleteIfExists(assembled);
      }
    } catch (IOException e) {
      throw new PackageException("cannot assemble " + session.fileName() + ": " + e.getMessage());
    } finally {
      assembling.remove(id);
    }
  }

  public void discard(UUID id) {
    if (!Files.isDirectory(directory(id))) {
      throw new NoSuchElementException("upload session not found: " + id);
    }
    discardQuietly(id);
  }

  /**
   * Chunks are separate files, so the order they arrive in does not matter; assembling reads them back in index
   * order into one staged file, and the size on disk is the only thing a chunk can be checked against until the
   * package itself is verified.
   */
  private Path assemble(Session session) throws IOException {
    var assembled = artifacts.stagingFile(".upload");
    try (var out = FileChannel.open(assembled, StandardOpenOption.WRITE)) {
      for (var index = 0; index < session.chunks(); index++) {
        try (var in = FileChannel.open(part(session.id(), index), StandardOpenOption.READ)) {
          var position = 0L;
          while (position < in.size()) {
            position += in.transferTo(position, in.size() - position, out);
          }
        }
      }
    }

    var size = Files.size(assembled);
    if (size != session.size()) {
      Files.deleteIfExists(assembled);
      throw new PackageException("assembled " + size + " bytes, expected " + session.size());
    }
    return assembled;
  }

  private Artifact publish(Session session, Path assembled) {
    return switch (session.kind()) {
      case plugin -> artifacts.storePlugin(assembled, session.fileName());
      case skill -> artifacts.storeSkill(session.artifactId(), session.version(), assembled);
      case app ->
          artifacts.storeApp(
              session.channel(), session.platform(), session.version(), assembled, session.fileName());
    };
  }

  private void checkTarget(Artifact.Kind kind, String fileName, Request body) {
    switch (kind) {
      case plugin -> {
        if (!fileName.endsWith(".vkx")) {
          throw new PackageException("plugin bundles must end with .vkx");
        }
      }
      case skill -> {
        ArtifactService.segment(ArtifactService.requireText(body.id(), "skill id"), "skill id");
        ArtifactService.segment(
            ArtifactService.requireText(body.version(), "skill version"), "skill version");
      }
      case app -> {
        ArtifactService.segment(ArtifactService.requireText(body.channel(), "channel"), "channel");
        if (body.platform() != null && !body.platform().isBlank()) {
          AppPlatform.parse(body.platform());
        }
      }
    }
  }

  private List<Integer> received(Session session) {
    return indices(session)
        .filter(index -> Files.isRegularFile(part(session.id(), index)))
        .boxed()
        .toList();
  }

  private List<Integer> missing(Session session) {
    return indices(session)
        .filter(index -> !Files.isRegularFile(part(session.id(), index)))
        .boxed()
        .toList();
  }

  private static IntStream indices(Session session) {
    return IntStream.range(0, session.chunks());
  }

  /** The last chunk is whatever is left over; every other chunk must be exactly the session's size. */
  private static long chunkLength(Session session, int index) {
    return Math.min(session.chunkSize(), session.size() - (long) index * session.chunkSize());
  }

  private Session load(UUID id) {
    var metadata = metadata(id);
    if (!Files.isRegularFile(metadata)) {
      throw new NoSuchElementException("upload session not found: " + id);
    }

    try {
      return json.readValue(metadata.toFile(), Session.class);
    } catch (IOException e) {
      throw new PackageException("cannot read upload session " + id + ": " + e.getMessage());
    }
  }

  private Path directory(UUID id) {
    return sessions.resolve(id.toString());
  }

  private Path metadata(UUID id) {
    return directory(id).resolve(META);
  }

  private Path part(UUID id, int index) {
    return directory(id).resolve(index + ".part");
  }

  private void discardQuietly(UUID id) {
    try {
      FileSystemUtils.deleteRecursively(directory(id));
    } catch (IOException ignored) {
      // The artifact is already published; a leftover part file cannot make it unreadable.
    }
  }

  private static Artifact.Kind kind(String value) {
    try {
      return Artifact.Kind.valueOf(value);
    } catch (IllegalArgumentException | NullPointerException e) {
      throw new PackageException("kind must be plugin, skill or app");
    }
  }

  private static String text(String value) {
    return value == null ? "" : value.strip();
  }
}
