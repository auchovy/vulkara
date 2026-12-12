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

create table if not exists fleet_machine (
  id text not null primary key,
  name text not null,
  version text not null default '',
  platform text not null default '',
  last_seen integer not null
);

-- 会话正文不在这里：只记索引和状态，正文落在 data/files/fleet/shares/<id>.json。
create table if not exists fleet_share (
  id text not null primary key,
  source_id text not null,
  target_id text not null,
  session_id text not null,
  title text not null,
  status text not null default 'pending',
  error text,
  created_at integer not null,
  updated_at integer not null
);

create index if not exists fleet_share_target on fleet_share(target_id, status, created_at);
create index if not exists fleet_share_source on fleet_share(source_id, created_at);

-- 安装包的外链节点：包本身不再上传到这台机器，只登记名字和地址。
create table if not exists app_mirror (
  id text not null primary key,
  channel text not null,
  platform text not null,
  version text not null,
  name text not null,
  url text not null,
  published integer not null default 1,
  created_at integer not null
);

create index if not exists app_mirror_slot on app_mirror(channel, platform, version, published);
