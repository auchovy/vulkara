package ai.vulkara.store.web;

import ai.vulkara.store.artifact.Artifact;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.Instant;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.NoSuchElementException;
import java.util.function.LongConsumer;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpRange;
import org.springframework.http.HttpStatus;
import org.springframework.web.context.request.ServletWebRequest;

/**
 * One artifact file over HTTP: the whole thing, one byte range, or a 304.
 *
 * <p>Range is what makes a download resumable and what lets one client pull the same file over several connections.
 * The body is streamed straight from the file on disk either way, so a range costs only the bytes it names. The
 * validator is the artifact's own sha256, and an artifact file never changes behind a row, so a resumed download
 * cannot splice two builds together.
 *
 * <p>The response is written here rather than returned as a {@code ResponseEntity}: the range body and the full body
 * are different types, and a file server has no business guessing at its own headers.
 */
public final class Downloads {

  /** One buffer per connection: 128KB keeps syscalls rare without holding too much heap across 400 threads. */
  private static final int BUFFER = 128 * 1024;

  private Downloads() {}

  public static void write(
      Artifact artifact,
      HttpServletRequest request,
      HttpServletResponse response,
      Transfers transfers)
      throws IOException {
    var path = Path.of(artifact.storagePath());
    if (!Files.isReadable(path)) {
      throw new NoSuchElementException("file is missing: " + artifact.fileName());
    }

    var length = size(path);
    var lastModified = lastModified(path);
    var etag = "\"" + artifact.sha256() + "\"";
    var range = requestedRange(request, etag, lastModified);

    response.setHeader(HttpHeaders.ETAG, etag);
    response.setDateHeader(HttpHeaders.LAST_MODIFIED, lastModified.toEpochMilli());
    // A client is told up front that it may ask for a piece, not left to guess from a 206 later.
    response.setHeader(HttpHeaders.ACCEPT_RANGES, "bytes");
    response.setHeader(
        HttpHeaders.CONTENT_DISPOSITION,
        ContentDisposition.attachment()
            .filename(artifact.fileName(), StandardCharsets.UTF_8)
            .build()
            .toString());

    // A client that already holds these bytes revalidates instead of downloading them again.
    if (new ServletWebRequest(request, response).checkNotModified(etag, lastModified.toEpochMilli())) {
      return;
    }

    long start = 0;
    long count = length;
    if (range != null) {
      start = range.getRangeStart(length);
      var end = range.getRangeEnd(length);
      if (start > end || start >= length) {
        // 416 has to name the real length, otherwise the client cannot tell what it may still ask for.
        response.setStatus(HttpServletResponse.SC_REQUESTED_RANGE_NOT_SATISFIABLE);
        response.setHeader(HttpHeaders.CONTENT_RANGE, "bytes */" + length);
        return;
      }
      count = end - start + 1;
      response.setStatus(HttpServletResponse.SC_PARTIAL_CONTENT);
      response.setHeader(HttpHeaders.CONTENT_RANGE, "bytes " + start + "-" + end + "/" + length);
    } else {
      response.setStatus(HttpServletResponse.SC_OK);
    }

    response.setContentType("application/octet-stream");
    response.setContentLengthLong(count);

    // A HEAD request is answered with the headers alone; never read a gigabyte to throw it away.
    if ("HEAD".equals(request.getMethod())) {
      return;
    }

    // Registered only once the body is going to be streamed: a HEAD, a 304 and a 416 move no file bytes.
    var transfer = transfers.begin(artifact, request.getRemoteAddr(), start, count, length);
    try (var input = Files.newInputStream(path, StandardOpenOption.READ)) {
      input.skipNBytes(start);
      copy(input, response.getOutputStream(), count, transfer::advance);
    } catch (IOException e) {
      // A download that stops early is the client hanging up; once the headers are gone there is nobody to tell.
      if (!response.isCommitted()) {
        throw e;
      }
    } finally {
      transfers.finish(transfer);
    }
  }

  /**
   * The one range to answer, or null for the whole file. A malformed header, an unknown unit, or several ranges at
   * once all fall back to the full body: HTTP allows ignoring Range, and a client that sent them still gets the
   * bytes. Several ranges would need a multipart/byteranges body for no gain — a client that wants pieces opens one
   * connection per piece.
   */
  private static HttpRange requestedRange(
      HttpServletRequest request, String etag, Instant lastModified) {
    var header = request.getHeader(HttpHeaders.RANGE);
    if (header == null
        || header.isBlank()
        || !ifRangeMatches(request.getHeader(HttpHeaders.IF_RANGE), etag, lastModified)) {
      return null;
    }

    List<HttpRange> ranges;
    try {
      ranges = HttpRange.parseRanges(header);
    } catch (IllegalArgumentException e) {
      return null;
    }

    return ranges.size() == 1 ? ranges.getFirst() : null;
  }

  /**
   * `If-Range` names the build the first chunks came from. Continuing against a different build would produce a file
   * that is neither, so a mismatch sends the whole current file instead.
   */
  private static boolean ifRangeMatches(String ifRange, String etag, Instant lastModified) {
    if (ifRange == null || ifRange.isBlank()) {
      return true;
    }

    var validator = ifRange.strip();
    if (validator.startsWith("\"") || validator.startsWith("W/")) {
      return validator.equals(etag);
    }

    try {
      return !ZonedDateTime.parse(validator, DateTimeFormatter.RFC_1123_DATE_TIME)
          .toInstant()
          .isBefore(lastModified);
    } catch (DateTimeParseException e) {
      return false;
    }
  }

  private static void copy(
      InputStream input, OutputStream output, long count, LongConsumer sent) throws IOException {
    var buffer = new byte[BUFFER];
    var remaining = count;
    while (remaining > 0) {
      var read = input.read(buffer, 0, (int) Math.min(buffer.length, remaining));
      if (read < 0) {
        return;
      }
      output.write(buffer, 0, read);
      sent.accept(read);
      remaining -= read;
    }
  }

  private static long size(Path path) {
    try {
      return Files.size(path);
    } catch (IOException e) {
      throw new NoSuchElementException("file is missing: " + path.getFileName());
    }
  }

  /** HTTP dates carry whole seconds, so the validator has to be cut the same way or If-Range never matches. */
  private static Instant lastModified(Path path) {
    try {
      return Files.getLastModifiedTime(path).toInstant().truncatedTo(ChronoUnit.SECONDS);
    } catch (IOException e) {
      throw new NoSuchElementException("file is missing: " + path.getFileName());
    }
  }
}
