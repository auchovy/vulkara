package ai.vulkara.store.web;

import ai.vulkara.store.artifact.Artifact;
import ai.vulkara.store.artifact.ArtifactRepository;
import ai.vulkara.store.artifact.ArtifactService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.List;
import java.util.Map;
import java.util.NoSuchElementException;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

/** Write surface. Every route here sits behind {@link ai.vulkara.store.security.AdminTokenFilter}. */
@RestController
@RequestMapping("/api/admin/artifacts")
public class ArtifactAdminController {

  private final ArtifactService service;
  private final ArtifactRepository repository;
  private final Transfers transfers;

  public ArtifactAdminController(
      ArtifactService service, ArtifactRepository repository, Transfers transfers) {
    this.service = service;
    this.repository = repository;
    this.transfers = transfers;
  }

  @GetMapping
  public List<Artifact> list(@RequestParam(required = false) String kind) {
    return service.list(kind);
  }

  /**
   * Takes a copy of any row, draft or not, with the same Range and ETag behaviour as the public download routes.
   * Publishing first is not required to inspect an upload before clients see it.
   */
  @GetMapping("/{id}/download")
  public void download(
      @PathVariable String id, HttpServletRequest request, HttpServletResponse response)
      throws IOException {
    var artifact =
        repository.find(id).orElseThrow(() -> new NoSuchElementException("artifact not found: " + id));
    Downloads.write(artifact, request, response, transfers);
  }

  @PostMapping
  public Artifact upload(
      @RequestParam("kind") Artifact.Kind kind,
      @RequestParam("file") MultipartFile file,
      @RequestParam(value = "id", required = false) String id,
      @RequestParam(value = "version", required = false) String version,
      @RequestParam(value = "channel", required = false) String channel,
      @RequestParam(value = "platform", required = false) String platform) {
    return switch (kind) {
      case plugin -> service.storePlugin(file);
      case skill -> service.storeSkill(id, version, file);
      case app -> service.storeApp(channel, platform, version, file);
    };
  }

  @DeleteMapping("/{id}")
  public Map<String, String> delete(@PathVariable String id) {
    service.delete(id);
    return Map.of("removed", id);
  }

  @PatchMapping("/{id}")
  public Map<String, Boolean> publish(@PathVariable String id, @RequestBody Publish body) {
    service.setPublished(id, body.published());
    return Map.of("published", body.published());
  }

  public record Publish(boolean published) {}
}
