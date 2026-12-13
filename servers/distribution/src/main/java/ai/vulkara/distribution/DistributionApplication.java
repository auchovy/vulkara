package ai.vulkara.distribution;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.SecureRandom;
import java.util.Base64;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.boot.context.properties.ConfigurationPropertiesScan;

@SpringBootApplication
@EnableScheduling
@ConfigurationPropertiesScan
public class DistributionApplication {

  public static void main(String[] args) throws IOException {
    var dataDir = System.getenv().getOrDefault("DISTRIBUTION_DATA_DIR", "./data");
    var root = Path.of(dataDir).toAbsolutePath().normalize();
    var staging = root.resolve("files").resolve(".tmp");
    Files.createDirectories(staging);
    System.setProperty("distribution.data-dir", dataDir);

    // Tomcat 的 multipart 暂存也落在数据盘上：收到的包和最终存档在同一个文件系统，transferTo 只是一次改名，
    // 而不是把整包从系统盘再复制一遍。上传会话的分片同样在这棵树下。
    System.setProperty("spring.servlet.multipart.location", staging.toString());

    // An unset token would leave the admin API open, so generate one and print it once. Set
    // DISTRIBUTION_ADMIN_TOKEN to keep it stable across restarts.
    var token = System.getenv("DISTRIBUTION_ADMIN_TOKEN");
    if (token == null || token.isBlank()) {
      token = generateToken();
      System.setProperty("distribution.admin-token", token);
      System.out.println("[distribution] DISTRIBUTION_ADMIN_TOKEN is not set; generated an admin token for this run: " + token);
    }

    SpringApplication.run(DistributionApplication.class, args);
  }

  private static String generateToken() {
    var bytes = new byte[32];
    new SecureRandom().nextBytes(bytes);
    return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
  }
}
