package ai.vulkara.distribution.bundle;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.BufferedInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;
import org.apache.commons.compress.archivers.ArchiveEntry;
import org.apache.commons.compress.archivers.tar.TarArchiveInputStream;
import org.apache.commons.compress.compressors.gzip.GzipCompressorInputStream;

/**
 * Reads the manifest of a `.vix` bundle. The format is a gzipped ustar tar whose entries are sorted and carry a zero
 * mtime, so the same build always produces the same bytes; the installer relies on that when it verifies checksums.
 */
public record VixPackage(
    String id, String version, String name, String raw, Map<String, String> checksums) {

  private static final ObjectMapper JSON = new ObjectMapper();

  /** A README above this size is treated as absent; it is read into memory to be served as text. */
  private static final long MAX_ENTRY_BYTES = 1024L * 1024L;

  public static VixPackage read(Path file) {
    try (var input = new GzipCompressorInputStream(new BufferedInputStream(Files.newInputStream(file)));
        var tar = new TarArchiveInputStream(input)) {
      ArchiveEntry entry;
      while ((entry = tar.getNextEntry()) != null) {
        if (entry.isDirectory() || !entry.getName().equals("METAINF")) {
          continue;
        }
        return parse(tar.readAllBytes());
      }
    } catch (IOException e) {
      throw new PackageException("cannot read .vix: " + e.getMessage());
    }
    throw new PackageException(".vix has no METAINF");
  }

  /** Every file the manifest lists must match its checksum before the bundle is published. */
  public static void verify(Path file, VixPackage pkg) {
    if (pkg.checksums().isEmpty()) {
      return;
    }
    try (var input = new GzipCompressorInputStream(new BufferedInputStream(Files.newInputStream(file)));
        var tar = new TarArchiveInputStream(input)) {
      ArchiveEntry entry;
      while ((entry = tar.getNextEntry()) != null) {
        if (entry.isDirectory()) {
          continue;
        }
        var expected = pkg.checksums().get(entry.getName());
        if (expected == null) {
          continue;
        }
        if (!Digests.sha256(tar).equals(expected)) {
          throw new PackageException(".vix is damaged: " + entry.getName() + " does not match its checksum");
        }
      }
    } catch (IOException e) {
      throw new PackageException("cannot verify .vix: " + e.getMessage());
    }
  }

  /** The newest file with this name, read out of the archive itself: no copy is kept on the side. */
  public static Optional<byte[]> readEntry(Path file, String name) {
    if (!Files.isReadable(file)) {
      return Optional.empty();
    }
    try (var input = new GzipCompressorInputStream(new BufferedInputStream(Files.newInputStream(file)));
        var tar = new TarArchiveInputStream(input)) {
      ArchiveEntry entry;
      while ((entry = tar.getNextEntry()) != null) {
        if (entry.isDirectory() || !entry.getName().equals(name)) {
          continue;
        }
        // A README is read into memory to be served; one that is megabytes long is not a README.
        if (entry.getSize() > MAX_ENTRY_BYTES) {
          return Optional.empty();
        }
        return Optional.of(tar.readAllBytes());
      }
    } catch (IOException e) {
      throw new PackageException("cannot read .vix: " + e.getMessage());
    }
    return Optional.empty();
  }

  private static VixPackage parse(byte[] bytes) {
    JsonNode root;
    try {
      root = JSON.readTree(bytes);
    } catch (IOException e) {
      throw new PackageException(".vix METAINF is not valid JSON");
    }

    var id = text(root, "id");
    var version = text(root, "version");

    if (id == null || version == null) {
      throw new PackageException(".vix METAINF must declare id and version");
    }

    var display = root.path("display");
    var name = display.path("name").asText(id);
    var checksums = new LinkedHashMap<String, String>();

    for (var file : root.path("files")) {
      var path = file.path("path").asText("");
      var sha256 = file.path("sha256").asText("");
      if (!path.isEmpty() && !sha256.isEmpty()) {
        checksums.put(path, sha256);
      }
    }

    return new VixPackage(id, version, name, new String(bytes, StandardCharsets.UTF_8), checksums);
  }

  private static String text(JsonNode root, String field) {
    var node = root.get(field);
    return node != null && node.isTextual() && !node.asText().isBlank() ? node.asText() : null;
  }
}
