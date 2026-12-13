package ai.vulkara.distribution.bundle;

import java.util.Map;
import java.util.Set;
import org.yaml.snakeyaml.LoaderOptions;
import org.yaml.snakeyaml.Yaml;
import org.yaml.snakeyaml.constructor.SafeConstructor;

/**
 * A single `SKILL.md`: frontmatter the catalog reads, then the body an agent loads. A skill package is one file, so
 * the store does not accept archives here.
 */
public record ParsedSkill(
    String name, String description, String category, String icon, String content) {

  /** The client owns this list; a value outside it has no shelf and would be dropped at install time. */
  public static final Set<String> CATEGORIES =
      Set.of("automation", "productivity", "design", "developer-tools", "data");

  public static ParsedSkill parse(String markdown) {
    var text = markdown.replace("\r\n", "\n");

    if (!text.startsWith("---\n")) {
      throw new PackageException("SKILL.md must start with a frontmatter block");
    }

    var end = text.indexOf("\n---", 4);
    if (end < 0) {
      throw new PackageException("SKILL.md frontmatter is not closed");
    }

    var header = text.substring(4, end);
    var body = text.substring(end + 4);
    while (body.startsWith("\n")) {
      body = body.substring(1);
    }

    Map<String, Object> data;
    try {
      var loaded = new Yaml(new SafeConstructor(new LoaderOptions())).load(header);
      if (!(loaded instanceof Map<?, ?> map)) {
        throw new PackageException("SKILL.md frontmatter must be a mapping");
      }
      @SuppressWarnings("unchecked")
      var typed = (Map<String, Object>) map;
      data = typed;
    } catch (PackageException e) {
      throw e;
    } catch (RuntimeException e) {
      throw new PackageException("SKILL.md frontmatter is not valid YAML: " + e.getMessage());
    }

    var name = value(data.get("name"));
    var description = value(data.get("description"));

    if (name == null || description == null) {
      throw new PackageException("SKILL.md frontmatter must declare name and description");
    }

    var category = value(data.get("category"));
    if (category != null && !CATEGORIES.contains(category)) {
      throw new PackageException("unknown skill category: " + category);
    }

    return new ParsedSkill(name, description, category, value(data.get("icon")), body);
  }

  private static String value(Object input) {
    if (!(input instanceof String text)) {
      return null;
    }
    var trimmed = text.trim();
    return trimmed.isEmpty() ? null : trimmed;
  }
}
