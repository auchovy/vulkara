package ai.vulkara.distribution.issue;

import ai.vulkara.distribution.DistributionProperties;
import ai.vulkara.distribution.bundle.Digests;
import jakarta.annotation.PostConstruct;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.NoSuchElementException;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.multipart.MultipartFile;

/** Public issues with employee-signed discussion. There is no account system: the author fields are the identity. */
@Service
public class IssueService {

  private static final int MAX_TITLE = 120;
  private static final int MAX_DESCRIPTION = 20_000;
  private static final int MAX_COMMENT = 10_000;
  private static final int MAX_AUTHOR_ID = 32;
  private static final int MAX_AUTHOR_NAME = 40;
  private static final int MAX_SEARCH = 100;
  private static final int MAX_PAGE_SIZE = 100;
  private static final long MAX_IMAGE = 10L * 1024 * 1024;

  private final IssueRepository repository;
  private final Path attachments;

  public IssueService(IssueRepository repository, DistributionProperties properties) {
    this.repository = repository;
    this.attachments =
        Path.of(properties.dataDir()).toAbsolutePath().normalize().resolve("files/issues/attachments");
  }

  @PostConstruct
  void createDirectories() throws IOException {
    Files.createDirectories(attachments);
  }

  public Page<Issue.Summary> list(String query, int page, int size) {
    var like = searchPattern(query);
    var limit = Math.clamp((long) size, 1, MAX_PAGE_SIZE);
    var total = repository.countIssues(like);
    var current = clampPage(page, total, limit);
    return Page.of(repository.list(like, limit, (current - 1) * limit), current, limit, total);
  }

  public Issue detail(String id) {
    return require(id);
  }

  public Page<Issue.Comment> comments(String issueId, int page, int size) {
    require(issueId);
    var limit = Math.clamp((long) size, 1, MAX_PAGE_SIZE);
    var total = repository.countThreads(issueId);
    var current = clampPage(page, total, limit);
    return Page.of(repository.thread(issueId, limit, (current - 1) * limit), current, limit, total);
  }

  @Transactional
  public Issue create(String title, String description, String type, String authorId, String authorName) {
    var issue =
        new Issue(
            UUID.randomUUID().toString(),
            text(title, "title", MAX_TITLE, false),
            text(description, "description", MAX_DESCRIPTION, true),
            issueType(type),
            "open",
            employeeId(authorId),
            authorName(authorName),
            Instant.now());
    repository.insert(issue);
    return issue;
  }

  /** Closing and reopening are the same write; the admin filter already proved the caller holds the token. */
  @Transactional
  public Issue setStatus(String id, String status) {
    var target = status == null ? "" : status.strip();
    if (!target.equals("open") && !target.equals("closed")) {
      throw new IllegalArgumentException("status must be open or closed");
    }
    require(id);
    repository.setStatus(id, target);
    return require(id);
  }

  @Transactional
  public Issue.Comment comment(
      String issueId, String parentId, String body, String authorId, String authorName) {
    require(issueId);

    var parent = parentId == null || parentId.isBlank() ? null : parentId;
    if (parent != null && !repository.hasComment(issueId, parent)) {
      throw new IllegalArgumentException("reply target is not a comment on this issue");
    }

    var comment =
        new Issue.Comment(
            UUID.randomUUID().toString(),
            text(body, "comment", MAX_COMMENT, true),
            parent,
            employeeId(authorId),
            authorName(authorName),
            Instant.now());
    repository.insertComment(issueId, comment);
    return comment;
  }

  /**
   * Images are content for both the issue body and replies, so they are stored before either exists and the page
   * simply links the returned URL. Only raster formats are accepted: an SVG served from this origin could run script.
   */
  @Transactional
  public Issue.Attachment storeImage(MultipartFile upload) {
    if (upload == null || upload.isEmpty()) {
      throw new IllegalArgumentException("file is required");
    }
    if (upload.getSize() > MAX_IMAGE) {
      throw new IllegalArgumentException("images are limited to 10 MB");
    }

    var type = ImageType.detect(head(upload));
    if (type == null) {
      throw new IllegalArgumentException("only PNG, JPEG, GIF and WebP images are accepted");
    }

    var id = UUID.randomUUID().toString();
    var target = attachments.resolve(id + "." + type.extension());
    var fileName = displayName(upload.getOriginalFilename());

    try {
      upload.transferTo(target.toFile());
      var size = Files.size(target);
      repository.insertAttachment(
          new IssueAttachment(
              id, fileName, type.mime(), target.toString(), Digests.sha256(target), size, Instant.now()));
      return new Issue.Attachment(id, fileName, "/api/v1/issues/attachments/" + id, size);
    } catch (IOException e) {
      throw new IllegalStateException("cannot store image: " + e.getMessage(), e);
    }
  }

