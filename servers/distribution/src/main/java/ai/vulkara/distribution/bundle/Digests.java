package ai.vulkara.distribution.bundle;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;

public final class Digests {

  private Digests() {}

  public static String sha256(Path file) {
    try (var input = Files.newInputStream(file)) {
      return sha256(input);
    } catch (IOException e) {
      throw new PackageException("cannot read " + file.getFileName() + ": " + e.getMessage());
    }
  }

  public static String sha256(byte[] bytes) {
    return HexFormat.of().formatHex(digest().digest(bytes));
  }

  static String sha256(InputStream input) throws IOException {
    var digest = digest();
    var buffer = new byte[8192];
    int read;
    while ((read = input.read(buffer)) > 0) {
      digest.update(buffer, 0, read);
    }
    return HexFormat.of().formatHex(digest.digest());
  }

  private static MessageDigest digest() {
    try {
      return MessageDigest.getInstance("SHA-256");
    } catch (NoSuchAlgorithmException e) {
      throw new IllegalStateException(e);
    }
  }
}
