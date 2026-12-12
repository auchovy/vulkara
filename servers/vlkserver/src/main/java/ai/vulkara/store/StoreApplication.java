package ai.vulkara.store;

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
public class StoreApplication {

  public static void main(String[] args) throws IOException {
    var dataDir = System.getenv().getOrDefault("STORE_DATA_DIR", "./data");
    Files.createDirectories(Path.of(dataDir));
    System.setProperty("store.data-dir", dataDir);

    // An unset token would leave the admin API open, so generate one and print it once. Set
    // STORE_ADMIN_TOKEN to keep it stable across restarts.
    var token = System.getenv("STORE_ADMIN_TOKEN");
    if (token == null || token.isBlank()) {
      token = generateToken();
      System.setProperty("store.admin-token", token);
      System.out.println("[store] STORE_ADMIN_TOKEN is not set; generated an admin token for this run: " + token);
    }

    SpringApplication.run(StoreApplication.class, args);
  }

  private static String generateToken() {
    var bytes = new byte[32];
    new SecureRandom().nextBytes(bytes);
    return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
  }
}
