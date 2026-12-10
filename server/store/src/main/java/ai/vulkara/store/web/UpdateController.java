package ai.vulkara.store.web;

import ai.vulkara.store.artifact.ArtifactRepository;
import java.util.NoSuchElementException;
import org.springframework.core.io.Resource;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * The generic update feed `electron-updater` reads. Point each channel's `publish.url` at
 * {@code <base>/api/v1/updates/<channel>/}; the updater appends the file names it wants.
 */
@RestController
@RequestMapping("/api/v1/updates")
public class UpdateController {

  private final ArtifactRepository repository;

  public UpdateController(ArtifactRepository repository) {
    this.repository = repository;
  }

  @GetMapping("/{channel}/{fileName:.+}")
  public ResponseEntity<Resource> update(
      @PathVariable String channel, @PathVariable String fileName) {
    var artifact =
        repository
            .findApp(channel, fileName)
            .orElseThrow(
                () -> new NoSuchElementException("update file not found: " + channel + "/" + fileName));
    return Downloads.file(artifact);
  }
}
