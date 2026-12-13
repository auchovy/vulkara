package ai.vulkara.distribution;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Server settings. {@code dataDir} is set as a system property before the context starts so the H2 URL and the file
 * store agree on the same root.
 */
@ConfigurationProperties("distribution")
public record DistributionProperties(
    String dataDir, String adminToken, String downloadToken, String fleetToken, String publicUrl) {}
