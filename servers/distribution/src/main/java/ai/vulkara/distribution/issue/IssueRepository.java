package ai.vulkara.distribution.issue;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
public class IssueRepository {

  private final JdbcClient db;

  public IssueRepository(JdbcClient db) {
    this.db = db;
    addNestedReplies(db);
    addTypeAndStatus(db);
  }

  /** Stores created before threaded replies keep their table; the column is added in place once. */
  private static void addNestedReplies(JdbcClient db) {
    var columns = columns(db, "issue_comment");
    if (!columns.isEmpty() && !columns.contains("parent_id")) {
      db.sql("alter table issue_comment add column parent_id text").update();
    }
  }

  /** Issues written before types and statuses existed keep their rows; the columns are added in place once. */
  private static void addTypeAndStatus(JdbcClient db) {
    var columns = columns(db, "issue");
    if (columns.isEmpty()) {
      return;
    }
    if (!columns.contains("type")) {
      db.sql("alter table issue add column type text not null default 'other'").update();
    }
    if (!columns.contains("status")) {
      db.sql("alter table issue add column status text not null default 'open'").update();
    }
  }

  private static List<String> columns(JdbcClient db, String table) {
    return db.sql("pragma table_info(" + table + ")")
        .query((rs, row) -> rs.getString("name"))
        .list();
  }

  private static final RowMapper<Issue> ISSUE =
      (rs, row) ->
          new Issue(
              rs.getString("id"),
              rs.getString("title"),
              rs.getString("description"),
              rs.getString("type"),
              rs.getString("status"),
              rs.getString("author_id"),
              rs.getString("author_name"),
              Instant.ofEpochMilli(rs.getLong("created_at")));

  private static final RowMapper<Issue.Summary> SUMMARY =
      (rs, row) ->
          new Issue.Summary(
              rs.getString("id"),
              rs.getString("title"),
              rs.getString("type"),
              rs.getString("status"),
              rs.getString("author_id"),
              rs.getString("author_name"),
              rs.getInt("comment_count"),
              Instant.ofEpochMilli(rs.getLong("created_at")));

  private static final RowMapper<Issue.Comment> COMMENT =
      (rs, row) ->
          new Issue.Comment(
              rs.getString("id"),
              rs.getString("body"),
              rs.getString("parent_id"),
              rs.getString("author_id"),
              rs.getString("author_name"),
              Instant.ofEpochMilli(rs.getLong("created_at")));

  private static final RowMapper<IssueAttachment> ATTACHMENT =
      (rs, row) ->
          new IssueAttachment(
              rs.getString("id"),
              rs.getString("file_name"),
              rs.getString("mime"),
              rs.getString("storage_path"),
              rs.getString("sha256"),
              rs.getLong("size"),
              Instant.ofEpochMilli(rs.getLong("created_at")));

  /** The list is public, so the row carries only what the overview shows; the body comes with the detail. */
  public List<Issue.Summary> list(String like, int limit, int offset) {
    return db.sql(
            """
            select i.id, i.title, i.type, i.status, i.author_id, i.author_name, i.created_at,
              (select count(*) from issue_comment c where c.issue_id = i.id) as comment_count
            from issue i
            where i.title like :q escape '\\' or i.description like :q escape '\\'
            order by i.created_at desc, i.id
            limit :limit offset :offset
            """)
        .param("q", like)
        .param("limit", limit)
        .param("offset", offset)
        .query(SUMMARY)
        .list();
  }

  public long countIssues(String like) {
    return db.sql(
            """
            select count(*) from issue
            where title like :q escape '\\' or description like :q escape '\\'
            """)
        .param("q", like)
        .query(Long.class)
        .single();
  }

  public Optional<Issue> find(String id) {
    return db.sql("select * from issue where id = :id").param("id", id).query(ISSUE).optional();
  }

  /** Paging counts threads, so one page is "one page of roots", never half a discussion. */
  public long countThreads(String issueId) {
    return db.sql("select count(*) from issue_comment where issue_id = :issue and parent_id is null")
        .param("issue", issueId)
        .query(Long.class)
        .single();
  }

  /**
   * One page of top-level comments together with all of their replies. Slicing the tree by row instead would drop
   * replies onto pages nobody opens.
   */
  public List<Issue.Comment> thread(String issueId, int limit, int offset) {
    return db.sql(
            """
            with recursive page(id) as (
              select id from (
                select id from issue_comment
                where issue_id = :issue and parent_id is null
                order by created_at, id
                limit :limit offset :offset
              )
              union all
              select c.id from issue_comment c join page p on c.parent_id = p.id
            )
            select c.* from issue_comment c join page p on p.id = c.id
            order by c.created_at, c.id
            """)
        .param("issue", issueId)
        .param("limit", limit)
        .param("offset", offset)
        .query(COMMENT)
        .list();
  }

  public void insert(Issue issue) {
    db.sql(
            """
            insert into issue (id, title, description, type, status, author_id, author_name, created_at)
            values (:id, :title, :description, :type, :status, :author, :name, :created)
            """)
        .param("id", issue.id())
        .param("title", issue.title())
        .param("description", issue.description())
        .param("type", issue.type())
        .param("status", issue.status())
        .param("author", issue.authorId())
        .param("name", issue.authorName())
        .param("created", issue.createdAt().toEpochMilli())
        .update();
  }

  public void setStatus(String id, String status) {
    db.sql("update issue set status = :status where id = :id")
        .param("status", status)
        .param("id", id)
        .update();
  }

  public void insertComment(String issueId, Issue.Comment comment) {
    db.sql(
            """
            insert into issue_comment (id, issue_id, parent_id, body, author_id, author_name, created_at)
            values (:id, :issue, :parent, :body, :author, :name, :created)
            """)
        .param("id", comment.id())
        .param("issue", issueId)
        .param("parent", comment.parentId())
        .param("body", comment.body())
        .param("author", comment.authorId())
        .param("name", comment.authorName())
        .param("created", comment.createdAt().toEpochMilli())
        .update();
  }

  public boolean hasComment(String issueId, String commentId) {
    return db.sql("select 1 from issue_comment where issue_id = :issue and id = :id")
        .param("issue", issueId)
        .param("id", commentId)
        .query(Integer.class)
        .optional()
        .isPresent();
  }

  public void insertAttachment(IssueAttachment attachment) {
    db.sql(
            """
            insert into issue_attachment (id, file_name, mime, storage_path, sha256, size, created_at)
            values (:id, :file, :mime, :path, :sha256, :size, :created)
            """)
        .param("id", attachment.id())
        .param("file", attachment.fileName())
        .param("mime", attachment.mime())
        .param("path", attachment.storagePath())
        .param("sha256", attachment.sha256())
        .param("size", attachment.size())
        .param("created", attachment.createdAt().toEpochMilli())
        .update();
  }

  public Optional<IssueAttachment> findAttachment(String id) {
    return db.sql("select * from issue_attachment where id = :id")
        .param("id", id)
        .query(ATTACHMENT)
        .optional();
  }
}
