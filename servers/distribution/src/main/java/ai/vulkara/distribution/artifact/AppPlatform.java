package ai.vulkara.distribution.artifact;

import ai.vulkara.distribution.bundle.PackageException;

/**
 * The platforms a download page can place a button for. An upload that names anything else is refused, so the page
 * never receives a platform it has no button for.
 */
public enum AppPlatform {
  winX64("win-x64"),
  darwinArm64("darwin-arm64"),
  darwinX64("darwin-x64");

  private final String id;

  AppPlatform(String id) {
    this.id = id;
  }

  public String id() {
    return id;
  }

  public static AppPlatform parse(String value) {
    var text = value == null ? "" : value.trim();
    for (var platform : values()) {
      if (platform.id.equals(text)) {
        return platform;
      }
    }
    throw new PackageException("platform must be one of win-x64, darwin-arm64, darwin-x64");
  }
}
