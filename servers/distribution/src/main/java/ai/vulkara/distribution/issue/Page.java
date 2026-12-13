package ai.vulkara.distribution.issue;

import java.util.List;

/**
 * One slice of a list response. Pages are 1-based and always describe at least one page, so an empty board reads as
 * "page 1 of 1" instead of a shape the page has to special-case.
 */
public record Page<T>(List<T> items, int page, int size, long total, int pages) {

  public static <T> Page<T> of(List<T> items, int page, int size, long total) {
    return new Page<>(items, page, size, total, pagesFor(total, size));
  }

  static int pagesFor(long total, int size) {
    return total == 0 ? 1 : (int) ((total + size - 1) / size);
  }
}
