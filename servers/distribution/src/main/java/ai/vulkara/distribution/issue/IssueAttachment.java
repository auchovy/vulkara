package ai.vulkara.distribution.issue;

import java.time.Instant;

/** One stored screenshot. {@code storagePath} is server-side only and never leaves the API. */
public record IssueAttachment(
    String id,
    String fileName,
    String mime,
    String storagePath,
    String sha256,
    long size,
    Instant createdAt) {}
