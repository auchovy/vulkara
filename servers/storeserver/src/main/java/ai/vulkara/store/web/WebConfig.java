package ai.vulkara.store.web;

import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.CorsRegistry;
import org.springframework.web.servlet.config.annotation.ViewControllerRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/** Serves the admin page at `/admin/`; the static handler only resolves the files. */
@Configuration
public class WebConfig implements WebMvcConfigurer {

  @Override
  public void addViewControllers(ViewControllerRegistry registry) {
    // 分发页就是管理页本身：一个页面既看目录又管制品，不再另写一份展示页。
    registry.addViewController("/").setViewName("forward:/admin/index.html");
    registry.addViewController("/admin").setViewName("forward:/admin/index.html");
    registry.addViewController("/admin/").setViewName("forward:/admin/index.html");
  }

  /**
   * The download page and every catalog consumer live on another origin, so the anonymous read surface has to say so.
   * It stays read-only: only the methods a browser needs to read are allowed, and the admin API is left out so a
   * cross-site page can never reach it.
   */
  @Override
  public void addCorsMappings(CorsRegistry registry) {
    registry
        .addMapping("/api/v1/**")
        .allowedOriginPatterns("*")
        .allowedMethods("GET", "HEAD", "OPTIONS")
        // 分片并发下载要读 Content-Range / Accept-Ranges，浏览器下载器还要读 Content-Disposition。
        .exposedHeaders(
            "ETag", "Content-Length", "Content-Range", "Accept-Ranges", "Content-Disposition")
        .maxAge(3600);
  }
}
