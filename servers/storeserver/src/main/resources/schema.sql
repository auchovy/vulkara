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

-- 每个制品被下载了多少次、多少字节；只记索引，写入发生在一次响应结束时。
create table if not exists download_stat (
  artifact_id text not null primary key,
  requests integer not null default 0,
  bytes integer not null default 0,
  last_at integer not null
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
