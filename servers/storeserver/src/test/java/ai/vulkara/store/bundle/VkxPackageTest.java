package ai.vulkara.store.bundle;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.Map;
import org.apache.commons.compress.archivers.tar.TarArchiveEntry;
import org.apache.commons.compress.archivers.tar.TarArchiveOutputStream;
import org.apache.commons.compress.compressors.gzip.GzipCompressorOutputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class VkxPackageTest {

  @TempDir Path directory;

  @Test
  void readsTheManifestAndVerifiesEveryListedFile() throws IOException {
    var script = "console.log(1)".getBytes(StandardCharsets.UTF_8);
    var manifest = manifest("test.plugin", "1.0.0", "server/main.js", Digests.sha256(script));
    var vkx = write(manifest, script);

    var pkg = VkxPackage.read(vkx);

    assertEquals("test.plugin", pkg.id());
    assertEquals("1.0.0", pkg.version());
    assertEquals("Test plugin", pkg.name());
    VkxPackage.verify(vkx, pkg);
  }

  @Test
  void rejectsABundleWhoseFileDoesNotMatchItsChecksum() throws IOException {
    var script = "console.log(1)".getBytes(StandardCharsets.UTF_8);
    var manifest = manifest("test.plugin", "1.0.0", "server/main.js", "0".repeat(64));
    var vkx = write(manifest, script);

    var pkg = VkxPackage.read(vkx);

    assertThrows(PackageException.class, () -> VkxPackage.verify(vkx, pkg));
  }

  private Path write(byte[] manifest, byte[] script) throws IOException {
    var entries = new LinkedHashMap<String, byte[]>();
    entries.put("METAINF", manifest);
    entries.put("server/main.js", script);

    var vkx = directory.resolve("test.plugin-1.0.0.vkx");
    try (var output = new GzipCompressorOutputStream(Files.newOutputStream(vkx));
        var tar = new TarArchiveOutputStream(output)) {
      for (var entry : entries.entrySet()) {
        var header = new TarArchiveEntry(entry.getKey());
        header.setSize(entry.getValue().length);
        tar.putArchiveEntry(header);
        tar.write(entry.getValue());
        tar.closeArchiveEntry();
      }
      tar.finish();
    }
    return vkx;
  }

  private static byte[] manifest(String id, String version, String path, String sha256) {
    return """
        {
          "apiVersion": 1,
          "id": "%s",
          "version": "%s",
          "display": { "name": "Test plugin", "description": "A test bundle" },
          "files": [{ "path": "%s", "sha256": "%s" }]
        }
        """
        .formatted(id, version, path, sha256)
        .getBytes(StandardCharsets.UTF_8);
  }
}
