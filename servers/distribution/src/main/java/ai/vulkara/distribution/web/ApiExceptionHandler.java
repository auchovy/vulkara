package ai.vulkara.distribution.web;

import ai.vulkara.distribution.bundle.PackageException;
import java.util.Map;
import java.util.NoSuchElementException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.TypeMismatchException;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

@RestControllerAdvice
public class ApiExceptionHandler {

  private static final Logger log = LoggerFactory.getLogger(ApiExceptionHandler.class);

  @ExceptionHandler(PackageException.class)
  ResponseEntity<Map<String, String>> rejected(PackageException error) {
    return ResponseEntity.badRequest().body(error(error.getMessage()));
  }

  @ExceptionHandler(NoSuchElementException.class)
  ResponseEntity<Map<String, String>> notFound(NoSuchElementException error) {
    return ResponseEntity.status(HttpStatus.NOT_FOUND).body(error(error.getMessage()));
  }

  /** A missing static file is an ordinary 404, not an internal error. */
  @ExceptionHandler(NoResourceFoundException.class)
  ResponseEntity<Map<String, String>> missingResource(NoResourceFoundException error) {
    return ResponseEntity.status(HttpStatus.NOT_FOUND).body(error("not found"));
  }

  /** A file over the configured limit is the caller's mistake, and the reason has to say so. */
  @ExceptionHandler(MaxUploadSizeExceededException.class)
  ResponseEntity<Map<String, String>> tooLarge(MaxUploadSizeExceededException error) {
    return ResponseEntity.status(HttpStatus.PAYLOAD_TOO_LARGE)
        .body(error("file exceeds the 1024MB upload limit"));
  }

  /** A status the service chose itself, such as a 409 for a version that is already published. */
  @ExceptionHandler(ResponseStatusException.class)
  ResponseEntity<Map<String, String>> status(ResponseStatusException error) {
    return ResponseEntity.status(error.getStatusCode()).body(error(error.getReason()));
  }

  @ExceptionHandler({
    IllegalArgumentException.class,
    TypeMismatchException.class,
    HttpMessageNotReadableException.class
  })
  ResponseEntity<Map<String, String>> badRequest(Exception error) {
    return ResponseEntity.badRequest().body(error(error.getMessage()));
  }

  @ExceptionHandler(Exception.class)
  ResponseEntity<Map<String, String>> unexpected(Exception error) {
    log.error("unhandled store error", error);
    return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).body(error("internal error"));
  }

  private static Map<String, String> error(String message) {
    return Map.of("error", message == null || message.isBlank() ? "error" : message);
  }
}
