package ai.vulkara.distribution.web;

import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.CorsRegistry;
import org.springframework.web.servlet.config.annotation.ViewControllerRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/** Serves the admin page at `/admin/` and the issue board at `/issues`; the static handler only resolves the files. */
@Configuration
public class WebConfig implements WebMvcConfigurer {

  @Override
  public void addViewControllers(ViewControllerRegistry registry) {
    // 分发页就是管理页本身：一个页面既看目录又管制品，不再另写一份展示页。
    registry.addViewController("/").setViewName("forward:/admin/index.html");
    registry.addViewController("/admin").setViewName("forward:/admin/index.html");
    registry.addViewController("/admin/").setViewName("forward:/admin/index.html");
    // 问题详情用页内 hash（#<id>）路由，所以这两个入口都落到同一份页面。
    registry.addViewController("/issues").setViewName("forward:/issues/index.html");
    registry.addViewController("/issues/").setViewName("forward:/issues/index.html");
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
        .exposedHeaders("ETag", "Content-Length")
        .maxAge(3600);
  }
}
