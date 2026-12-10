create table if not exists artifact (
  id text not null primary key,
  kind text not null,
  artifact_id text not null,
  version text not null,
  channel text not null default '',
  platform text not null default '',
  name text not null default '',
  file_name text not null,
  storage_path text not null,
  sha256 text not null,
  size integer not null,
  metadata text,
  published integer not null default 1,
  created_at integer not null
);

create index if not exists artifact_kind on artifact(kind, artifact_id, published);
create index if not exists artifact_app on artifact(kind, channel, file_name);

create table if not exists issue (
  id text not null primary key,
  title text not null,
  description text not null,
  type text not null default 'other',
  status text not null default 'open',
  author_id text not null,
  author_name text not null,
  created_at integer not null
);

create index if not exists issue_created on issue(created_at);

create table if not exists issue_comment (
  id text not null primary key,
  issue_id text not null,
  parent_id text,
  body text not null,
  author_id text not null,
  author_name text not null,
  created_at integer not null
);

create index if not exists issue_comment_issue on issue_comment(issue_id, created_at);

create table if not exists issue_attachment (
  id text not null primary key,
  file_name text not null,
  mime text not null,
  storage_path text not null,
  sha256 text not null,
  size integer not null,
  created_at integer not null
);
