# DBRO

`@vulkara/plugin-dbro` 把只读查询门面封装成 `.vix`，用一组 `dbro.*` 工具覆盖八种后端：

| 类别 | 后端 | 查询方式 |
| --- | --- | --- |
| SQL | 达梦 8、MySQL、PostgreSQL、Oracle | 单条 `select` 类语句 |
| 键值 | Redis | 只读命令 |
| HTTP | Elasticsearch、RabbitMQ、ActiveMQ | 只读 HTTP 请求 |

所有驱动随插件打包：`mysql2`、`pg`、`dmdb`、`oracledb`（thin 模式）、`ioredis` 都是纯 JavaScript，
构建时内联进 `dist/server/main.js`。运行期不需要本机装 Python、驱动、Instant Client 或任何工具目录。

打出来的单文件在 `~/.distribution/plugins/changhong.vulkara.dbro/<version>/`，安装后解包到
`~/.vulkara/vix/changhong.vulkara.dbro/`。包内包含服务端入口 `server/main.js` 和 `dbro` 技能。

## 工具

| 工具 | 作用 |
| --- | --- |
| `dbro.sources` | 已配置数据源、默认标记、口令来源和配置错误。从不返回明文口令。 |
| `dbro.query` | 执行单条只读 SQL，返回渲染好的文本表格。 |
| `dbro.redis` | 执行单条只读 Redis 命令，返回原始回复。 |
| `dbro.request` | 对 ES / RabbitMQ / ActiveMQ 的管理接口发一次只读 HTTP 请求。 |
| `dbro.tables` | 按方言列出当前库或指定 schema 的表和视图。 |
| `dbro.columns` | 按方言列出单表的列名、类型、可空性与默认值。 |
| `dbro.doctor` | 自检：内置驱动，以及每个已配置数据源的一次轻量读取。 |

工具按后端分组，输入结构不同：SQL 传 `sql`，Redis 传 `command` + `args`，HTTP 传 `path` +
可选 `method` / `body`。传错分组会直接报错并指出该用哪个工具。

## 只读边界

没有任何写开关，三层防线：

1. 语句级门禁（`gate.ts` / `redis.ts` / `http.ts`）在发请求之前判定。
2. 引擎级只读（SQL 的只读事务；其余引擎本身没有读事务，只能靠第 1 层）。
3. 拒绝即报错，不重试、不改写语句。

### SQL

- 只放行单条语句，首词按引擎白名单：MySQL / PostgreSQL 允许 `select` / `show` / `desc` / `describe` /
  `explain`；达梦去掉 `explain`；Oracle 只允许 `select`（`EXPLAIN PLAN FOR` 会写计划表）。
- 语句内出现 `into`、`for update`、`for share`、`lock in share mode`、`nextval()`、`setval()`、
  `pg_terminate_backend`、`dblink_exec`、`lo_import` 等写法会被拒绝。字符串字面量、引号标识符和注释里的
  同名文字不算；MySQL 可执行的 `/*! ... */` 注释按代码扫描。
- 查询在只读事务内执行（MySQL `START TRANSACTION READ ONLY`、PostgreSQL `SET TRANSACTION READ ONLY`、
  达梦与 Oracle 的 `SET TRANSACTION READ ONLY`），结束一律回滚。

### Redis

只执行白名单里的只读命令，其余一律拒绝，包括看起来无害但会改状态的：`KEYS`（阻塞服务端）、
`SORT`（可带 `STORE`）、`GETEX` / `GETDEL`（写入）、`EVAL` / `SCRIPT` / `FUNCTION`（执行任意代码）、
`CONFIG` / `CLIENT` / `DEBUG` / `SLOWLOG` / `ACL`（暴露或改动服务端内部）。
带子命令的按子命令判定：`OBJECT ENCODING`、`MEMORY USAGE`、`XINFO STREAM`、`JSON.GET` 等。

### HTTP

- Elasticsearch：`GET` / `HEAD` 都是读；`POST` 只放行官方文档定义为读的端点
  （`_search`、`_msearch`、`_count`、`_field_caps`、`_analyze`、`_explain`、`_validate`、`_rank_eval`、
  `_search_shards`、`_sql`、`_async_search`、`_eql`、`_mget`、`_resolve`）。`PUT` / `DELETE` 一律拒绝，
  所以 `_bulk`、`_update_by_query`、`_delete_by_query`、`_reindex`、`_refresh` 都到不了服务端。
