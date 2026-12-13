package ai.vulkara.distribution.web;

import ai.vulkara.distribution.fleet.FleetService;
import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Cross-machine session handoff. The store is a rendezvous: it holds a package until the target says what happened,
 * then forgets the body. Every route here sits behind {@link ai.vulkara.distribution.security.FleetTokenFilter}.
 */
@RestController
@RequestMapping("/api/v1/fleet")
public class FleetController {

  private static final String MACHINE = "X-Vulkara-Machine";

  private final FleetService service;

  public FleetController(FleetService service) {
    this.service = service;
  }

  @PutMapping("/machines/{machineID}")
  public ResponseEntity<Void> register(
      @PathVariable String machineID,
      @RequestHeader(value = MACHINE, required = false) String header,
      @RequestBody Register body) {
    sameMachine(machineID, header);
    service.register(machineID, body.name(), body.version(), body.platform());
    return ResponseEntity.noContent().build();
  }

  @PostMapping("/machines/{machineID}/heartbeat")
  public Map<String, Object> heartbeat(
      @PathVariable String machineID,
      @RequestHeader(value = MACHINE, required = false) String header) {
    sameMachine(machineID, header);
    return service.heartbeat(machineID);
  }

  @PostMapping("/shares")
  public ResponseEntity<Map<String, String>> share(
      @RequestHeader(MACHINE) String machine, @RequestBody byte[] body, HttpServletRequest request) {
    var created = service.create(machine, body, request.getContentLengthLong());
    return ResponseEntity.status(created.created() ? HttpStatus.CREATED : HttpStatus.OK)
        .body(Map.of("id", created.id()));
  }

  @GetMapping("/shares/{shareID}")
  public Map<String, Object> share(
      @RequestHeader(MACHINE) String machine, @PathVariable String shareID) {
    return service.read(shareID, machine);
  }

  @PostMapping("/shares/{shareID}/result")
  public ResponseEntity<Void> result(
      @RequestHeader(MACHINE) String machine,
      @PathVariable String shareID,
      @RequestBody Result body) {
    service.result(shareID, machine, body.status(), body.sessionID(), body.error());
    return ResponseEntity.noContent().build();
  }

  /** A request that names a machine twice must not name two different ones. */
  private static void sameMachine(String path, String header) {
    if (header != null && !header.isBlank() && !header.equals(path)) {
      throw new IllegalArgumentException("X-Vulkara-Machine does not match the machine in the path");
    }
  }

  public record Register(String name, String version, String platform) {}

  public record Result(String status, String sessionID, String error) {}
}
