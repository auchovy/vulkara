package ai.vulkara.store;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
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
class AppMirrorIntegrationTest {

  private static final String AUTH = "Bearer mirror-token";

  static final Path DATA = tempDirectory();

  @DynamicPropertySource
  static void properties(DynamicPropertyRegistry registry) {
    registry.add("store.data-dir", DATA::toString);
    registry.add("spring.datasource.url", () -> "jdbc:sqlite:" + DATA.resolve("test.db"));
    registry.add("spring.datasource.driver-class-name", () -> "org.sqlite.JDBC");
    registry.add("store.admin-token", () -> "mirror-token");
    registry.add("store.download-token", () -> "mirror-token");
  }

  @Autowired MockMvc mvc;

  @Test
  void offersEveryHostForThePlatform() throws Exception {
    create("阿里云", "darwin-arm64", "3.6.0", "https://mirror.example.com/arm64.dmg", 201);
    create("腾讯云", "darwin-arm64", "3.6.0", "https://store.example.com/arm64.dmg", 201);

    mvc.perform(get("/api/v1/apps/latest"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[?(@.platform == 'darwin-arm64')].version").value(org.hamcrest.Matchers.contains("3.6.0")))
        .andExpect(
            jsonPath("$[?(@.platform == 'darwin-arm64')].nodes[*].name")
                .value(org.hamcrest.Matchers.contains("阿里云", "腾讯云")))
        // 老客户端读 url，仍然拿到一个可用的地址。
        .andExpect(
            jsonPath("$[?(@.platform == 'darwin-arm64')].url")
                .value(org.hamcrest.Matchers.contains("https://mirror.example.com/arm64.dmg")));
  }

  @Test
  void takesTheNewestVersionAcrossMirrorsAndUploads() throws Exception {
    create("旧节点", "darwin-x64", "3.5.0", "https://old.example.com/x64.dmg", 201);
    create("新节点", "darwin-x64", "3.6.0", "https://new.example.com/x64.dmg", 201);

    mvc.perform(get("/api/v1/apps/latest"))
        .andExpect(jsonPath("$[?(@.platform == 'darwin-x64')].version").value(org.hamcrest.Matchers.contains("3.6.0")))
        .andExpect(
            jsonPath("$[?(@.platform == 'darwin-x64')].nodes[*].name")
                .value(org.hamcrest.Matchers.contains("新节点")));
  }

  @Test
  void namesTheFileAnAddressServesWhenNothingWasUploadedHere() throws Exception {
    var body =
        create("镜像", "darwin-x64", "9.0.0", "https://cdn.example.com/builds/vulkara-9.dmg?v=2", 201);
    var id = com.jayway.jsonpath.JsonPath.read(body, "$.id");

    mvc.perform(get("/api/v1/apps/latest"))
        .andExpect(
            jsonPath("$[?(@.platform == 'darwin-x64')].file")
                .value(org.hamcrest.Matchers.contains("vulkara-9.dmg")))
        .andExpect(
            jsonPath("$[?(@.platform == 'darwin-x64')].size")
                .value(org.hamcrest.Matchers.contains(0)));

    mvc.perform(delete("/api/admin/mirrors/" + id).header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(status().isNoContent());
  }

  @Test
  void historyKeepsOlderBuildsAndLeavesOutTheNewest() throws Exception {
    var older =
        create("旧版", "darwin-x64", "8.0.0", "https://old.example.com/v8.dmg", 201);
    var newer =
        create("新版", "darwin-x64", "8.1.0", "https://new.example.com/v8.dmg", 201);

    mvc.perform(get("/api/v1/apps/latest/history"))
        .andExpect(
            jsonPath("$[?(@.platform == 'darwin-x64' && @.version == '8.0.0')].nodes[*].name")
                .value(org.hamcrest.Matchers.contains("旧版")))
        // 最新版仍然是页面上的下载按钮，不在历史里重复。
        .andExpect(jsonPath("$[?(@.platform == 'darwin-x64' && @.version == '8.1.0')]").isEmpty());

    for (var id :
        java.util.List.of(
            com.jayway.jsonpath.JsonPath.<String>read(older, "$.id"),
            com.jayway.jsonpath.JsonPath.<String>read(newer, "$.id"))) {
      mvc.perform(delete("/api/admin/mirrors/" + id).header(HttpHeaders.AUTHORIZATION, AUTH))
          .andExpect(status().isNoContent());
    }
  }

  @Test
  void hidesAnUnpublishedHost() throws Exception {
    var body = create("临时节点", "win-x64", "3.6.0", "https://temp.example.com/setup.exe", 201);
    var id = com.jayway.jsonpath.JsonPath.read(body, "$.id");

    mvc.perform(
            patch("/api/admin/mirrors/" + id)
                .header(HttpHeaders.AUTHORIZATION, AUTH)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"published\":false}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.published").value(false));

    mvc.perform(get("/api/v1/apps/latest"))
        .andExpect(jsonPath("$[?(@.platform == 'win-x64')]").isEmpty());
  }

  @Test
  void refusesAbadAddressAndAnUnknownPlatform() throws Exception {
    create("坏地址", "darwin-arm64", "3.6.0", "file:///etc/passwd", 400);
    create("目录地址", "darwin-arm64", "3.6.0", "https://x.example.com/builds/", 400);
    create("坏平台", "linux-s390x", "3.6.0", "https://x.example.com/a.dmg", 400);
  }

  @Test
  void deletesAndReportsMissing() throws Exception {
    var body = create("待删", "darwin-arm64", "3.7.0", "https://gone.example.com/a.dmg", 201);
    var id = com.jayway.jsonpath.JsonPath.read(body, "$.id");

    mvc.perform(delete("/api/admin/mirrors/" + id).header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(status().isNoContent());

    mvc.perform(delete("/api/admin/mirrors/" + id).header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(status().isNotFound());
  }

  private String create(String name, String platform, String version, String url, int expected)
      throws Exception {
    var response =
        mvc.perform(
                post("/api/admin/mirrors")
                    .header(HttpHeaders.AUTHORIZATION, AUTH)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        { "channel": "latest", "platform": "%s", "version": "%s", "name": "%s", "url": "%s" }
                        """
                            .formatted(platform, version, name, url)))
            .andExpect(status().is(expected))
            .andReturn();

    return response.getResponse().getContentAsString();
  }

  private static Path tempDirectory() {
    try {
      return Files.createTempDirectory("vulkara-mirror-test");
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }
}
