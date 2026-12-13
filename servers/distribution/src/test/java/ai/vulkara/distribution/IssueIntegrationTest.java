package ai.vulkara.distribution;

import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.hasSize;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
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
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest
@AutoConfigureMockMvc
class IssueIntegrationTest {

  static final Path DATA = tempDirectory();

  @DynamicPropertySource
  static void properties(DynamicPropertyRegistry registry) {
    registry.add("distribution.data-dir", DATA::toString);
    registry.add("spring.datasource.url", () -> "jdbc:sqlite:" + DATA.resolve("issues.db"));
    registry.add("spring.datasource.driver-class-name", () -> "org.sqlite.JDBC");
    registry.add("distribution.admin-token", () -> "test-token");
  }

  @Autowired MockMvc mvc;

  @Test
  void keepsAnIssueAndItsDiscussion() throws Exception {
    var id = createIssue("下载失败", "**客户端**装不上", "A1001", "张三");

    mvc.perform(get("/api/v1/issues"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.items[?(@.id == '" + id + "')].title", hasItem("下载失败")))
        .andExpect(jsonPath("$.items[?(@.id == '" + id + "')].commentCount", hasItem(0)));

    mvc.perform(
            post("/api/v1/issues/" + id + "/comments")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"body\":\"+1，我也遇到了\",\"authorId\":\"A1002\",\"authorName\":\"李四\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.authorName").value("李四"));

    mvc.perform(get("/api/v1/issues/" + id))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.description").value("**客户端**装不上"));

    mvc.perform(get("/api/v1/issues/" + id + "/comments"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.items", hasSize(1)))
        .andExpect(jsonPath("$.items[0].body").value("+1，我也遇到了"));
  }

  @Test
  void requiresAnEmployeeSignature() throws Exception {
    mvc.perform(
            post("/api/v1/issues")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"title\":\"没有署名\",\"description\":\"正文\",\"authorId\":\"\",\"authorName\":\"张三\"}"))
        .andExpect(status().isBadRequest());

    var id = createIssue("署名检查", "正文", "A1001", "张三");

    mvc.perform(
            post("/api/v1/issues/" + id + "/comments")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"body\":\"匿名回复\",\"authorId\":\"A1003\",\"authorName\":\"  \"}"))
        .andExpect(status().isBadRequest());
  }

  @Test
  void threadsRepliesUnderTheirTarget() throws Exception {
    var id = createIssue("盖楼", "正文", "A1001", "张三");

    var parent =
        JsonPath.read(
            mvc.perform(
                    post("/api/v1/issues/" + id + "/comments")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"body\":\"顶层\",\"authorId\":\"A1002\",\"authorName\":\"李四\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.parentId").doesNotExist())
                .andReturn()
                .getResponse()
                .getContentAsString(),
            "$.id");

    mvc.perform(
            post("/api/v1/issues/" + id + "/comments")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    "{\"body\":\"楼中楼\",\"parentId\":\""
                        + parent
                        + "\",\"authorId\":\"A1003\",\"authorName\":\"王五\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.parentId").value(parent));

    mvc.perform(get("/api/v1/issues/" + id + "/comments"))
        .andExpect(jsonPath("$.items", hasSize(2)))
        .andExpect(jsonPath("$.items[?(@.parentId == '" + parent + "')]", hasSize(1)));

