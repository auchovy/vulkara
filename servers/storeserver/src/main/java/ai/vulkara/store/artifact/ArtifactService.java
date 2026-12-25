package ai.vulkara.store.artifact;

import ai.vulkara.store.StoreProperties;
import ai.vulkara.store.bundle.Digests;
import ai.vulkara.store.bundle.PackageException;
import ai.vulkara.store.bundle.ParsedSkill;
import ai.vulkara.store.bundle.VkxPackage;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.PostConstruct;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.NoSuchElementException;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.FileSystemUtils;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

/**
 * Takes an upload from a finished file on disk to a published artifact. Both ways in — one multipart request or a
 * chunked session — end here, so the validation and the layout have exactly one implementation.
 */
@Service
public class ArtifactService {

  private final ArtifactRepository repository;
  private final DownloadStats stats;
  private final ObjectMapper json;
  private final Path files;
  private final Path staging;

  public ArtifactService(
      ArtifactRepository repository, DownloadStats stats, StoreProperties properties, ObjectMapper json) {
    this.repository = repository;
    this.stats = stats;
    this.json = json;
    var root = Path.of(properties.dataDir()).toAbsolutePath().normalize();
    this.files = root.resolve("files");
    this.staging = files.resolve(".tmp");
  }

  @PostConstruct
  void createDirectories() throws IOException {
    Files.createDirectories(staging);
  }

  public List<Artifact> list(String kind) {
    return kind == null || kind.isBlank() ? repository.listAll() : repository.list(Artifact.Kind.valueOf(kind));
  }

  @Transactional
  public Artifact storePlugin(MultipartFile upload) {
    var fileName = safeFileName(upload.getOriginalFilename());
    var staged = stage(upload, ".vkx");
    try {
      return storePlugin(staged, fileName);
    } finally {
      deleteQuietly(staged);
    }
  }

  /**
   * A plugin upload is published only after its manifest parses and every listed file matches the checksum inside the
   * bundle, so a truncated or corrupted build never reaches a client.
   *
   * <p>{@code source} is consumed: it is moved into the store, never copied.
   */
  @Transactional
  public Artifact storePlugin(Path source, String fileName) {
    if (!fileName.endsWith(".vkx")) {
      throw new PackageException("plugin bundles must end with .vkx");
    }

    var pkg = VkxPackage.read(source);
    VkxPackage.verify(source, pkg);

    var id = segment(pkg.id(), "plugin id");
    var version = segment(pkg.version(), "plugin version");

    // 同一个 id 和版本只发布一次：覆盖会让已经发出去的字节悄悄变掉。
    repository
        .findPluginVersion(id, version)
        .ifPresent(
            existing -> {
              throw new ResponseStatusException(
                  HttpStatus.CONFLICT, id + "@" + version + " is already published");
            });

    var target =
        files.resolve("plugins").resolve(id).resolve(version).resolve(id + "-" + version + ".vkx");
    try {
      Files.createDirectories(target.getParent());
      Files.move(source, target, StandardCopyOption.REPLACE_EXISTING);

      var artifact =
          new Artifact(
              UUID.randomUUID().toString(),
              Artifact.Kind.plugin,
              id,
              version,
              "",
              "",
              pkg.name(),
              target.getFileName().toString(),
              target.toString(),
              Digests.sha256(target),
              Files.size(target),
              pkg.raw(),
              true,
              Instant.now());
      repository.insert(artifact);
      return artifact;
    } catch (IOException e) {
      throw new PackageException("cannot store plugin: " + e.getMessage());
    }
  }

  /** A skill is one `SKILL.md`; an optional `icon.svg` overrides the icon its frontmatter declares. */
  @Transactional
  public Artifact storeSkill(String id, String version, MultipartFile markdown) {
    return storeSkill(id, version, readText(markdown));
  }

  /** A chunked skill arrives as a file, but a skill is its text: nothing is kept from the upload itself. */
  @Transactional
  public Artifact storeSkill(String id, String version, Path source) {
    return storeSkill(id, version, readText(source));
  }

