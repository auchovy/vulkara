package ai.vulkara.store.web;

import ai.vulkara.store.artifact.ArtifactRepository;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.NoSuchElementException;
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
  private final Transfers transfers;

  public UpdateController(ArtifactRepository repository, Transfers transfers) {
    this.repository = repository;
    this.transfers = transfers;
  }

  @GetMapping("/{channel}/{fileName:.+}")
  public void update(
      @PathVariable String channel,
      @PathVariable String fileName,
      HttpServletRequest request,
      HttpServletResponse response)
      throws IOException {
    var artifact =
        repository
            .findApp(channel, fileName)
            .orElseThrow(
                () -> new NoSuchElementException("update file not found: " + channel + "/" + fileName));
    Downloads.write(artifact, request, response, transfers);
  }
}