    // 跳到别的 issue 里回复，父级找不到就该拒绝，而不是把评论挂到不存在的楼上。
    var other = createIssue("另一个问题", "正文", "A1001", "张三");
    mvc.perform(
            post("/api/v1/issues/" + other + "/comments")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    "{\"body\":\"错楼\",\"parentId\":\""
                        + parent
                        + "\",\"authorId\":\"A1003\",\"authorName\":\"王五\"}"))
        .andExpect(status().isBadRequest());
  }

  @Test
  void pagesAndSearchesTheOverview() throws Exception {
    // created_at 只到毫秒，睡一下才有确定的先后，排序断言才不会被 UUID 摆布。
    var oldest = createIssue("分页搜索 甲", "第一次出现的正文", "A2001", "甲");
    Thread.sleep(5);
    createIssue("分页搜索 乙", "第二次出现的正文", "A2002", "乙");
    Thread.sleep(5);
    createIssue("分页搜索 丙", "第三次出现的正文", "A2003", "丙");

    mvc.perform(get("/api/v1/issues").param("q", "分页搜索").param("size", "2").param("page", "1"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.total").value(3))
        .andExpect(jsonPath("$.pages").value(2))
        .andExpect(jsonPath("$.items", hasSize(2)))
        .andExpect(jsonPath("$.items[0].title").value("分页搜索 丙"));

    // 越界页码夹回最后一页，而不是给一张空白页。
    mvc.perform(get("/api/v1/issues").param("q", "分页搜索").param("size", "2").param("page", "9"))
        .andExpect(jsonPath("$.page").value(2))
        .andExpect(jsonPath("$.items", hasSize(1)))
        .andExpect(jsonPath("$.items[0].id").value(oldest));

    // 关键词也命中正文，不只是标题。
    mvc.perform(get("/api/v1/issues").param("q", "第二次出现"))
        .andExpect(jsonPath("$.total").value(1))
        .andExpect(jsonPath("$.items[0].title").value("分页搜索 乙"));

    // LIKE 通配符按字面匹配：搜 "%" 不该把整个库翻出来。
    mvc.perform(get("/api/v1/issues").param("q", "%")).andExpect(jsonPath("$.total").value(0));
  }

  @Test
  void pagesTopLevelCommentsAndKeepsTheirRepliesTogether() throws Exception {
    var id = createIssue("楼分页", "正文", "A3001", "甲");
    var firstRoot = comment(id, "第一楼", null);
    comment(id, "第一楼的回复 1", firstRoot);
    comment(id, "第一楼的回复 2", firstRoot);
    Thread.sleep(5);
    var secondRoot = comment(id, "第二楼", null);

    // 一页切一栋楼：顶层评论分页，楼里的回复跟楼一起走，不会被切到看不见的页里。
    mvc.perform(get("/api/v1/issues/" + id + "/comments").param("size", "1").param("page", "1"))
        .andExpect(jsonPath("$.total").value(2))
        .andExpect(jsonPath("$.pages").value(2))
        .andExpect(jsonPath("$.items", hasSize(3)))
        .andExpect(jsonPath("$.items[?(@.id == '" + firstRoot + "')]", hasSize(1)))
        .andExpect(jsonPath("$.items[?(@.parentId == '" + firstRoot + "')]", hasSize(2)));

    mvc.perform(get("/api/v1/issues/" + id + "/comments").param("size", "1").param("page", "2"))
        .andExpect(jsonPath("$.items", hasSize(1)))
        .andExpect(jsonPath("$.items[0].id").value(secondRoot));
  }

  @Test
  void keepsTheTypeAndLetsTheAdminCloseIt() throws Exception {
    var id =
        JsonPath.read(
            mvc.perform(
                    post("/api/v1/issues")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(
                            """
                            {"title":"关闭验证","description":"正文","type":"bug","authorId":"A4001","authorName":"甲"}
                            """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.type").value("bug"))
                .andExpect(jsonPath("$.status").value("open"))
                .andReturn()
                .getResponse()
                .getContentAsString(),
            "$.id");

    // 状态不是署名就能改的：没有 token 一律 401。
    mvc.perform(
            post("/api/admin/issues/" + id + "/status")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"status\":\"closed\"}"))
        .andExpect(status().isUnauthorized());

    mvc.perform(
            post("/api/admin/issues/" + id + "/status")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"status\":\"closed\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("closed"));

    mvc.perform(get("/api/v1/issues").param("q", "关闭验证"))
        .andExpect(jsonPath("$.items[0].status").value("closed"));

    mvc.perform(
            post("/api/admin/issues/" + id + "/status")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"status\":\"reopened\"}"))
        .andExpect(status().isBadRequest());

    mvc.perform(
            post("/api/admin/issues/" + id + "/status")
                .header("X-Admin-Token", "test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"status\":\"open\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("open"));
  }

  @Test
  void defaultsAndValidatesTheType() throws Exception {
    var id = createIssue("没有类型", "正文", "A4002", "甲");
    mvc.perform(get("/api/v1/issues/" + id)).andExpect(jsonPath("$.type").value("other"));

    mvc.perform(
            post("/api/v1/issues")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    """
                    {"title":"未知类型","description":"正文","type":"task","authorId":"A4003","authorName":"乙"}
                    """))
        .andExpect(status().isBadRequest());
  }

  @Test
  void storesAnImageAndServesItBack() throws Exception {
    var png = pngBytes();

    var body =
        mvc.perform(
                multipart("/api/v1/issues/attachments")
                    .file(new MockMultipartFile("file", "shot.png", "image/png", png))
                    .header("X-Vulkara-Issue", "1"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.fileName").value("shot.png"))
            .andExpect(jsonPath("$.url").value(org.hamcrest.Matchers.startsWith("/api/v1/issues/attachments/")))
            .andReturn()
            .getResponse()
            .getContentAsString();

    String url = JsonPath.read(body, "$.url");

    mvc.perform(get(url))
        .andExpect(status().isOk())
        .andExpect(header().string(HttpHeaders.CONTENT_TYPE, MediaType.IMAGE_PNG_VALUE))
        .andExpect(header().string("X-Content-Type-Options", "nosniff"))
        .andExpect(content().bytes(png));
  }

  @Test
  void refusesNonImageUploadsAndMissingIssues() throws Exception {
    mvc.perform(
            multipart("/api/v1/issues/attachments")
                .file(new MockMultipartFile("file", "icon.svg", "image/svg+xml", "<svg />".getBytes()))
                .header("X-Vulkara-Issue", "1"))
        .andExpect(status().isBadRequest());

    mvc.perform(
            multipart("/api/v1/issues/attachments")
                .file(new MockMultipartFile("file", "shot.png", "image/png", pngBytes())))
        .andExpect(status().isBadRequest());

    mvc.perform(get("/api/v1/issues/missing")).andExpect(status().isNotFound());
    mvc.perform(get("/api/v1/issues/attachments/missing")).andExpect(status().isNotFound());
  }

  private String createIssue(String title, String description, String authorId, String authorName)
      throws Exception {
    var body =
        mvc.perform(
                post("/api/v1/issues")
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {"title":"%s","description":"%s","authorId":"%s","authorName":"%s"}
                        """
                            .formatted(title, description, authorId, authorName)))
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getContentAsString();
    return JsonPath.read(body, "$.id");
  }

  private String comment(String issueId, String text, String parentId) throws Exception {
    var body =
        mvc.perform(
                post("/api/v1/issues/" + issueId + "/comments")
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {"body":"%s","parentId":%s,"authorId":"A3001","authorName":"甲"}
                        """
                            .formatted(
                                text, parentId == null ? "null" : "\"" + parentId + "\"")))
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getContentAsString();
    return JsonPath.read(body, "$.id");
  }

  private static byte[] pngBytes() {
    return new byte[] {
      (byte) 0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0
    };
  }

  private static Path tempDirectory() {
    try {
      return Files.createTempDirectory("vulkara-issue-test");
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }
}
