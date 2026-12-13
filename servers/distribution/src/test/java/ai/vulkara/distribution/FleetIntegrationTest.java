package ai.vulkara.distribution;

import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.not;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest
@AutoConfigureMockMvc
class FleetIntegrationTest {

  private static final String AUTH = "Bearer fleet-token";

  static final Path DATA = tempDirectory();

  @DynamicPropertySource
  static void properties(DynamicPropertyRegistry registry) {
    registry.add("distribution.data-dir", DATA::toString);
    registry.add("spring.datasource.url", () -> "jdbc:sqlite:" + DATA.resolve("test.db"));
    registry.add("spring.datasource.driver-class-name", () -> "org.sqlite.JDBC");
    registry.add("distribution.admin-token", () -> "test-token");
    registry.add("distribution.fleet-token", () -> "fleet-token");
  }

  @Autowired MockMvc mvc;

  @Test
  void registersMachinesAndReportsThemOnHeartbeat() throws Exception {
    register("mac-a", "MacBook Pro");

    mvc.perform(
            post("/api/v1/fleet/machines/mac-a/heartbeat")
                .header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.machines[?(@.id == 'mac-a')].name", hasItem("MacBook Pro")));
  }

  @Test
  void carriesASessionFromOneMachineToTheOther() throws Exception {
    register("mac-src", "Source");
    register("mac-dst", "Target");

    mvc.perform(
            post("/api/v1/fleet/shares")
                .header(HttpHeaders.AUTHORIZATION, AUTH)
                .header("X-Vulkara-Machine", "mac-src")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    """
                    {
                      "id": "share-one",
                      "target": "mac-dst",
                      "sessionID": "ses_one",
                      "title": "移动端崩溃排查",
                      "sessions": [{ "id": "ses_one", "messages": [] }]
                    }
                    """))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.id").value("share-one"));

    mvc.perform(
            post("/api/v1/fleet/machines/mac-dst/heartbeat")
                .header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.incoming[?(@.id == 'share-one')].sessionID", hasItem("ses_one")))
        .andExpect(jsonPath("$.incoming[?(@.id == 'share-one')].title", hasItem("移动端崩溃排查")));

    mvc.perform(
            get("/api/v1/fleet/shares/share-one")
                .header(HttpHeaders.AUTHORIZATION, AUTH)
                .header("X-Vulkara-Machine", "mac-dst"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("pending"))
        .andExpect(jsonPath("$.sessions[0].id").value("ses_one"));

    mvc.perform(
            post("/api/v1/fleet/shares/share-one/result")
                .header(HttpHeaders.AUTHORIZATION, AUTH)
                .header("X-Vulkara-Machine", "mac-dst")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"status\":\"imported\",\"sessionID\":\"ses_local\"}"))
        .andExpect(status().isNoContent());

    // 终态不再回传正文，只留结论。
    mvc.perform(
            get("/api/v1/fleet/shares/share-one")
                .header(HttpHeaders.AUTHORIZATION, AUTH)
                .header("X-Vulkara-Machine", "mac-src"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("imported"))
        .andExpect(jsonPath("$.sessions").doesNotExist());
  }

  @Test
  void replaysTheSameShareIdWithoutStoringItTwice() throws Exception {
    register("mac-idem-src", "Source");
    register("mac-idem-dst", "Target");

    var body =
        """
        {
          "id": "share-idem",
          "target": "mac-idem-dst",
          "sessionID": "ses_idem",
          "sessions": []
        }
        """;

    mvc.perform(
            post("/api/v1/fleet/shares")
                .header(HttpHeaders.AUTHORIZATION, AUTH)
                .header("X-Vulkara-Machine", "mac-idem-src")
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isCreated());

    mvc.perform(
            post("/api/v1/fleet/shares")
                .header(HttpHeaders.AUTHORIZATION, AUTH)
                .header("X-Vulkara-Machine", "mac-idem-src")
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.id").value("share-idem"));
  }

  @Test
  void refusesTheWrongMachinesAndTheWrongToken() throws Exception {
    register("mac-owner", "Owner");
    register("mac-other", "Other");

    mvc.perform(
            post("/api/v1/fleet/shares")
                .header(HttpHeaders.AUTHORIZATION, AUTH)
                .header("X-Vulkara-Machine", "mac-owner")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    """
                    { "id": "share-private", "target": "mac-other", "sessionID": "ses_p", "sessions": [] }
                    """))
        .andExpect(status().isCreated());

    // 第三台机器既不是 source 也不是 target。
    register("mac-stranger", "Stranger");
    mvc.perform(
            get("/api/v1/fleet/shares/share-private")
                .header(HttpHeaders.AUTHORIZATION, AUTH)
                .header("X-Vulkara-Machine", "mac-stranger"))
        .andExpect(status().isForbidden());

    // 只有 target 能写结果。
    mvc.perform(
            post("/api/v1/fleet/shares/share-private/result")
                .header(HttpHeaders.AUTHORIZATION, AUTH)
                .header("X-Vulkara-Machine", "mac-owner")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"status\":\"imported\"}"))
        .andExpect(status().isForbidden());

    // 发给自己不行，发给没注册的机器也不行。
    mvc.perform(
            post("/api/v1/fleet/shares")
                .header(HttpHeaders.AUTHORIZATION, AUTH)
                .header("X-Vulkara-Machine", "mac-owner")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                    { "target": "mac-owner", "sessionID": "ses_x", "sessions": [] }
                    """))
        .andExpect(status().isBadRequest());

    mvc.perform(
            post("/api/v1/fleet/shares")
                .header(HttpHeaders.AUTHORIZATION, AUTH)
                .header("X-Vulkara-Machine", "mac-owner")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                    { "target": "mac-ghost", "sessionID": "ses_x", "sessions": [] }
                    """))
        .andExpect(status().isNotFound());

    // 路径与 header 不一致。
    mvc.perform(
            put("/api/v1/fleet/machines/mac-owner")
                .header(HttpHeaders.AUTHORIZATION, AUTH)
                .header("X-Vulkara-Machine", "mac-other")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"name\":\"Owner\"}"))
        .andExpect(status().isBadRequest());

    // 别拿 download token 冒充 fleet token。
    mvc.perform(
            post("/api/v1/fleet/machines/mac-owner/heartbeat")
                .header(HttpHeaders.AUTHORIZATION, "Bearer test-token"))
        .andExpect(status().isUnauthorized());
  }

  private void register(String id, String name) throws Exception {
    mvc.perform(
            put("/api/v1/fleet/machines/" + id)
                .header(HttpHeaders.AUTHORIZATION, AUTH)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"name\":\"" + name + "\",\"version\":\"0.1.0\",\"platform\":\"darwin\"}"))
        .andExpect(status().isNoContent());
  }

  private static Path tempDirectory() {
    try {
      return Files.createTempDirectory("vulkara-fleet-test");
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }
}
