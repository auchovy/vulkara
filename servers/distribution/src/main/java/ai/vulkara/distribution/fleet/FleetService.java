package ai.vulkara.distribution.fleet;

import ai.vulkara.distribution.DistributionProperties;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.PostConstruct;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.NoSuchElementException;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

/**
 * Rendezvous for moving one session between two of the user's machines. The token is shared by the fleet, so the
 * machine id is a claim the caller makes; the access rules here stop accidental cross-reads, not a hostile holder.
 *
 * <p>The package body is written beside the index and never parsed beyond the fields the list needs. A finished or
 * expired package loses its body immediately; only the row that says what happened stays, for a day.
 */
@Service
public class FleetService {

  /** One package is a session tree; 32 MB is already far more than a long conversation. */
  public static final long MAX_PACKAGE_BYTES = 32L * 1024 * 1024;

  private static final Duration TTL = Duration.ofHours(24);
  private static final int LIST_LIMIT = 50;
  private static final int TITLE_MAX = 200;

  private final FleetRepository repository;
  private final ObjectMapper json;
  private final Path shares;

  public FleetService(FleetRepository repository, DistributionProperties properties, ObjectMapper json) {
    this.repository = repository;
    this.json = json;
    this.shares =
        Path.of(properties.dataDir()).toAbsolutePath().normalize().resolve("files/fleet/shares");
  }

  @PostConstruct
  void prepare() throws IOException {
    Files.createDirectories(shares);
    sweep();
  }

  /** A package nobody picked up, or a finished one nobody will ask about again, goes away with its body. */
  @Scheduled(fixedDelay = 3_600_000)
  public void sweep() {
    for (var share : repository.createdBefore(Instant.now().minus(TTL))) {
      deleteBody(share.id());
      repository.deleteShare(share.id());
    }
  }

  public void register(String id, String name, String version, String platform) {
    var label = name == null || name.isBlank() ? id : name.strip();

    repository.upsertMachine(
        new FleetMachine(
            id,
            label.length() > 80 ? label.substring(0, 80) : label,
            version == null ? "" : version.strip(),
            platform == null ? "" : platform.strip(),
            Instant.now()));
  }

  public Map<String, Object> heartbeat(String id) {
    var now = Instant.now();
    repository.touchMachine(id, now);

    var machines = new ArrayList<Map<String, Object>>();
    for (var machine : repository.machines()) {
      machines.add(
          Map.of(
              "id", machine.id(),
              "name", machine.name(),
              "version", machine.version(),
              "platform", machine.platform(),
              "lastSeen", machine.lastSeen().toString()));
    }

    return Map.of(
        "machines", machines,
        "incoming", views(repository.incoming(id, LIST_LIMIT)),
        "outgoing", views(repository.outgoing(id, LIST_LIMIT)));
  }

  /** The caller's machine writes a package for another one. Replaying the same id returns the first package. */
  public Created create(String caller, byte[] body, long declaredLength) {
    if (declaredLength > MAX_PACKAGE_BYTES || body.length > MAX_PACKAGE_BYTES) {
      throw new ResponseStatusException(
          HttpStatus.PAYLOAD_TOO_LARGE, "a session package is limited to 32MB");
    }

    JsonNode node;
    try {
      node = json.readTree(body);
    } catch (IOException e) {
      throw new IllegalArgumentException("session package is not valid JSON");
    }

    var target = text(node, "target");
    var sessionId = text(node, "sessionID");
    var sessions = node.get("sessions");

    if (target == null) throw new IllegalArgumentException("target is required");
    if (target.equals(caller)) {
      throw new IllegalArgumentException("a machine cannot share a session with itself");
    }
    if (sessionId == null) throw new IllegalArgumentException("sessionID is required");
    if (sessions == null || !sessions.isArray()) {
      throw new IllegalArgumentException("sessions must be an array");
    }
    if (repository.machine(target).isEmpty()) {
      throw new NoSuchElementException("machine is not registered: " + target);
    }

    var id = text(node, "id");
    if (id == null) id = java.util.UUID.randomUUID().toString();
    segment(id, "share id");

    var title = text(node, "title");
    if (title == null) title = sessionId;
    if (title.length() > TITLE_MAX) title = title.substring(0, TITLE_MAX);

    var now = Instant.now();
    var share =
        new FleetShare(
            id, caller, target, sessionId, title, FleetShare.PENDING, null, now, now);

    var created = repository.insertShareIfAbsent(share);
    if (created) writeBody(id, sessions);

    return new Created(id, created);
  }

