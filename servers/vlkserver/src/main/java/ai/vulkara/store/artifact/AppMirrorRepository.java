package ai.vulkara.store.artifact;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
public class AppMirrorRepository {

  private final JdbcClient db;

  public AppMirrorRepository(JdbcClient db) {
    this.db = db;
  }

  private static final RowMapper<AppMirror> MAPPER =
      (rs, row) ->
          new AppMirror(
              rs.getString("id"),
              rs.getString("channel"),
              rs.getString("platform"),
              rs.getString("version"),
              rs.getString("name"),
              rs.getString("url"),
              rs.getBoolean("published"),
              Instant.ofEpochMilli(rs.getLong("created_at")));

  public List<AppMirror> list(String channel) {
    return db.sql(
            """
            select * from app_mirror
            where channel = :channel and published = true
            order by created_at
            """)
        .param("channel", channel)
        .query(MAPPER)
        .list();
  }

  public List<AppMirror> all() {
    return db.sql("select * from app_mirror order by created_at desc").query(MAPPER).list();
  }

  public Optional<AppMirror> find(String id) {
    return db.sql("select * from app_mirror where id = :id").param("id", id).query(MAPPER).optional();
  }

  public void insert(AppMirror mirror) {
    db.sql(
            """
            insert into app_mirror (id, channel, platform, version, name, url, published, created_at)
            values (:id, :channel, :platform, :version, :name, :url, :published, :created)
            """)
        .param("id", mirror.id())
        .param("channel", mirror.channel())
        .param("platform", mirror.platform())
        .param("version", mirror.version())
        .param("name", mirror.name())
        .param("url", mirror.url())
        .param("published", mirror.published() ? 1 : 0)
        .param("created", mirror.createdAt().toEpochMilli())
        .update();
  }

  public void update(AppMirror mirror) {
    db.sql(
            """
            update app_mirror
            set channel = :channel, platform = :platform, version = :version,
                name = :name, url = :url, published = :published
            where id = :id
            """)
        .param("id", mirror.id())
        .param("channel", mirror.channel())
        .param("platform", mirror.platform())
        .param("version", mirror.version())
        .param("name", mirror.name())
        .param("url", mirror.url())
        .param("published", mirror.published() ? 1 : 0)
        .update();
  }

  public void delete(String id) {
    db.sql("delete from app_mirror where id = :id").param("id", id).update();
  }
}