  private Artifact storeSkill(String id, String version, String text) {
    var skillId = segment(requireText(id, "skill id"), "skill id");
    var skillVersion = segment(requireText(version, "skill version"), "skill version");

    // 技能也是一个版本只发布一次，理由和插件相同。
    repository
        .findSkillVersion(skillId, skillVersion)
        .ifPresent(
            existing -> {
              throw new ResponseStatusException(
                  HttpStatus.CONFLICT, skillId + "@" + skillVersion + " is already published");
            });

    var parsed = ParsedSkill.parse(text);
    // 图标只从 SKILL.md 的 frontmatter 取，不再往技能目录里放副本。
    var resolvedIcon = parsed.icon();

    var directory = files.resolve("skills").resolve(skillId).resolve(skillVersion);
    try {
      Files.createDirectories(directory);
      var target = directory.resolve("SKILL.md");
      Files.writeString(target, text, StandardCharsets.UTF_8);

      var artifact =
          new Artifact(
              UUID.randomUUID().toString(),
              Artifact.Kind.skill,
              skillId,
              skillVersion,
              "",
              "",
              parsed.name(),
              target.getFileName().toString(),
              target.toString(),
              Digests.sha256(target),
              Files.size(target),
              skillMetadata(parsed, resolvedIcon),
              true,
              Instant.now());
      repository.insert(artifact);
      return artifact;
    } catch (IOException e) {
      throw new PackageException("cannot store skill: " + e.getMessage());
    }
  }

  @Transactional
  public Artifact storeApp(String channel, String platform, String version, MultipartFile upload) {
    var fileName = safeFileName(upload.getOriginalFilename());
    var staged = stage(upload, ".app");
    try {
      return storeApp(channel, platform, version, staged, fileName);
    } finally {
      deleteQuietly(staged);
    }
  }

  /**
   * An app build file: the installer, its blockmap, or one of the `latest*.yml` files the updater reads. A re-upload
   * replaces the bytes by name, and the move means a download in flight still reads the old file to its end.
   *
   * <p>{@code source} is consumed: it is moved into the store, never copied.
   */
  @Transactional
  public Artifact storeApp(
      String channel, String platform, String version, Path source, String fileName) {
    var channelValue = segment(requireText(channel, "channel"), "channel");
    // A platform the download page has no button for would be a row nobody can place; refuse it at the door.
    var platformValue = platform == null || platform.isBlank() ? "" : AppPlatform.parse(platform).id();
    var directory = files.resolve("apps").resolve(channelValue);
    var target = directory.resolve(fileName);

    try {
      Files.createDirectories(directory);
      Files.move(source, target, StandardCopyOption.REPLACE_EXISTING);

      repository.findAppFile(channelValue, fileName).ifPresent(previous -> stats.forget(previous.id()));
      repository.deleteAppFile(channelValue, fileName);
      var artifact =
          new Artifact(
              UUID.randomUUID().toString(),
              Artifact.Kind.app,
              channelValue,
              version == null ? "" : version.trim(),
              channelValue,
              platformValue,
              fileName,
              fileName,
              target.toString(),
              Digests.sha256(target),
              Files.size(target),
              appMetadata(platformValue, version),
              true,
              Instant.now());
      repository.insert(artifact);
      return artifact;
    } catch (IOException e) {
      throw new PackageException("cannot store app file: " + e.getMessage());
    }
  }

  @Transactional
  public void delete(String id) {
    var artifact =
        repository
            .find(id)
            .orElseThrow(() -> new NoSuchElementException("artifact not found: " + id));
    repository.delete(id);
    stats.forget(id);
    removeStored(artifact);
  }

  public void setPublished(String id, boolean published) {
    if (repository.find(id).isEmpty()) {
      throw new NoSuchElementException("artifact not found: " + id);
    }
    repository.setPublished(id, published);
  }

