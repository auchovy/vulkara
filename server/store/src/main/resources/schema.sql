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
