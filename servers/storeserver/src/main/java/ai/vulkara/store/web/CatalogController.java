package ai.vulkara.store.web;

import ai.vulkara.store.StoreProperties;
import ai.vulkara.store.artifact.Artifact;
import ai.vulkara.store.artifact.ArtifactRepository;
import ai.vulkara.store.bundle.Digests;
import ai.vulkara.store.bundle.VkxPackage;
import ai.vulkara.store.catalog.Catalog;
import ai.vulkara.store.catalog.CatalogService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Instant;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.NoSuchElementException;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** Anonymous read surface: what Explore lists and what the installer downloads. */
@RestController
@RequestMapping("/api/v1")
public class CatalogController {

  private static final CacheControl REVALIDATE = CacheControl.noCache();
  private static final MediaType MARKDOWN = new MediaType("text", "markdown", StandardCharsets.UTF_8);

  private final CatalogService catalog;
  private final ArtifactRepository repository;
  private final ObjectMapper json;
  private final StoreProperties properties;
  private final Transfers transfers;

  public CatalogController(
      CatalogService catalog,
      ArtifactRepository repository,
      ObjectMapper json,
      StoreProperties properties,
      Transfers transfers) {
    this.catalog = catalog;
    this.repository = repository;
    this.json = json;
    this.properties = properties;
    this.transfers = transfers;
  }

  /**
   * The catalog changes as a whole whenever anything is published, so it carries a strong ETag over its own bytes and
   * answers `If-None-Match` with 304: a client that already has the list revalidates without downloading it again.
   */
  @GetMapping("/catalog")
  public ResponseEntity<byte[]> catalog(
      @RequestHeader(value = HttpHeaders.IF_NONE_MATCH, required = false) String ifNoneMatch)
      throws JsonProcessingException {
    var body = json.writeValueAsBytes(catalog.catalog());
    var etag = "\"" + Digests.sha256(body) + "\"";
    var cached = ResponseEntity.status(304).eTag(etag).cacheControl(REVALIDATE);

    if (ifNoneMatch != null && matches(ifNoneMatch, etag)) {
      return cached.build();
    }

    return ResponseEntity.ok()
        .contentType(MediaType.APPLICATION_JSON)
        .cacheControl(REVALIDATE)
        .eTag(etag)
        .body(body);
  }

  @GetMapping("/health")
  public Map<String, String> health() {
    return Map.of("status", "ok", "version", properties.version(), "time", Instant.now().toString());
  }

  /** The channels that currently have at least one published app build, so a client need not guess them. */
  @GetMapping("/channels")
  public List<String> channels() {
    return repository.listPublished(Artifact.Kind.app).stream()
        .map(Artifact::channel)
        .filter(channel -> !channel.isBlank())
        .distinct()
        .sorted(Comparator.naturalOrder())
        .toList();
  }

  @GetMapping("/plugins/{id}/{version}/bundle")
  public void bundle(
      @PathVariable String id,
      @PathVariable String version,
      HttpServletRequest request,
      HttpServletResponse response)
      throws IOException {
    var artifact =
        repository
            .findPlugin(id, version)
            .orElseThrow(() -> new NoSuchElementException("plugin not found: " + id + "@" + version));
    Downloads.write(artifact, request, response, transfers);
  }

  @GetMapping("/plugins/{id}/latest/bundle")
  public void latestBundle(
      @PathVariable String id, HttpServletRequest request, HttpServletResponse response)
      throws IOException {
    var artifact =
        repository
            .findLatestPlugin(id)
            .orElseThrow(() -> new NoSuchElementException("plugin not found: " + id));
    Downloads.write(artifact, request, response, transfers);
  }

  /**
   * A plugin's README, read out of the published bundle when a detail page opens instead of riding along in the
   * catalog. A missing README is a 404, and so is an unpublished version: the store never confirms what it hides.
   */
  @GetMapping("/plugins/{id}/readme")
  public ResponseEntity<byte[]> readme(
      @PathVariable String id, @RequestParam(required = false) String version) {
    var artifact =
        (version == null || version.isBlank()
                ? repository.findLatestPlugin(id)
                : repository.findPlugin(id, version))
            .orElseThrow(
                () ->
                    new NoSuchElementException(
                        "plugin not found: " + id + (version == null || version.isBlank() ? "" : "@" + version)));

    var readme =
        VkxPackage.readEntry(Path.of(artifact.storagePath()), "README.md")
            .orElseThrow(
                () ->
                    new NoSuchElementException(
                        "plugin has no README: " + id + "@" + artifact.version()));

    return ResponseEntity.ok().contentType(MARKDOWN).cacheControl(REVALIDATE).body(readme);
  }

  /**
   * The download page's list: the newest build per platform on one channel. It answers with `no-cache` because a
   * response cached anywhere between here and the client would hide a build the moment it was published.
   */
  @GetMapping("/apps/{channel}")
  public ResponseEntity<List<Catalog.AppEntry>> apps(@PathVariable String channel) {
    return ResponseEntity.ok().cacheControl(REVALIDATE).body(catalog.apps(channel));
  }

  /** The builds behind each platform's newest one, so a page can offer the versions it no longer links by default. */
  @GetMapping("/apps/{channel}/history")
  public ResponseEntity<List<Catalog.AppEntry>> history(@PathVariable String channel) {
    return ResponseEntity.ok().cacheControl(REVALIDATE).body(catalog.history(channel));
  }

  /** `If-None-Match` may carry several tags, and a weak tag compares equal to its strong form. */
  private static boolean matches(String header, String etag) {
    for (var candidate : header.split(",")) {
      var tag = candidate.trim();
      if (tag.equals("*") || tag.equals(etag) || tag.equals("W/" + etag)) {
        return true;
      }
    }
    return false;
  }
}
