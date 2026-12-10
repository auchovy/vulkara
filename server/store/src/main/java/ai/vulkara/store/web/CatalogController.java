package ai.vulkara.store.web;

import ai.vulkara.store.artifact.ArtifactRepository;
import ai.vulkara.store.catalog.Catalog;
import ai.vulkara.store.catalog.CatalogService;
import java.util.Map;
import java.util.NoSuchElementException;
import org.springframework.core.io.Resource;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** Anonymous read surface: what Explore lists and what the installer downloads. */
@RestController
@RequestMapping("/api/v1")
public class CatalogController {

  private final CatalogService catalog;
  private final ArtifactRepository repository;

  public CatalogController(CatalogService catalog, ArtifactRepository repository) {
    this.catalog = catalog;
    this.repository = repository;
  }

  @GetMapping("/catalog")
  public Catalog catalog() {
    return catalog.catalog();
  }

  @GetMapping("/health")
  public Map<String, String> health() {
    return Map.of("status", "ok");
  }

  @GetMapping("/plugins/{id}/{version}/bundle")
  public ResponseEntity<Resource> bundle(@PathVariable String id, @PathVariable String version) {
    var artifact =
        repository
            .findPlugin(id, version)
            .orElseThrow(() -> new NoSuchElementException("plugin not found: " + id + "@" + version));
    return Downloads.file(artifact);
  }

  @GetMapping("/plugins/{id}/latest/bundle")
  public ResponseEntity<Resource> latestBundle(@PathVariable String id) {
    var artifact =
        repository
            .findLatestPlugin(id)
            .orElseThrow(() -> new NoSuchElementException("plugin not found: " + id));
    return Downloads.file(artifact);
  }
}
