package ai.vulkara.store;

import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.hasSize;
import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import org.apache.commons.compress.archivers.tar.TarArchiveEntry;
import org.apache.commons.compress.archivers.tar.TarArchiveOutputStream;
import org.apache.commons.compress.compressors.gzip.GzipCompressorOutputStream;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpHeaders;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest
@AutoConfigureMockMvc
class StoreIntegrationTest {

  private static final String AUTH = "Bearer test-token";

  static final Path DATA = tempDirectory();

  @DynamicPropertySource
  static void properties(DynamicPropertyRegistry registry) {
    registry.add("store.data-dir", DATA::toString);
    registry.add("spring.datasource.url", () -> "jdbc:sqlite:" + DATA.resolve("test.db"));
    registry.add("spring.datasource.driver-class-name", () -> "org.sqlite.JDBC");
    registry.add("store.admin-token", () -> "test-token");
    registry.add("store.download-token", () -> "test-token");
  }

  @Autowired MockMvc mvc;

  @Test
  void publishesAPluginAndServesItsBundle() throws Exception {
    var bytes = vix("test.plugin", "1.0.0");

    mvc.perform(
            multipart("/api/admin/artifacts")
                .file(
                    new MockMultipartFile(
                        "file", "test.plugin-1.0.0.vix", "application/octet-stream", bytes))
                .param("kind", "plugin")
                .header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.artifactId").value("test.plugin"));

    mvc.perform(get("/api/v1/catalog"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.plugins[?(@.id == 'test.plugin')].versions[0].version", hasItem("1.0.0")))
        .andExpect(jsonPath("$.plugins[?(@.id == 'test.plugin')].display.name", hasItem("Test plugin")));

    var response =
        mvc.perform(get("/api/v1/plugins/test.plugin/1.0.0/bundle").param("token", "test-token"))
            .andExpect(status().isOk())
            .andReturn();

    assertArrayEquals(bytes, response.getResponse().getContentAsByteArray());
  }

  @Test
  void publishesASkillWithItsBodyAndIcon() throws Exception {
    // 图标只从 frontmatter 取，服务端不再接收单独的 icon 文件。
    var markdown =
        """
        ---
        name: Creator
        description: Build a plugin
        category: developer-tools
        icon: "<svg />"
        ---

        # Body
        """;

    mvc.perform(
            multipart("/api/admin/artifacts")
                .file(
                    new MockMultipartFile(
                        "file", "SKILL.md", "text/markdown", markdown.getBytes(StandardCharsets.UTF_8)))
                .param("kind", "skill")
                .param("id", "creator")
                .param("version", "1.0.0")
                .header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(status().isOk());

    mvc.perform(get("/api/v1/catalog"))
        .andExpect(jsonPath("$.skills[?(@.id == 'creator')].content", hasItem("# Body\n")))
        .andExpect(jsonPath("$.skills[?(@.id == 'creator')].icon", hasItem("<svg />")));
  }

  @Test
  void servesTheAppUpdateFeed() throws Exception {
    var yml = "version: 2.2.5\n".getBytes(StandardCharsets.UTF_8);

    mvc.perform(
            multipart("/api/admin/artifacts")
                .file(new MockMultipartFile("file", "latest-mac.yml", "text/yaml", yml))
                .param("kind", "app")
                .param("channel", "latest")
                .param("platform", "darwin-arm64")
                .param("version", "2.2.5")
                .header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(status().isOk());

    mvc.perform(get("/api/v1/updates/latest/latest-mac.yml"))
        .andExpect(status().isOk())
        .andExpect(content().bytes(yml));
  }

  @Test
  void unpublishingHidesAndDeletingRemovesAnEntry() throws Exception {
    var body =
        mvc.perform(
                multipart("/api/admin/artifacts")
                    .file(
                        new MockMultipartFile(
                            "file", "quiet.plugin-1.0.0.vix", "application/octet-stream", vix("quiet.plugin", "1.0.0")))
                    .param("kind", "plugin")
                    .header(HttpHeaders.AUTHORIZATION, AUTH))
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getContentAsString();

    var id = JsonPath.read(body, "$.id");

    mvc.perform(get("/api/v1/catalog"))
        .andExpect(jsonPath("$.plugins[?(@.id == 'quiet.plugin')]", hasSize(1)));

    mvc.perform(
            patch("/api/admin/artifacts/" + id)
                .contentType("application/json")
                .content("{\"published\": false}")
                .header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(status().isOk());

    mvc.perform(get("/api/v1/catalog"))
        .andExpect(jsonPath("$.plugins[?(@.id == 'quiet.plugin')]", hasSize(0)));

    mvc.perform(delete("/api/admin/artifacts/" + id).header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(status().isOk());

    mvc.perform(get("/api/v1/plugins/quiet.plugin/1.0.0/bundle").param("token", "test-token"))
        .andExpect(status().isNotFound());
  }

  @Test
  void rejectsAdminRequestsWithoutTheToken() throws Exception {
    mvc.perform(get("/api/admin/artifacts")).andExpect(status().isUnauthorized());
    mvc.perform(get("/api/admin/artifacts").header(HttpHeaders.AUTHORIZATION, "Bearer wrong"))
        .andExpect(status().isUnauthorized());
  }

  @Test
  void refusesToPublishTheSamePluginVersionTwice() throws Exception {
    var bytes = vix("test.duplicate", "1.0.0");
    var upload =
        multipart("/api/admin/artifacts")
            .file(
                new MockMultipartFile(
                    "file", "test.duplicate-1.0.0.vix", "application/octet-stream", bytes))
            .param("kind", "plugin")
            .header(HttpHeaders.AUTHORIZATION, AUTH);

    mvc.perform(upload).andExpect(status().isOk());

    mvc.perform(
            multipart("/api/admin/artifacts")
                .file(
                    new MockMultipartFile(
                        "file", "test.duplicate-1.0.0.vix", "application/octet-stream", bytes))
                .param("kind", "plugin")
                .header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.error").value("test.duplicate@1.0.0 is already published"));

    // 被拒之后，第一次发布的文件还在，能原样下载。
    var response =
        mvc.perform(get("/api/v1/plugins/test.duplicate/1.0.0/bundle").param("token", "test-token"))
            .andExpect(status().isOk())
            .andReturn();

    assertArrayEquals(bytes, response.getResponse().getContentAsByteArray());
  }

  @Test
  void refusesToPublishTheSameSkillVersionTwice() throws Exception {
    var markdown =
        """
        ---
        name: Twice
        description: Published once
        ---

        # Body
        """;

    mvc.perform(
            multipart("/api/admin/artifacts")
                .file(
                    new MockMultipartFile(
                        "file", "SKILL.md", "text/markdown", markdown.getBytes(StandardCharsets.UTF_8)))
                .param("kind", "skill")
                .param("id", "twice")
                .param("version", "1.0.0")
                .header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(status().isOk());

    mvc.perform(
            multipart("/api/admin/artifacts")
                .file(
                    new MockMultipartFile(
                        "file", "SKILL.md", "text/markdown", markdown.getBytes(StandardCharsets.UTF_8)))
                .param("kind", "skill")
                .param("id", "twice")
                .param("version", "1.0.0")
                .header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(status().isConflict());
  }

  private static byte[] vix(String id, String version) throws IOException {
    var script = ("console.log('" + id + "')").getBytes(StandardCharsets.UTF_8);
    var manifest =
        """
        {
          "apiVersion": 1,
          "id": "%s",
          "version": "%s",
          "display": { "name": "Test plugin", "description": "A test bundle" },
          "files": [{ "path": "server/main.js", "sha256": "%s" }]
        }
        """
            .formatted(id, version, ai.vulkara.store.bundle.Digests.sha256(script))
            .getBytes(StandardCharsets.UTF_8);

    var entries = new LinkedHashMap<String, byte[]>();
    entries.put("METAINF", manifest);
    entries.put("server/main.js", script);

    var output = new ByteArrayOutputStream();
    try (var gzip = new GzipCompressorOutputStream(output);
        var tar = new TarArchiveOutputStream(gzip)) {
      for (var entry : entries.entrySet()) {
        var header = new TarArchiveEntry(entry.getKey());
        header.setSize(entry.getValue().length);
        tar.putArchiveEntry(header);
        tar.write(entry.getValue());
        tar.closeArchiveEntry();
      }
      tar.finish();
    }
    return output.toByteArray();
  }

  private static Path tempDirectory() {
    try {
      return Files.createTempDirectory("vulkara-store-test");
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }
}