  /** The id the caller asked for, or the one the store generated for this package. */
  public record Created(String id, boolean created) {}

  /** The package while it waits; once it has a result the caller only learns how it went. */
  public Map<String, Object> read(String id, String caller) {
    var share =
        repository
            .share(id)
            .orElseThrow(() -> new NoSuchElementException("share not found: " + id));

    if (!share.sourceId().equals(caller) && !share.targetId().equals(caller)) {
      throw new ResponseStatusException(HttpStatus.FORBIDDEN, "this machine cannot read " + id);
    }

    var view = new LinkedHashMap<String, Object>();
    view.put("id", share.id());
    view.put("source", machineRef(share.sourceId()));
    view.put("target", machineRef(share.targetId()));
    view.put("status", share.status());
    view.put("sessionID", share.sessionId());
    if (share.error() != null) view.put("error", share.error());

    if (FleetShare.PENDING.equals(share.status())) {
      view.put("sessions", readBody(id));
    }

    return view;
  }

  public void result(String id, String caller, String status, String sessionId, String error) {
    if (!"imported".equals(status) && !"failed".equals(status)) {
      throw new IllegalArgumentException("status must be imported or failed");
    }

    var share =
        repository
            .share(id)
            .orElseThrow(() -> new NoSuchElementException("share not found: " + id));

    if (!share.targetId().equals(caller)) {
      throw new ResponseStatusException(HttpStatus.FORBIDDEN, "only the target can report " + id);
    }

    if (!FleetShare.PENDING.equals(share.status())) {
      // 同一个终态重复上报当作成功；换了结论才算冲突。
      if (share.status().equals(status)) return;
      throw new ResponseStatusException(
          HttpStatus.CONFLICT, "share already finished as " + share.status());
    }

    repository.setStatus(
        id,
        status,
        error == null || error.isBlank() ? null : error,
        sessionId == null || sessionId.isBlank() ? share.sessionId() : sessionId,
        Instant.now());
    deleteBody(id);
  }

  private List<Map<String, Object>> views(List<FleetShare> shares) {
    return shares.stream()
        .map(
            share ->
                Map.<String, Object>of(
                    "id", share.id(),
                    "source", machineRef(share.sourceId()),
                    "target", machineRef(share.targetId()),
                    "sessionID", share.sessionId(),
                    "title", share.title(),
                    "status", share.status(),
                    "createdAt", share.createdAt().toString()))
        .toList();
  }

  private Map<String, String> machineRef(String id) {
    return repository
        .machine(id)
        .map(machine -> Map.of("id", machine.id(), "name", machine.name()))
        .orElseGet(() -> Map.of("id", id, "name", id));
  }

  private void writeBody(String id, JsonNode sessions) {
    try {
      Files.write(shares.resolve(id + ".json"), json.writeValueAsBytes(sessions));
    } catch (IOException e) {
      throw new IllegalStateException("cannot store the session package");
    }
  }

  private JsonNode readBody(String id) {
    var file = shares.resolve(id + ".json");
    if (!Files.isReadable(file)) throw new NoSuchElementException("session package is gone: " + id);
    try {
      return json.readTree(Files.readAllBytes(file));
    } catch (IOException e) {
      throw new IllegalStateException("cannot read the session package");
    }
  }

  private void deleteBody(String id) {
    try {
      Files.deleteIfExists(shares.resolve(id + ".json"));
    } catch (IOException ignored) {
      // 文件删不掉也不影响记录已经结束，下次清理还会再试。
    }
  }

  private static String text(JsonNode node, String field) {
    var value = node.get(field);
    if (value == null || !value.isTextual()) return null;
    var trimmed = value.asText().strip();
    return trimmed.isEmpty() ? null : trimmed;
  }

  private static void segment(String value, String label) {
    if (!value.matches("[A-Za-z0-9][A-Za-z0-9._-]*")) {
      throw new IllegalArgumentException(label + " may only contain letters, digits, dot, underscore and hyphen");
    }
  }
}
