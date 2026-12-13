package ai.vulkara.distribution.security;

import ai.vulkara.distribution.DistributionProperties;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Guard for the bundle files. Browsing the catalog, a plugin's README and the app list stays anonymous; taking a file
 * away needs the download token, which is deliberately not the admin token: a machine allowed to install a plugin is
 * not a machine allowed to publish one.
 */
@Component
public class DownloadTokenFilter extends OncePerRequestFilter {

  private final DistributionProperties properties;

  public DownloadTokenFilter(DistributionProperties properties) {
    this.properties = properties;
  }

  @Override
  protected boolean shouldNotFilter(HttpServletRequest request) {
    return !isDownload(request.getRequestURI());
  }

  /** `/api/v1/plugins/{id}/latest/bundle` and `/api/v1/plugins/{id}/{version}/bundle`. */
  private static boolean isDownload(String uri) {
    return uri.matches("^/api/v1/plugins/[^/]+/(latest/)?bundle$")
        || uri.matches("^/api/v1/plugins/[^/]+/[^/]+/bundle$");
  }

  @Override
  protected void doFilterInternal(
      HttpServletRequest request, HttpServletResponse response, FilterChain chain)
      throws ServletException, IOException {
    var expected = properties.downloadToken();
    var provided = token(request);

    if (expected == null
        || expected.isBlank()
        || provided == null
        || !MessageDigest.isEqual(
            expected.getBytes(StandardCharsets.UTF_8), provided.getBytes(StandardCharsets.UTF_8))) {
      response.setStatus(HttpServletResponse.SC_UNAUTHORIZED);
      response.setContentType("application/json;charset=UTF-8");
      response.getWriter().write("{\"error\":\"download requires a token\"}");
      return;
    }

    chain.doFilter(request, response);
  }

  /** A browser downloading a file cannot set a header, so the query parameter is accepted as well. */
  private static String token(HttpServletRequest request) {
    var authorization = request.getHeader("Authorization");
    if (authorization != null && authorization.startsWith("Bearer ")) {
      return authorization.substring("Bearer ".length()).trim();
    }
    var header = request.getHeader("X-Download-Token");
    if (header != null) {
      return header;
    }
    return request.getParameter("token");
  }
}
