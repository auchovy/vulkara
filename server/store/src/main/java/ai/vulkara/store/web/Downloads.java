package ai.vulkara.store.web;

import ai.vulkara.store.artifact.Artifact;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.NoSuchElementException;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;

public final class Downloads {

  private Downloads() {}

  public static ResponseEntity<Resource> file(Artifact artifact) {
    var path = Path.of(artifact.storagePath());
    if (!Files.isReadable(path)) {
      throw new NoSuchElementException("file is missing: " + artifact.fileName());
    }

    return ResponseEntity.ok()
        .contentType(MediaType.APPLICATION_OCTET_STREAM)
        .contentLength(artifact.size())
        .header(
            HttpHeaders.CONTENT_DISPOSITION,
            ContentDisposition.attachment()
                .filename(artifact.fileName(), StandardCharsets.UTF_8)
                .build()
                .toString())
        .body(new FileSystemResource(path));
  }
}
