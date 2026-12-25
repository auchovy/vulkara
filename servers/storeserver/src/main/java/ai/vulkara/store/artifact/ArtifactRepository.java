package ai.vulkara.store.artifact;

import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
public class ArtifactRepository {

  private final JdbcClient db;

  public ArtifactRepository(JdbcClient db) {
    this.db = db;
  }

  private static final RowMapper<Artifact> MAPPER =
      (rs, row) ->
          new Artifact(
              rs.getString("id"),
              Artifact.Kind.valueOf(rs.getString("kind")),
              rs.getString("artifact_id"),
              rs.getString("version"),
              rs.getString("channel"),
              rs.getString("platform"),
              rs.getString("name"),
              rs.getString("file_name"),
              rs.getString("storage_path"),
              rs.getString("sha256"),
              rs.getLong("size"),
              rs.getString("metadata"),
              rs.getBoolean("published"),
              java.time.Instant.ofEpochMilli(rs.getLong("created_at")));

  public List<Artifact> listAll() {
    return db.sql("select * from artifact order by created_at desc").query(MAPPER).list();
  }

  public List<Artifact> list(Artifact.Kind kind) {
    return db.sql("select * from artifact where kind = :kind order by created_at desc")
        .param("kind", kind.name())
        .query(MAPPER)
        .list();
  }

  public List<Artifact> listPublished(Artifact.Kind kind) {
    return db.sql("select * from artifact where kind = :kind and published = true order by created_at desc")
        .param("kind", kind.name())
        .query(MAPPER)
        .list();
  }

  public Optional<Artifact> find(String id) {
    return db.sql("select * from artifact where id = :id").param("id", id).query(MAPPER).optional();
  }

  public Optional<Artifact> findPlugin(String artifactId, String version) {
    return db.sql(
            """
            select * from artifact
            where kind = 'plugin' and artifact_id = :artifact and version = :version and published = true
            order by created_at desc limit 1
            """)
        .param("artifact", artifactId)
        .param("version", version)
        .query(MAPPER)
        .optional();
  }

  /** The row in this slot regardless of publication state, so a replacement can remove the old files. */
  public Optional<Artifact> findPluginVersion(String artifactId, String version) {
    return db.sql(
            """
            select * from artifact
            where kind = 'plugin' and artifact_id = :artifact and version = :version
            order by created_at desc limit 1
            """)
        .param("artifact", artifactId)
        .param("version", version)
        .query(MAPPER)
        .optional();
  }

  /** The row in this slot regardless of publication state, so a re-publish can be refused. */
  public Optional<Artifact> findSkillVersion(String artifactId, String version) {
    return db.sql(
            """
            select * from artifact
            where kind = 'skill' and artifact_id = :artifact and version = :version
            order by created_at desc limit 1
            """)
        .param("artifact", artifactId)
        .param("version", version)
        .query(MAPPER)
        .optional();
  }

  public Optional<Artifact> findLatestPlugin(String artifactId) {
    return db.sql(
            """
            select * from artifact
            where kind = 'plugin' and artifact_id = :artifact and published = true
            order by created_at desc limit 1
            """)
        .param("artifact", artifactId)
        .query(MAPPER)
        .optional();
  }

  public Optional<Artifact> findApp(String channel, String fileName) {
    return db.sql(
            """
            select * from artifact
            where kind = 'app' and channel = :channel and file_name = :file and published = true
            order by created_at desc limit 1
            """)
        .param("channel", channel)
        .param("file", fileName)
        .query(MAPPER)
        .optional();
  }

  /** The slot a replacement is about to overwrite, regardless of publication state. */
  public Optional<Artifact> findAppFile(String channel, String fileName) {
    return db.sql(
            """
            select * from artifact
            where kind = 'app' and channel = :channel and file_name = :file
            order by created_at desc limit 1
            """)
        .param("channel", channel)
        .param("file", fileName)
        .query(MAPPER)
        .optional();
  }

  public void insert(Artifact a) {
    db.sql(
            """
            insert into artifact (id, kind, artifact_id, version, channel, platform, name, file_name,
              storage_path, sha256, size, metadata, published, created_at)
            values (:id, :kind, :artifact, :version, :channel, :platform, :name, :file,
              :path, :sha256, :size, :metadata, :published, :created)
            """)
        .param("id", a.id())
        .param("kind", a.kind().name())
        .param("artifact", a.artifactId())
        .param("version", a.version())
        .param("channel", a.channel())
        .param("platform", a.platform())
        .param("name", a.name())
        .param("file", a.fileName())
        .param("path", a.storagePath())
        .param("sha256", a.sha256())
        .param("size", a.size())
        .param("metadata", a.metadata())
        .param("published", a.published() ? 1 : 0)
        .param("created", a.createdAt().toEpochMilli())
        .update();
  }

  public void delete(String id) {
    db.sql("delete from artifact where id = :id").param("id", id).update();
  }

  public void setPublished(String id, boolean published) {
    db.sql("update artifact set published = :published where id = :id")
        .param("published", published ? 1 : 0)
        .param("id", id)
        .update();
  }

  /** Removes the previous row for the same logical slot before a replacement is inserted. */
  public void deletePluginVersion(String artifactId, String version) {
    db.sql("delete from artifact where kind = 'plugin' and artifact_id = :artifact and version = :version")
        .param("artifact", artifactId)
        .param("version", version)
        .update();
  }

  public void deleteSkillVersion(String artifactId, String version) {
    db.sql("delete from artifact where kind = 'skill' and artifact_id = :artifact and version = :version")
        .param("artifact", artifactId)
        .param("version", version)
        .update();
  }

  public void deleteAppFile(String channel, String fileName) {
    db.sql("delete from artifact where kind = 'app' and channel = :channel and file_name = :file")
        .param("channel", channel)
        .param("file", fileName)
        .update();
  }
}
