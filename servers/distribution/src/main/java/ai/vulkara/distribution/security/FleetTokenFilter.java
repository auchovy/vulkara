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

/** The fleet token opens only the cross-machine endpoints; the admin and download tokens never reach them. */
@Component
public class FleetTokenFilter extends OncePerRequestFilter {

  private final DistributionProperties properties;

  public FleetTokenFilter(DistributionProperties properties) {
    this.properties = properties;
  }

  @Override
  protected boolean shouldNotFilter(HttpServletRequest request) {
    return !request.getRequestURI().startsWith("/api/v1/fleet/");
  }

  @Override
  protected void doFilterInternal(
      HttpServletRequest request, HttpServletResponse response, FilterChain chain)
      throws ServletException, IOException {
    var expected = properties.fleetToken();
    var provided = token(request);

    if (expected == null
        || expected.isBlank()
        || provided == null
        || !MessageDigest.isEqual(
            expected.getBytes(StandardCharsets.UTF_8), provided.getBytes(StandardCharsets.UTF_8))) {
      response.setStatus(HttpServletResponse.SC_UNAUTHORIZED);
      response.setContentType("application/json;charset=UTF-8");
      response.getWriter().write("{\"error\":\"fleet token is required\"}");
      return;
    }

    chain.doFilter(request, response);
  }

  private static String token(HttpServletRequest request) {
    var authorization = request.getHeader("Authorization");
    if (authorization != null && authorization.startsWith("Bearer ")) {
      return authorization.substring("Bearer ".length()).trim();
    }
    return request.getHeader("X-Fleet-Token");
  }
}
