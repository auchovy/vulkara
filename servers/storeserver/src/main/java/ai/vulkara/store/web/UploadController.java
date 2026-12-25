package ai.vulkara.store.web;

import ai.vulkara.store.artifact.Artifact;
import ai.vulkara.store.artifact.ChunkedUploads;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Uploads bigger than one comfortable request. A client opens a session, sends the chunks over as many connections
 * as it likes and in any order, then asks the server to assemble and publish them. A client that lost its connection
 * asks the session what it already has and sends only the rest.
 *
 * <p>Every route here sits behind {@link ai.vulkara.store.security.AdminTokenFilter}.
 */
@RestController
@RequestMapping("/api/admin/uploads")
public class UploadController {

  private final ChunkedUploads uploads;

  public UploadController(ChunkedUploads uploads) {
    this.uploads = uploads;
  }

  @GetMapping
  public List<ChunkedUploads.Summary> list() {
    return uploads.list();
  }

  @PostMapping
  public ResponseEntity<ChunkedUploads.Started> create(@RequestBody ChunkedUploads.Request body) {
    return ResponseEntity.status(HttpStatus.CREATED).body(uploads.create(body));
  }

  @GetMapping("/{id}")
  public ChunkedUploads.Status status(@PathVariable UUID id) {
    return uploads.status(id);
  }

  /** The chunk body is the bytes themselves, not a multipart wrapper: one request, one write to disk. */
  @PutMapping("/{id}/chunks/{index}")
  public ChunkedUploads.Progress chunk(
      @PathVariable UUID id, @PathVariable int index, HttpServletRequest request) throws IOException {
    return uploads.writeChunk(id, index, request.getInputStream());
  }

  @PostMapping("/{id}/complete")
  public Artifact complete(@PathVariable UUID id) {
    return uploads.complete(id);
  }

  @DeleteMapping("/{id}")
  public Map<String, String> discard(@PathVariable UUID id) {
    uploads.discard(id);
    return Map.of("removed", id.toString());
  }
}
