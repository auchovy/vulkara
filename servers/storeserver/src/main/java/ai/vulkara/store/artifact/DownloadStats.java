package ai.vulkara.store.artifact;

import java.time.Instant;
import java.util.List;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/**
 * How much each artifact has been served. One row per artifact, written once per finished response, so the admin
 * console can show download traffic without scanning logs. A multi-connection download counts as one request per
 * connection: that is what the store actually served.
 */
@Repository
public class DownloadStats {

  private final JdbcClient db;

  public DownloadStats(JdbcClient db) {
    this.db = db;
  }

  public record Stat(String artifactId, long requests, long bytes, Instant lastAt) {}

  /** A response that hung up halfway still counts: the bytes are the ones the client received. */
  public void record(String artifactId, long bytes) {
    db.sql(
            """
            insert into download_stat (artifact_id, requests, bytes, last_at)
            values (:artifact, 1, :bytes, :at)
            on conflict(artifact_id) do update set
              requests = requests + 1,
              bytes = bytes + excluded.bytes,
              last_at = excluded.last_at
            """)
        .param("artifact", artifactId)
        .param("bytes", Math.max(0, bytes))
        .param("at", Instant.now().toEpochMilli())
        .update();
  }

  public List<Stat> list() {
    return db.sql("select * from download_stat order by requests desc, last_at desc")
        .query(
            (rs, row) ->
                new Stat(
                    rs.getString("artifact_id"),
                    rs.getLong("requests"),
                    rs.getLong("bytes"),
                    Instant.ofEpochMilli(rs.getLong("last_at"))))
        .list();
  }

  /** Called when the artifact row goes away: a stat with no artifact can never be shown again. */
  public void forget(String artifactId) {
    db.sql("delete from download_stat where artifact_id = :artifact")
        .param("artifact", artifactId)
        .update();
  }
}