- RabbitMQ：管理接口只用 `GET`（路径缺 `/api` 前缀时代补上）。发布、purge、ack 都是别的动词，进不来。
- ActiveMQ：只放行 Jolokia 的读操作 `read` / `list` / `search` / `version`，路径必须是
  `/api/jolokia/...` 或 Artemis 的 `/console/jolokia/...`。`exec` / `write` 和 ActiveMQ 自带的 message REST
  接口都被拒绝——后者一次 `GET` 就等于消费掉一条消息。

## 配置数据源

`vulkara.json` 的插件 options 是项目级静态配置，插件设置的 `sources` 是用户级运行配置，同名条目后者覆盖前者：

```json
{
  "plugins": {
    "changhong.vulkara.dbro": {
      "defaultSource": "mall",
      "sources": [
        "biz=dm://SYSDBA@10.0.0.5:5236/BIZ",
        "mysql://readonly@10.0.0.6:3306/im",
        "ora://readonly@10.0.0.8:1521/ORCLPDB1",
        "cache=redis://10.0.0.9:6379/0",
        "logs=es://10.0.0.10:9200",
        "mq=rabbitmq://monitor@10.0.0.11:15672",
        "amq=activemq://admin@10.0.0.12:8161",
        {
          "name": "report",
          "dialect": "pg",
          "host": "10.0.0.7",
          "port": 5432,
          "user": "readonly",
          "database": "analytics",
          "secure": true,
          "passwordEnv": "REPORT_PG_PASSWORD"
        }
      ]
    }
  }
}
```

字符串格式是 `名字=方言://用户@主机:端口/库`，`名字=` 可省略，省略时用 `方言:主机/库` 自动命名。
`rediss://` 或 `?secure=true` 走 TLS；`secure` 只对 redis 和三个 HTTP 引擎生效。

`database` 的含义随引擎变化：达梦是 schema，MySQL 是库名（必填），PostgreSQL 是连接库（省略时 `postgres`），
Oracle 是服务名（必填），Redis 是逻辑库编号（省略时 0），HTTP 引擎不用。`dbro.tables` / `dbro.columns`
的 `schema` 只影响这两个工具。

口令查找顺序：插件加密凭据 `source.<name>.password` → 条目里的明文 `password` → `passwordEnv` →
`DBRO_<NAME>_PASSWORD` → `DM8_PASSWORD` / `MYSQL_PASSWORD` / `PGPASSWORD` / `ORACLE_PASSWORD` /
`REDIS_PASSWORD` / `ELASTICSEARCH_PASSWORD` / `RABBITMQ_PASSWORD` / `ACTIVEMQ_PASSWORD` → 引擎默认
（达梦 `SYSDBA`、RabbitMQ `guest`、ActiveMQ `admin`，其余空口令）。

HTTP 引擎用 `user` + 口令做 Basic 认证。

不配置数据源也能用，直接给 `dialect`（可再给 `host` / `port` / `user` / `database`）临时连。

## 依赖

无外部安装。五种驱动随插件打包，目标机器不需要 Python、`pip`、JDBC 或 Oracle Instant Client：

- MySQL：`mysql2`
- PostgreSQL：`pg`
- 达梦 8：`dmdb`（官方 Node 驱动，纯 JS）
- Oracle：`oracledb`（thin 模式，纯 JS，不加载本地客户端库）
- Redis：`ioredis`
- 三个 HTTP 引擎：内置 `fetch`

## 构建与打包

```sh
bun run build   # dist/server/main.js（含驱动）+ dist/skills
bun run pack    # ~/.distribution/plugins/changhong.vulkara.dbro/<version>/
```

`build` 用 `Bun.build` 把入口和驱动打进单个 `main.js`；宿主模块（`effect`、`@vulkara/vix`、
`@vulkara/schema`）保持 external，与宿主共享模块实例。`pg-native` 是 `pg` 的可选原生绑定，被排除。
Oracle 的 `oracledb` postinstall 会尝试装二进制的 thick 客户端，本插件用不到，阻塞它不影响运行。
