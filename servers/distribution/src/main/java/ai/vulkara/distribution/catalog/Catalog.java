package ai.vulkara.distribution.catalog;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.List;

/** The read model the Explore page consumes. Shape follows Vulkara's `Plugin.LocalEntry` and `Skill.Info`. */
public record Catalog(List<PluginEntry> plugins, List<SkillEntry> skills) {

  public record PluginEntry(
      String id, String name, JsonNode display, JsonNode runtime, List<VersionEntry> versions) {}

  public record VersionEntry(String version, String file, String url, String sha256, long size) {}

  public record SkillEntry(
      String id,
      String version,
      String name,
      String description,
      String category,
      String icon,
      String content,
      String updatedAt) {}

  /**
   * One downloadable build for a download page: the newest version of a channel on one platform. The manifest files
   * and blockmaps the updater also uploads are not builds and never appear here.
   */
  public record AppEntry(
      String channel,
      String platform,
      String version,
      String file,
      String url,
      String sha256,
      long size,
      String publishedAt) {}
}