  public IssueAttachment image(String id) {
    var attachment =
        repository
            .findAttachment(id)
            .orElseThrow(() -> new NoSuchElementException("attachment not found: " + id));
    if (!Files.isReadable(Path.of(attachment.storagePath()))) {
      throw new NoSuchElementException("attachment is missing: " + attachment.fileName());
    }
    return attachment;
  }

  private Issue require(String id) {
    return repository
        .find(id)
        .orElseThrow(() -> new NoSuchElementException("issue not found: " + id));
  }

  /** Out-of-range pages clamp back into the list: after a new post, or a hand-edited URL, nobody lands on a blank page. */
  private static int clampPage(int requested, long total, int size) {
    return Math.clamp((long) requested, 1, Page.pagesFor(total, size));
  }

  /** An empty keyword matches everything; LIKE wildcards are escaped so searching "50%" stays a literal search. */
  private static String searchPattern(String query) {
    var text = query == null ? "" : query.strip();
    if (text.isEmpty()) {
      return "%";
    }
    if (text.length() > MAX_SEARCH) {
      throw new IllegalArgumentException("search is limited to " + MAX_SEARCH + " characters");
    }
    return "%" + text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%";
  }

  private static String issueType(String value) {
    var type = value == null || value.isBlank() ? "other" : value.strip();
    return switch (type) {
      case "bug", "suggestion", "other" -> type;
      default -> throw new IllegalArgumentException("type must be bug, suggestion or other");
    };
  }

  private static String text(String value, String label, int max, boolean multiline) {
    if (value == null || value.isBlank()) {
      throw new IllegalArgumentException(label + " is required");
    }
    var trimmed = value.strip();
    if (trimmed.length() > max) {
      throw new IllegalArgumentException(label + " is limited to " + max + " characters");
    }
    if (!multiline && (trimmed.indexOf('\n') >= 0 || trimmed.indexOf('\r') >= 0)) {
      throw new IllegalArgumentException(label + " must be a single line");
    }
    return trimmed;
  }

  private static String employeeId(String value) {
    var id = text(value, "employee id", MAX_AUTHOR_ID, false);
    if (!id.matches("[A-Za-z0-9][A-Za-z0-9._-]*")) {
      throw new IllegalArgumentException(
          "employee id may only contain letters, digits, dot, underscore and hyphen");
    }
    return id;
  }

  private static String authorName(String value) {
    var name = text(value, "name", MAX_AUTHOR_NAME, false);
    if (name.codePoints().anyMatch(Character::isISOControl)) {
      throw new IllegalArgumentException("name contains control characters");
    }
    return name;
  }

  /** The stored file is named by its id; this is only the label the page and Content-Disposition show. */
  private static String displayName(String name) {
    var base = name == null ? "" : name.replaceAll("[\\\\/\\p{Cntrl}]", "_").strip();
    if (base.isBlank()) {
      return "image";
    }
    return base.length() > 120 ? base.substring(0, 120) : base;
  }

  private static byte[] head(MultipartFile upload) {
    try (InputStream input = upload.getInputStream()) {
      return input.readNBytes(12);
    } catch (IOException e) {
      throw new IllegalStateException("cannot read image: " + e.getMessage(), e);
    }
  }

  /** Magic bytes decide the format; the multipart content type and the file name are not trusted. */
  private enum ImageType {
    png("image/png", "png"),
    jpeg("image/jpeg", "jpg"),
    gif("image/gif", "gif"),
    webp("image/webp", "webp");

    private final String mime;
    private final String extension;

    ImageType(String mime, String extension) {
      this.mime = mime;
      this.extension = extension;
    }

    String mime() {
      return mime;
    }

    String extension() {
      return extension;
    }

    static ImageType detect(byte[] head) {
      if (head.length >= 8
          && (head[0] & 0xff) == 0x89
          && head[1] == 'P'
          && head[2] == 'N'
          && head[3] == 'G'
          && (head[4] & 0xff) == 0x0d
          && (head[5] & 0xff) == 0x0a
          && (head[6] & 0xff) == 0x1a
          && (head[7] & 0xff) == 0x0a) {
        return png;
      }
      if (head.length >= 3
          && (head[0] & 0xff) == 0xff
          && (head[1] & 0xff) == 0xd8
          && (head[2] & 0xff) == 0xff) {
        return jpeg;
      }
      if (head.length >= 6
          && ascii(head, 0, 3).equals("GIF")
          && head[3] == '8'
          && (head[4] == '7' || head[4] == '9')
          && head[5] == 'a') {
        return gif;
      }
      if (head.length >= 12
          && ascii(head, 0, 4).equals("RIFF")
          && ascii(head, 8, 4).equals("WEBP")) {
        return webp;
      }
      return null;
    }

    private static String ascii(byte[] bytes, int offset, int length) {
      return new String(bytes, offset, length, StandardCharsets.US_ASCII);
    }
  }
}
