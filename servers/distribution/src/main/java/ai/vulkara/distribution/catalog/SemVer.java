package ai.vulkara.distribution.catalog;

/** Semver-ish ordering: numeric segments compare numerically, everything else byte-wise. */
public final class SemVer {

  private SemVer() {}

  public static int compare(String a, String b) {
    var left = a.split("[.\\-+]");
    var right = b.split("[.\\-+]");
    var length = Math.max(left.length, right.length);

    for (var index = 0; index < length; index++) {
      var l = index < left.length ? left[index] : "0";
      var r = index < right.length ? right[index] : "0";
      var compared = comparePart(l, r);
      if (compared != 0) {
        return compared;
      }
    }
    return 0;
  }

  private static int comparePart(String l, String r) {
    var leftNumeric = l.matches("\\d+");
    var rightNumeric = r.matches("\\d+");
    if (leftNumeric && rightNumeric) {
      return Integer.compare(Integer.parseInt(l), Integer.parseInt(r));
    }
    if (leftNumeric) {
      return 1;
    }
    if (rightNumeric) {
      return -1;
    }
    return l.compareTo(r);
  }
}