  /** A name a chunked session can preview: the same rules the multipart form is held to. */
  static String safeFileName(String name) {
    if (name == null || name.isBlank()) {
      throw new PackageException("upload has no file name");
    }
    var base = Path.of(name).getFileName().toString();
    if (base.isBlank() || base.contains("..")) {
      throw new PackageException("invalid file name: " + name);
    }
    return base;
  }

  /** Keeps ids and versions inside one path segment; `.vkx` never carries a slash in either. */
  static String segment(String value, String label) {
    if (value == null || !value.matches("[A-Za-z0-9][A-Za-z0-9._+-]*")) {
      throw new PackageException(label + " may only contain letters, digits, dot, underscore, plus and hyphen");
    }
    return value;
  }

  static String requireText(String value, String label) {
    if (value == null || value.isBlank()) {
      throw new PackageException(label + " is required");
    }
    return value.trim();
  }

  private void removeStored(Artifact artifact) {
    var path = Path.of(artifact.storagePath());
    if (artifact.kind() == Artifact.Kind.app) {
      deleteQuietly(path);
      return;
    }
    // A plugin version and a skill version each own their directory, so nothing shared is removed.
    removeQuietly(path.getParent());
  }

  private Path stage(MultipartFile upload, String suffix) {
    var staged = stagingFile(suffix);
    try {
      upload.transferTo(staged.toFile());
      return staged;
    } catch (IOException | IllegalStateException e) {
      deleteQuietly(staged);
      throw new PackageException("cannot receive " + upload.getOriginalFilename() + ": " + e.getMessage());
    }
  }

  /**
   * A fresh file beside the final store, so an upload is a rename into place rather than a second full copy. Tomcat's
   * own multipart staging is pointed at the same directory in {@code StoreApplication}.
   */
  Path stagingFile(String suffix) {
    try {
      return Files.createTempFile(staging, "upload-", suffix);
    } catch (IOException e) {
      throw new PackageException("cannot create a staging file: " + e.getMessage());
    }
  }

  private static String readText(MultipartFile upload) {
    try {
      return new String(upload.getBytes(), StandardCharsets.UTF_8);
    } catch (IOException e) {
      throw new PackageException("cannot read " + upload.getOriginalFilename() + ": " + e.getMessage());
    }
  }

  private static String readText(Path source) {
    try {
      return Files.readString(source, StandardCharsets.UTF_8);
    } catch (IOException e) {
      throw new PackageException("cannot read " + source.getFileName() + ": " + e.getMessage());
    }
  }

  private String skillMetadata(ParsedSkill parsed, String icon) {
    var map = new LinkedHashMap<String, Object>();
    map.put("name", parsed.name());
    map.put("description", parsed.description());
    if (parsed.category() != null) {
      map.put("category", parsed.category());
    }
    if (icon != null && !icon.isBlank()) {
      map.put("icon", icon);
    }
    map.put("content", parsed.content());
    try {
      return json.writeValueAsString(map);
    } catch (JsonProcessingException e) {
      throw new IllegalStateException(e);
    }
  }

  private String appMetadata(String platform, String version) {
    var map = new LinkedHashMap<String, Object>();
    if (platform != null && !platform.isBlank()) {
      map.put("platform", platform.trim());
    }
    if (version != null && !version.isBlank()) {
      map.put("version", version.trim());
    }
    try {
      return json.writeValueAsString(map);
    } catch (JsonProcessingException e) {
      throw new IllegalStateException(e);
    }
  }

  private static void deleteQuietly(Path path) {
    try {
      Files.deleteIfExists(path);
    } catch (IOException ignored) {
      // A leftover staging file is harmless; the next upload uses a fresh name.
    }
  }

  private static void removeQuietly(Path path) {
    try {
      FileSystemUtils.deleteRecursively(path);
    } catch (IOException ignored) {
      // The row is already gone; an unremovable leftover does not make the artifact readable again.
    }
  }
}
