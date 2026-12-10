package ai.vulkara.store.catalog;

import ai.vulkara.store.StoreProperties;
import ai.vulkara.store.artifact.Artifact;
import ai.vulkara.store.artifact.ArtifactRepository;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;

@Service
public class CatalogService {

  private final ArtifactRepository repository;
  private final ObjectMapper json;
  private final StoreProperties properties;

  public CatalogService(ArtifactRepository repository, ObjectMapper json, StoreProperties properties) {
    this.repository = repository;
    this.json = json;
    this.properties = properties;
  }

  public Catalog catalog() {
    return new Catalog(plugins(), skills());
  }

  private List<Catalog.PluginEntry> plugins() {
    return grouped(Artifact.Kind.plugin).entrySet().stream()
        .map(entry -> plugin(entry.getKey(), entry.getValue()))
        .toList();
  }

  private List<Catalog.SkillEntry> skills() {
    return grouped(Artifact.Kind.skill).entrySet().stream()
        .map(entry -> skill(entry.getKey(), entry.getValue()))
        .toList();
  }

  private Map<String, List<Artifact>> grouped(Artifact.Kind kind) {
    return repository.listPublished(kind).stream()
        .collect(Collectors.groupingBy(Artifact::artifactId, TreeMap::new, Collectors.toList()));
  }

  private Catalog.PluginEntry plugin(String id, List<Artifact> artifacts) {
    var versions =
        artifacts.stream()
            .sorted((a, b) -> SemVer.compare(b.version(), a.version()))
            .toList();
    var newest = versions.getFirst();
    var metadata = metadata(newest);

    var entries =
        versions.stream()
            .map(
                version ->
                    new Catalog.VersionEntry(
                        version.version(),
                        version.fileName(),
                        url(version),
                        version.sha256(),
                        version.size()))
            .toList();

    return new Catalog.PluginEntry(
        id, newest.name(), node(metadata, "display"), node(metadata, "runtime"), entries);
  }

  private Catalog.SkillEntry skill(String id, List<Artifact> artifacts) {
    var newest =
        artifacts.stream().max((a, b) -> SemVer.compare(a.version(), b.version())).orElseThrow();
    var metadata = metadata(newest);

    return new Catalog.SkillEntry(
        id,
        newest.version(),
        newest.name(),
        text(metadata, "description"),
        text(metadata, "category"),
        text(metadata, "icon"),
        text(metadata, "content"),
        newest.createdAt().toString());
  }

  private String url(Artifact artifact) {
    return absolute("/api/v1/plugins/" + artifact.artifactId() + "/" + artifact.version() + "/bundle");
  }

  /**
   * The builds a download page lists: one per platform, newest semver wins, and a build without a version or without
   * a known platform is left out rather than shown as a dead button.
   */
  public List<Catalog.AppEntry> apps(String channel) {
    return repository.listPublished(Artifact.Kind.app).stream()
        .filter(artifact -> artifact.channel().equals(channel))
        .filter(CatalogService::isBuild)
        .filter(artifact -> !artifact.version().isBlank() && !artifact.platform().isBlank())
        .collect(
            Collectors.toMap(
                Artifact::platform,
                artifact -> artifact,
                (left, right) -> SemVer.compare(left.version(), right.version()) >= 0 ? left : right))
        .values()
        .stream()
        .sorted((a, b) -> a.platform().compareTo(b.platform()))
        .map(this::app)
        .toList();
  }

  private Catalog.AppEntry app(Artifact artifact) {
    return new Catalog.AppEntry(
        artifact.channel(),
        artifact.platform(),
        artifact.version(),
        artifact.fileName(),
        absolute("/api/v1/updates/" + artifact.channel() + "/" + artifact.fileName()),
        artifact.sha256(),
        artifact.size(),
        artifact.createdAt().toString());
  }

  /** The updater also uploads `latest*.yml` and `.blockmap` files; those describe an install, they are not one. */
  private static boolean isBuild(Artifact artifact) {
    var name = artifact.fileName().toLowerCase();
    return !name.endsWith(".yml") && !name.endsWith(".yaml") && !name.endsWith(".blockmap");
  }

  private String absolute(String path) {
    var base = properties.publicUrl();
    return base == null || base.isBlank() ? path : base.replaceAll("/+$", "") + path;
  }

  private JsonNode metadata(Artifact artifact) {
    if (artifact.metadata() == null || artifact.metadata().isBlank()) {
      return json.createObjectNode();
    }
    try {
      return json.readTree(artifact.metadata());
    } catch (JsonProcessingException e) {
      return json.createObjectNode();
    }
  }

  private static JsonNode node(JsonNode root, String field) {
    var value = root.get(field);
    return value == null || value.isNull() || value.isMissingNode() ? null : value;
  }

  private static String text(JsonNode root, String field) {
    var value = root.get(field);
    return value == null || !value.isTextual() ? "" : value.asText();
  }
}
