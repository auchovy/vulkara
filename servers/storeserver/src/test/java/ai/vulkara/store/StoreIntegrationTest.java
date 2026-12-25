package ai.vulkara.store;

import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.hasItems;
import static org.hamcrest.Matchers.hasSize;
import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.LinkedHashMap;
import org.apache.commons.compress.archivers.tar.TarArchiveEntry;
import org.apache.commons.compress.archivers.tar.TarArchiveOutputStream;
import org.apache.commons.compress.compressors.gzip.GzipCompressorOutputStream;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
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
    var bytes = vkx("test.plugin", "1.0.0");

    mvc.perform(
            multipart("/api/admin/artifacts")
                .file(
                    new MockMultipartFile(
                        "file", "test.plugin-1.0.0.vkx", "application/octet-stream", bytes))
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
  void listsOneNewestBuildPerPlatform() throws Exception {
    publishApp("listing", "win-x64", "3.5.0", "Vulkara-Setup-3.5.0.exe", "old");
    publishApp("listing", "win-x64", "3.6.0", "Vulkara-Setup-3.6.0.exe", "newer");
    publishApp("listing", "darwin-arm64", "3.4.0", "Vulkara-3.4.0-arm64.dmg", "macos");

    mvc.perform(get("/api/v1/apps/listing"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$", hasSize(2)))
        .andExpect(jsonPath("$[0].platform").value("darwin-arm64"))
        .andExpect(jsonPath("$[1].platform").value("win-x64"))
        // 同一平台只留 semver 最大的那个，后上传的旧版不能顶掉它。
        .andExpect(jsonPath("$[1].version").value("3.6.0"))
        .andExpect(jsonPath("$[1].file").value("Vulkara-Setup-3.6.0.exe"))
        .andExpect(jsonPath("$[1].url").value("/api/v1/updates/listing/Vulkara-Setup-3.6.0.exe"))
        .andExpect(jsonPath("$[1].size").value(5))
        // 一台机器发所有下载：只剩本机的地址，没有节点列表。
        .andExpect(jsonPath("$[1].nodes").doesNotExist());
  }

  @Test
  void historyListsTheBuildsBehindEachPlatformsNewest() throws Exception {
    publishApp("archive", "win-x64", "3.5.0", "Vulkara-Setup-3.5.0.exe", "old");
    publishApp("archive", "win-x64", "3.6.0", "Vulkara-Setup-3.6.0.exe", "newer");
    publishApp("archive", "darwin-arm64", "3.4.0", "Vulkara-3.4.0-arm64.dmg", "macos");

    mvc.perform(get("/api/v1/apps/archive/history"))
        .andExpect(status().isOk())
        // 最新版已经是页面上的下载按钮，不在历史里重复；只有 win-x64 的 3.5.0 退到这里。
        .andExpect(jsonPath("$", hasSize(1)))
        .andExpect(jsonPath("$[0].platform").value("win-x64"))
        .andExpect(jsonPath("$[0].version").value("3.5.0"))
        .andExpect(jsonPath("$[0].file").value("Vulkara-Setup-3.5.0.exe"))
        .andExpect(jsonPath("$[0].url").value("/api/v1/updates/archive/Vulkara-Setup-3.5.0.exe"));
  }

  @Test
  void unpublishingHidesAndDeletingRemovesAnEntry() throws Exception {
    var body =
        mvc.perform(
                multipart("/api/admin/artifacts")
                    .file(
                        new MockMultipartFile(
                            "file", "quiet.plugin-1.0.0.vkx", "application/octet-stream", vkx("quiet.plugin", "1.0.0")))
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
    var bytes = vkx("test.duplicate", "1.0.0");
    var upload =
        multipart("/api/admin/artifacts")
            .file(
                new MockMultipartFile(
                    "file", "test.duplicate-1.0.0.vkx", "application/octet-stream", bytes))
            .param("kind", "plugin")
            .header(HttpHeaders.AUTHORIZATION, AUTH);

    mvc.perform(upload).andExpect(status().isOk());

    mvc.perform(
            multipart("/api/admin/artifacts")
                .file(
                    new MockMultipartFile(
                        "file", "test.duplicate-1.0.0.vkx", "application/octet-stream", bytes))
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

  @Test
  void servesAByteRangeAndRevalidatesAgainstItsHash() throws Exception {
    var bytes = vkx("range.plugin", "1.0.0");
    publishPlugin("range.plugin-1.0.0.vkx", bytes);

    var full =
        mvc.perform(get("/api/v1/plugins/range.plugin/1.0.0/bundle").param("token", "test-token"))
            .andExpect(status().isOk())
            .andExpect(header().string(HttpHeaders.ACCEPT_RANGES, "bytes"))
            .andReturn();
    var etag = full.getResponse().getHeader(HttpHeaders.ETAG);
    assertNotNull(etag);

    var part =
        mvc.perform(
                get("/api/v1/plugins/range.plugin/1.0.0/bundle")
                    .param("token", "test-token")
                    .header(HttpHeaders.RANGE, "bytes=4-11"))
            .andExpect(status().isPartialContent())
            .andExpect(header().string(HttpHeaders.CONTENT_RANGE, "bytes 4-11/" + bytes.length))
            .andReturn();
    assertArrayEquals(
        Arrays.copyOfRange(bytes, 4, 12), part.getResponse().getContentAsByteArray());

    // 越过末尾的范围必须回 416 并带真实长度，否则客户端算不出还能要哪一段。
    mvc.perform(
            get("/api/v1/plugins/range.plugin/1.0.0/bundle")
                .param("token", "test-token")
                .header(HttpHeaders.RANGE, "bytes=" + bytes.length + "-"))
        .andExpect(status().isRequestedRangeNotSatisfiable())
        .andExpect(header().string(HttpHeaders.CONTENT_RANGE, "bytes */" + bytes.length));

    // 续传时版本已经换了，接着拼会得到两个版本混合的文件，所以直接回整包。
    var whole =
        mvc.perform(
                get("/api/v1/plugins/range.plugin/1.0.0/bundle")
                    .param("token", "test-token")
                    .header(HttpHeaders.RANGE, "bytes=0-3")
                    .header(HttpHeaders.IF_RANGE, "\"stale\""))
            .andExpect(status().isOk())
            .andReturn();
    assertArrayEquals(bytes, whole.getResponse().getContentAsByteArray());

    mvc.perform(
            get("/api/v1/plugins/range.plugin/1.0.0/bundle")
                .param("token", "test-token")
                .header(HttpHeaders.IF_NONE_MATCH, etag))
        .andExpect(status().isNotModified());
  }

  @Test
  void uploadsOneFileInChunksAndPicksUpWhereItStopped() throws Exception {
    var bytes = new byte[3 * 1024 * 1024 + 17];
    for (var index = 0; index < bytes.length; index++) {
      bytes[index] = (byte) (index * 31 + 7);
    }

    var created =
        mvc.perform(
                post("/api/admin/uploads")
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {"kind":"app","fileName":"bulk.bin","size":%d,"chunkSize":%d,
                         "channel":"bulk","platform":"win-x64","version":"9.9.9"}
                        """
                            .formatted(bytes.length, 1024 * 1024))
                    .header(HttpHeaders.AUTHORIZATION, AUTH))
            .andExpect(status().isCreated())
            .andExpect(jsonPath("$.chunks").value(4))
            .andReturn()
            .getResponse()
            .getContentAsString();

    var id = JsonPath.read(created, "$.id");

    // 到达顺序无关紧要，只补第 2 片之前先确认缺一片就不能发布。
    for (var index : new int[] {1, 3, 0}) {
      sendChunk(id, index, slice(bytes, 1024 * 1024, index));
    }

    mvc.perform(post("/api/admin/uploads/{id}/complete", id).header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(status().isConflict());

    mvc.perform(get("/api/admin/uploads/{id}", id).header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(jsonPath("$.received", hasItems(0, 1, 3)))
        .andExpect(jsonPath("$.received", hasSize(3)));

    sendChunk(id, 2, slice(bytes, 1024 * 1024, 2));

    mvc.perform(post("/api/admin/uploads/{id}/complete", id).header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.size").value(bytes.length));

    var downloaded =
        mvc.perform(get("/api/v1/updates/bulk/bulk.bin")).andExpect(status().isOk()).andReturn();
    assertArrayEquals(bytes, downloaded.getResponse().getContentAsByteArray());

    // 发布完成后会话连同分片一起消失，留着只是占盘。
    mvc.perform(get("/api/admin/uploads/{id}", id).header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(status().isNotFound());
  }

  @Test
  void publishesAPluginFromAChunkedUpload() throws Exception {
    var bytes = vkx("chunked.plugin", "2.0.0");

    var created =
        mvc.perform(
                post("/api/admin/uploads")
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {"kind":"plugin","fileName":"chunked.plugin-2.0.0.vkx","size":%d,"chunkSize":%d}
                        """
                            .formatted(bytes.length, 1024 * 1024))
                    .header(HttpHeaders.AUTHORIZATION, AUTH))
            .andExpect(status().isCreated())
            .andReturn()
            .getResponse()
            .getContentAsString();

    var id = JsonPath.read(created, "$.id");
    sendChunk(id, 0, bytes);

    mvc.perform(post("/api/admin/uploads/{id}/complete", id).header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.artifactId").value("chunked.plugin"));

    var downloaded =
        mvc.perform(
                get("/api/v1/plugins/chunked.plugin/2.0.0/bundle").param("token", "test-token"))
            .andExpect(status().isOk())
            .andReturn();
    assertArrayEquals(bytes, downloaded.getResponse().getContentAsByteArray());
  }

  @Test
  void downloadsADraftThroughTheAdminRouteAndCountsServedBytes() throws Exception {
    var payload = "draft-only-bytes".getBytes(StandardCharsets.UTF_8);
    var created =
        mvc.perform(
                multipart("/api/admin/artifacts")
                    .file(new MockMultipartFile("file", "draft.bin", "application/octet-stream", payload))
                    .param("kind", "app")
                    .param("channel", "drafts")
                    .param("platform", "win-x64")
                    .param("version", "1.0.0")
                    .header(HttpHeaders.AUTHORIZATION, AUTH))
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getContentAsString();
    var id = JsonPath.read(created, "$.id");

    mvc.perform(
            patch("/api/admin/artifacts/{id}", id)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"published\":false}")
                .header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(status().isOk());

    mvc.perform(get("/api/v1/updates/drafts/draft.bin")).andExpect(status().isNotFound());

    var downloaded =
        mvc.perform(
                get("/api/admin/artifacts/{id}/download", id)
                    .header(HttpHeaders.AUTHORIZATION, AUTH))
            .andExpect(status().isOk())
            .andExpect(header().string(HttpHeaders.ACCEPT_RANGES, "bytes"))
            .andReturn();
    assertArrayEquals(payload, downloaded.getResponse().getContentAsByteArray());

    var stats =
        mvc.perform(get("/api/admin/stats").header(HttpHeaders.AUTHORIZATION, AUTH))
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getContentAsString();
    java.util.List<Integer> requests = JsonPath.read(stats, "$.items[?(@.artifactId == '" + id + "')].requests");
    java.util.List<Integer> bytes = JsonPath.read(stats, "$.items[?(@.artifactId == '" + id + "')].bytes");
    assertEquals(1, requests.getFirst());
    assertEquals(payload.length, bytes.getFirst());
  }

  @Test
  void listsOpenUploadSessionsWithTheirProgress() throws Exception {
    var created =
        mvc.perform(
                post("/api/admin/uploads")
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {"kind":"app","fileName":"listed.bin","size":2097152,"chunkSize":1048576,"channel":"latest"}
                        """)
                    .header(HttpHeaders.AUTHORIZATION, AUTH))
            .andExpect(status().isCreated())
            .andReturn()
            .getResponse()
            .getContentAsString();
    Object id = JsonPath.read(created, "$.id");
    sendChunk(id, 1, new byte[1048576]);

    mvc.perform(get("/api/admin/uploads").header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[?(@.id == '" + id + "')].fileName", hasItem("listed.bin")))
        .andExpect(jsonPath("$[?(@.id == '" + id + "')].received", hasItem(1)))
        .andExpect(jsonPath("$[?(@.id == '" + id + "')].chunks", hasItem(2)));
  }

  @Test
  void reportsSystemPolicyAndActiveChannels() throws Exception {
    publishApp("probe-channel", "darwin-arm64", "9.9.9", "channel-probe.dmg", "probe");

    mvc.perform(get("/api/v1/channels"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$", hasItem("probe-channel")));

    mvc.perform(get("/api/admin/system").header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.upload.chunkBytes").value(8 * 1024 * 1024))
        .andExpect(jsonPath("$.upload.concurrency").value(4))
        .andExpect(jsonPath("$.threadsMax").isNumber())
        .andExpect(jsonPath("$.storage.artifactCount").isNumber());
  }

  @Test
  void refusesAChunkSessionThatCannotBePublished() throws Exception {
    // 这条错误必须在发包之前回，而不是等一个 G 的字节全落盘之后。
    mvc.perform(
            post("/api/admin/uploads")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    """
                    {"kind":"skill","fileName":"SKILL.md","size":1048576,"chunkSize":1048576}
                    """)
                .header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.error").value("skill id is required"));
  }

  private void sendChunk(Object id, int index, byte[] bytes) throws Exception {
    mvc.perform(
            put("/api/admin/uploads/{id}/chunks/{index}", id, index)
                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                .content(bytes)
                .header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(status().isOk());
  }

  private static byte[] slice(byte[] bytes, int chunkSize, int index) {
    return Arrays.copyOfRange(bytes, index * chunkSize, Math.min(bytes.length, (index + 1) * chunkSize));
  }

  private void publishApp(
      String channel, String platform, String version, String fileName, String bytes)
      throws Exception {
    mvc.perform(
            multipart("/api/admin/artifacts")
                .file(
                    new MockMultipartFile(
                        "file",
                        fileName,
                        "application/octet-stream",
                        bytes.getBytes(StandardCharsets.UTF_8)))
                .param("kind", "app")
                .param("channel", channel)
                .param("platform", platform)
                .param("version", version)
                .header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(status().isOk());
  }

  private void publishPlugin(String fileName, byte[] bytes) throws Exception {
    mvc.perform(
            multipart("/api/admin/artifacts")
                .file(new MockMultipartFile("file", fileName, "application/octet-stream", bytes))
                .param("kind", "plugin")
                .header(HttpHeaders.AUTHORIZATION, AUTH))
        .andExpect(status().isOk());
  }

  private static byte[] vkx(String id, String version) throws IOException {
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
