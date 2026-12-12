package ai.vulkara.store.web;

import ai.vulkara.store.artifact.AppMirror;
import ai.vulkara.store.artifact.AppMirrorRepository;
import ai.vulkara.store.artifact.AppPlatform;
import java.net.URI;
import java.time.Instant;
import java.util.List;
import java.util.NoSuchElementException;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * Download addresses for an installer. The package itself lives on the host the address points at, so publishing a
 * build is a row here rather than a few hundred megabytes through this server.
 */
@RestController
@RequestMapping("/api/admin/mirrors")
public class AdminMirrorController {

  private final AppMirrorRepository repository;

  public AdminMirrorController(AppMirrorRepository repository) {
    this.repository = repository;
  }

  @GetMapping
  public List<AppMirror> list(@RequestParam(required = false) String channel) {
    return repository.all().stream()
        .filter(mirror -> channel == null || channel.isBlank() || mirror.channel().equals(channel))
        .toList();
  }

  @PostMapping
  public ResponseEntity<AppMirror> create(@RequestBody Create body) {
    var mirror =
        new AppMirror(
            UUID.randomUUID().toString(),
            channel(body.channel()),
            AppPlatform.parse(body.platform()).id(),
            version(body.version()),
            name(body.name()),
            url(body.url()),
            true,
            Instant.now());

    repository.insert(mirror);
    return ResponseEntity.status(HttpStatus.CREATED).body(mirror);
  }

  @PatchMapping("/{id}")
  public AppMirror update(@PathVariable String id, @RequestBody Update body) {
    var current =
        repository
            .find(id)
            .orElseThrow(() -> new NoSuchElementException("mirror not found: " + id));

    var next =
        new AppMirror(
            id,
            body.channel() == null ? current.channel() : channel(body.channel()),
            body.platform() == null ? current.platform() : AppPlatform.parse(body.platform()).id(),
            body.version() == null ? current.version() : version(body.version()),
            body.name() == null ? current.name() : name(body.name()),
            body.url() == null ? current.url() : url(body.url()),
            body.published() == null ? current.published() : body.published(),
            current.createdAt());

    repository.update(next);
    return next;
  }

  @DeleteMapping("/{id}")
  public ResponseEntity<Void> delete(@PathVariable String id) {
    repository.find(id).orElseThrow(() -> new NoSuchElementException("mirror not found: " + id));
    repository.delete(id);
    return ResponseEntity.noContent().build();
  }

  private static String channel(String value) {
    var text = required(value, "channel");

    if (!text.matches("[A-Za-z0-9][A-Za-z0-9._-]*")) {
      throw new IllegalArgumentException("channel may only contain letters, digits, dot, underscore and hyphen");
    }

    return text;
  }

  private static String version(String value) {
    return required(value, "version");
  }

  private static String name(String value) {
    var text = required(value, "name");
    return text.length() > 60 ? text.substring(0, 60) : text;
  }

  /** Only an http(s) address is something a browser can be sent to. */
  private static String url(String value) {
    var text = required(value, "url");

    URI parsed;
    try {
      parsed = URI.create(text);
    } catch (IllegalArgumentException e) {
      throw new IllegalArgumentException("url is not a valid address");
    }

    var scheme = parsed.getScheme();
    if (scheme == null || !(scheme.equalsIgnoreCase("http") || scheme.equalsIgnoreCase("https"))) {
      throw new IllegalArgumentException("url must start with http:// or https://");
    }

    // The address names the installer, and its last segment is the name a client saves the download under.
    var path = parsed.getPath();
    if (path == null || path.isEmpty() || path.endsWith("/")) {
      throw new IllegalArgumentException("url must point at a file, not a directory");
    }

    return text;
  }

  private static String required(String value, String label) {
    if (value == null || value.isBlank()) throw new IllegalArgumentException(label + " is required");
    return value.strip();
  }

  public record Create(String channel, String platform, String version, String name, String url) {}

  public record Update(
      String channel, String platform, String version, String name, String url, Boolean published) {}
}
