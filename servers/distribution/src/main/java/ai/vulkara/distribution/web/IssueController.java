package ai.vulkara.distribution.web;

import ai.vulkara.distribution.issue.Issue;
import ai.vulkara.distribution.issue.IssueService;
import ai.vulkara.distribution.issue.Page;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

/** The public issue list and its discussion. Reading needs nothing; writing only needs a signature. */
@RestController
@RequestMapping("/api/v1/issues")
public class IssueController {

  private final IssueService service;

  public IssueController(IssueService service) {
    this.service = service;
  }

  @GetMapping
  public Page<Issue.Summary> list(
      @RequestParam(value = "q", required = false) String query,
      @RequestParam(value = "page", defaultValue = "1") int page,
      @RequestParam(value = "size", defaultValue = "20") int size) {
    return service.list(query, page, size);
  }

  @GetMapping("/{id}")
  public Issue detail(@PathVariable String id) {
    return service.detail(id);
  }

  @GetMapping("/{id}/comments")
  public Page<Issue.Comment> comments(
      @PathVariable String id,
      @RequestParam(value = "page", defaultValue = "1") int page,
      @RequestParam(value = "size", defaultValue = "20") int size) {
    return service.comments(id, page, size);
  }

  @PostMapping
  public Issue create(@RequestBody CreateIssue body) {
    return service.create(
        body.title(), body.description(), body.type(), body.authorId(), body.authorName());
  }

  @PostMapping("/{id}/comments")
  public Issue.Comment comment(@PathVariable String id, @RequestBody NewComment body) {
    return service.comment(id, body.parentId(), body.body(), body.authorId(), body.authorName());
  }

  @PostMapping("/attachments")
  public Issue.Attachment upload(
      @RequestHeader(value = "X-Vulkara-Issue", required = false) String marker,
      @RequestParam(value = "file", required = false) MultipartFile file) {
    // A cross-site form can post multipart without a preflight; requiring this header makes that impossible.
    if (marker == null || marker.isBlank()) {
      throw new IllegalArgumentException("missing X-Vulkara-Issue header");
    }
    return service.storeImage(file);
  }

  /** Attachments are immutable once written, so the browser may keep them forever. */
  @GetMapping("/attachments/{id}")
  public ResponseEntity<Resource> image(@PathVariable String id) {
    var attachment = service.image(id);

    return ResponseEntity.ok()
        .contentType(MediaType.parseMediaType(attachment.mime()))
        .contentLength(attachment.size())
        .cacheControl(CacheControl.maxAge(Duration.ofDays(365)).cachePublic())
        .header("X-Content-Type-Options", "nosniff")
        .header(
            HttpHeaders.CONTENT_DISPOSITION,
            ContentDisposition.inline()
                .filename(attachment.fileName(), StandardCharsets.UTF_8)
                .build()
                .toString())
        .body(new FileSystemResource(Path.of(attachment.storagePath())));
  }

  public record CreateIssue(
      String title, String description, String type, String authorId, String authorName) {}

  public record NewComment(String body, String parentId, String authorId, String authorName) {}
}
