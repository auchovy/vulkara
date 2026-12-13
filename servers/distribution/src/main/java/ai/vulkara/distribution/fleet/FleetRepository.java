package ai.vulkara.distribution.fleet;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
public class FleetRepository {

  private final JdbcClient db;

  public FleetRepository(JdbcClient db) {
    this.db = db;
  }

  private static final RowMapper<FleetMachine> MACHINE =
      (rs, row) ->
          new FleetMachine(
              rs.getString("id"),
              rs.getString("name"),
              rs.getString("version"),
              rs.getString("platform"),
              Instant.ofEpochMilli(rs.getLong("last_seen")));

  private static final RowMapper<FleetShare> SHARE =
      (rs, row) ->
          new FleetShare(
              rs.getString("id"),
              rs.getString("source_id"),
              rs.getString("target_id"),
              rs.getString("session_id"),
              rs.getString("title"),
              rs.getString("status"),
              rs.getString("error"),
              Instant.ofEpochMilli(rs.getLong("created_at")),
              Instant.ofEpochMilli(rs.getLong("updated_at")));

  public void upsertMachine(FleetMachine machine) {
    db.sql(
            """
            insert into fleet_machine (id, name, version, platform, last_seen)
            values (:id, :name, :version, :platform, :seen)
            on conflict (id) do update set
              name = excluded.name,
              version = excluded.version,
              platform = excluded.platform,
              last_seen = excluded.last_seen
            """)
        .param("id", machine.id())
        .param("name", machine.name())
        .param("version", machine.version())
        .param("platform", machine.platform())
        .param("seen", machine.lastSeen().toEpochMilli())
        .update();
  }

  public void touchMachine(String id, Instant lastSeen) {
    db.sql("update fleet_machine set last_seen = :seen where id = :id")
        .param("seen", lastSeen.toEpochMilli())
        .param("id", id)
        .update();
  }

  public Optional<FleetMachine> machine(String id) {
    return db.sql("select * from fleet_machine where id = :id").param("id", id).query(MACHINE).optional();
  }

  public List<FleetMachine> machines() {
    return db.sql("select * from fleet_machine order by last_seen desc").query(MACHINE).list();
  }

  /** Inserting the same client-chosen id twice keeps the first package, which is what makes a retry safe. */
  public boolean insertShareIfAbsent(FleetShare share) {
    return db.sql(
                """
                insert into fleet_share
                  (id, source_id, target_id, session_id, title, status, error, created_at, updated_at)
                values
                  (:id, :source, :target, :session, :title, :status, :error, :created, :updated)
                on conflict (id) do nothing
                """)
            .param("id", share.id())
            .param("source", share.sourceId())
            .param("target", share.targetId())
            .param("session", share.sessionId())
            .param("title", share.title())
            .param("status", share.status())
            .param("error", share.error())
            .param("created", share.createdAt().toEpochMilli())
            .param("updated", share.updatedAt().toEpochMilli())
            .update()
        > 0;
  }

  public Optional<FleetShare> share(String id) {
    return db.sql("select * from fleet_share where id = :id").param("id", id).query(SHARE).optional();
  }

  /** What waits for one machine, newest first. */
  public List<FleetShare> incoming(String machineId, int limit) {
    return db.sql(
            """
            select * from fleet_share
            where target_id = :target and status = 'pending'
            order by created_at desc limit :limit
            """)
        .param("target", machineId)
        .param("limit", limit)
        .query(SHARE)
        .list();
  }

  /** What this machine sent, including finished packages so its list keeps its history for a day. */
  public List<FleetShare> outgoing(String machineId, int limit) {
    return db.sql(
            """
            select * from fleet_share
            where source_id = :source
            order by created_at desc limit :limit
            """)
        .param("source", machineId)
        .param("limit", limit)
        .query(SHARE)
        .list();
  }

  public int setStatus(String id, String status, String error, String sessionId, Instant at) {
    return db.sql(
            """
            update fleet_share
            set status = :status, error = :error, session_id = :session, updated_at = :at
            where id = :id
            """)
        .param("status", status)
        .param("error", error)
        .param("session", sessionId)
        .param("at", at.toEpochMilli())
        .param("id", id)
        .update();
  }

  public List<FleetShare> createdBefore(Instant instant) {
    return db.sql("select * from fleet_share where created_at < :before")
        .param("before", instant.toEpochMilli())
        .query(SHARE)
        .list();
  }

  public void deleteShare(String id) {
    db.sql("delete from fleet_share where id = :id").param("id", id).update();
  }
}
