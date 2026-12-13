package ai.vulkara.distribution.bundle;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

import org.junit.jupiter.api.Test;

class ParsedSkillTest {

  @Test
  void readsFrontmatterAndLeavesTheBodyForTheAgent() {
    var parsed =
        ParsedSkill.parse(
            """
            ---
            name: Creator
            description: Build a plugin
            category: developer-tools
            icon: <svg />
            ---

            # Body
            """);

    assertEquals("Creator", parsed.name());
    assertEquals("Build a plugin", parsed.description());
    assertEquals("developer-tools", parsed.category());
    assertEquals("<svg />", parsed.icon());
    assertEquals("# Body\n", parsed.content());
  }

  @Test
  void omitsAnAbsentCategory() {
    var parsed = ParsedSkill.parse("---\nname: Plain\ndescription: No shelf\n---\nbody");

    assertNull(parsed.category());
    assertEquals("body", parsed.content());
  }

  @Test
  void rejectsACategoryTheClientDoesNotShip() {
    var markdown = "---\nname: Odd\ndescription: Wrong shelf\ncategory: games\n---\n";

    assertThrows(PackageException.class, () -> ParsedSkill.parse(markdown));
  }

  @Test
  void requiresNameAndDescription() {
    assertThrows(PackageException.class, () -> ParsedSkill.parse("---\nname: Only\n---\n"));
    assertThrows(PackageException.class, () -> ParsedSkill.parse("no frontmatter"));
  }
}
