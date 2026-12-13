package ai.vulkara.distribution.bundle;

/** A package the store refuses to publish because its contents do not match the Vulkara format. */
public class PackageException extends RuntimeException {

  public PackageException(String message) {
    super(message);
  }
}
