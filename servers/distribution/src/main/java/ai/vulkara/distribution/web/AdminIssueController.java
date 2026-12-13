package ai.vulkara.distribution.web;

import ai.vulkara.distribution.issue.Issue;
import ai.vulkara.distribution.issue.IssueService;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Changing an issue's status is not a signed public write, so it lives behind {@link
 * ai.vulkara.distribution.security.AdminTokenFilter} and uses the same token as the rest of the store.
 */
@RestController
@RequestMapping("/api/admin/issues")
public class AdminIssueController {

  private final IssueService service;

  public AdminIssueController(IssueService service) {
    this.service = service;
  }

  @PostMapping("/{id}/status")
  public Issue status(@PathVariable String id, @RequestBody SetStatus body) {
    return service.setStatus(id, body.status());
  }

  public record SetStatus(String status) {}
}
