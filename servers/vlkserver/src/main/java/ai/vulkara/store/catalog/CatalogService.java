package ai.vulkara.store.catalog;

import ai.vulkara.store.StoreProperties;
import ai.vulkara.store.artifact.AppMirror;
import ai.vulkara.store.artifact.AppMirrorRepository;
import ai.vulkara.store.artifact.Artifact;
import ai.vulkara.store.artifact.ArtifactRepository;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.stream.Stream;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;

@Service
public class CatalogService {

  private final ArtifactRepository repository;
  private final AppMirrorRepository mirrors;
  private final ObjectMapper json;
  private final StoreProperties properties;

  public CatalogService(
      ArtifactRepository repository,
      AppMirrorRepository mirrors,
      ObjectMapper json,
      StoreProperties properties) {
    this.repository = repository;
    this.mirrors = mirrors;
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
    var local =
        repository.listPublished(Artifact.Kind.app).stream()
            .filter(artifact -> artifact.channel().equals(channel))
            .filter(CatalogService::isBuild)
            .filter(artifact -> !artifact.version().isBlank() && !artifact.platform().isBlank())
            .collect(
                Collectors.toMap(
                    Artifact::platform,
                    artifact -> artifact,
                    (left, right) -> SemVer.compare(left.version(), right.version()) >= 0 ? left : right));

    var byPlatform = mirrors.list(channel).stream().collect(Collectors.groupingBy(AppMirror::platform));
    var platforms = new TreeSet<String>(local.keySet());
    platforms.addAll(byPlatform.keySet());

    return platforms.stream()
        .map(platform -> app(channel, platform, local.get(platform), byPlatform.getOrDefault(platform, List.of())))
        .toList();
  }

  /**
   * One platform's newest build and every host that serves it. A build uploaded here keeps its local address as one
   * of the nodes, so a page can offer "本站" beside the mirrors without a second source of truth.
   */
  private Catalog.AppEntry app(
      String channel, String platform, Artifact local, List<AppMirror> candidates) {
    var version =
        Stream.concat(
                local == null ? Stream.<String>empty() : Stream.of(local.version()),
                candidates.stream().map(AppMirror::version))
            .max(SemVer::compare)
            .orElse("");

    var nodes = new ArrayList<Catalog.AppNode>();
    for (var mirror : candidates) {
      if (mirror.version().equals(version)) nodes.add(new Catalog.AppNode(mirror.name(), mirror.url()));
    }

    var build = local != null && local.version().equals(version) ? local : null;
    if (build != null) {
      nodes.add(new Catalog.AppNode("本站", absolute("/api/v1/updates/" + channel + "/" + build.fileName())));
    }

    var head = nodes.isEmpty() ? null : nodes.getFirst();

    var publishedAt =
        build != null
            ? build.createdAt().toString()
            : candidates.stream()
                .filter(mirror -> mirror.version().equals(version))
                .map(AppMirror::createdAt)
                .min(Comparator.naturalOrder())
                .map(Instant::toString)
                .orElse("");

    return new Catalog.AppEntry(
        channel,
        platform,
        version,
        build == null ? (head == null ? "" : servedName(head.url())) : build.fileName(),
        head == null ? "" : head.url(),
        build == null ? "" : build.sha256(),
        build == null ? 0 : build.size(),
        publishedAt,
        List.copyOf(nodes));
  }

  /**
   * A build that only lives on a mirror is known by the name its address serves. The updater saves the download under
   * {@code file}, so leaving it empty would send that download into the download directory itself.
   */
  private static String servedName(String url) {
    var path = URI.create(url).getPath();
    return path == null ? "" : path.substring(path.lastIndexOf('/') + 1);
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
