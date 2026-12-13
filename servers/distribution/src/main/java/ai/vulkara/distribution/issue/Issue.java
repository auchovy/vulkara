package ai.vulkara.distribution.issue;

import java.time.Instant;

/**
 * One public issue and its discussion. Descriptions and replies stay raw Markdown; the page renders them, so the API
 * never has to trust or sanitize HTML.
 *
 * <p>{@code type} is {@code bug}, {@code suggestion} or {@code other}; {@code status} is {@code open} or {@code closed}
 * and only the store admin token may change it.
 */
public record Issue(
    String id,
    String title,
    String description,
    String type,
    String status,
    String authorId,
    String authorName,
    Instant createdAt) {

  public record Summary(
      String id,
      String title,
      String type,
      String status,
      String authorId,
      String authorName,
      int commentCount,
      Instant createdAt) {}

  /** Replies are read as their own paged resource, so the comment list is not part of the issue body. */
  public record Comment(
      String id, String body, String parentId, String authorId, String authorName, Instant createdAt) {}

  /** A screenshot uploaded from the composer. The URL is what the Markdown image points at. */
  public record Attachment(String id, String fileName, String url, long size) {}
}
