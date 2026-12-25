package ai.vulkara.store;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Server settings. {@code dataDir} is set as a system property before the context starts so the H2 URL and the file
 * store agree on the same root.
 */
@ConfigurationProperties("store")
public record StoreProperties(
    String dataDir,
    String adminToken,
    String downloadToken,
    String fleetToken,
    String publicUrl,
    String version) {}
