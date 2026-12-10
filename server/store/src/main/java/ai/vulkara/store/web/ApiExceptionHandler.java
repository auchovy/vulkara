package ai.vulkara.store.web;

import ai.vulkara.store.bundle.PackageException;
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
