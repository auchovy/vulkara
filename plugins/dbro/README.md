# DBRO

只读查询八种后端：达梦 8、MySQL、PostgreSQL、Oracle、Redis、Elasticsearch、RabbitMQ、ActiveMQ。

对外只有一个查询入口 `dbro.query`，语句用后端自己的语言写：

| 后端 | 语句 |
| --- | --- |
| 达梦 / MySQL / PostgreSQL / Oracle | SQL，如 `select * from orders limit 10` |
| Redis | 命令，如 `HGETALL orders:42` |
| Elasticsearch / RabbitMQ / ActiveMQ | HTTP 请求行，如 `GET /orders/_search`；需要 body 的读用 `POST`，body 单独放在 `body` 字段 |

另有 `dbro.sources`（数据源与口令来源）和 `dbro.doctor`（每个数据源一次轻量读取）。

## 代码结构

- `src/driver.ts` —— 唯一的契约：`Driver`、`Request`、`Result`，以及超时和取消。八个后端都只实现这一个接口。
- `src/drivers/*.ts` —— 八个实现，各自负责自己的语句语言、只读规则和传输。`http.ts` 是三个 HTTP 后端共用的
  请求行解析与发送。
- `src/registry.ts` —— 方言到实现的映射。工具只查这张表，不按引擎分支。
- `src/gate.ts` —— SQL 扫描器：区分字符串、引号标识符和注释，MySQL 的 `/*! ... */` 按代码扫描。
- `src/sources.ts` —— 配置解析。
- `src/tools.ts` —— 三个工具。

## 只读边界

门禁在驱动内部、发请求之前执行：

- SQL：单条语句，首词按引擎白名单（Oracle 只有 `select`，因为 `EXPLAIN PLAN FOR` 会写计划表）；`into`、
  `for update`、`nextval()`、`setval()`、`dblink_exec`、`lo_import` 等拒绝；再包一层只读事务并回滚。
  **只读事务开不起来时直接失败**，不会退化成"只有语句检查兜底"。
- Redis：白名单命令，其余全拒，包括 `KEYS`（阻塞）、`SORT`（可 `STORE`）、`GETEX`/`GETDEL`（写）、
  `EVAL`/`SCRIPT`/`FUNCTION`（任意代码）、`CONFIG`/`CLIENT`/`DEBUG`/`ACL`。
- Elasticsearch：`GET`/`HEAD` 都是读；`POST` 只放行 `_search`、`_msearch`、`_count`、`_field_caps`、`_analyze`、
  `_explain`、`_validate`、`_rank_eval`、`_search_shards`、`_sql`、`_async_search`、`_eql`、`_mget`、`_resolve`。
  `PUT`/`DELETE` 进不来，所以 `_bulk`、`_update_by_query`、`_reindex`、`_refresh` 都到不了服务端。
- RabbitMQ：只 `GET`，路径缺 `/api` 前缀时自动补。
- ActiveMQ：只放行 Jolokia 的 `read`/`list`/`search`/`version`；`exec` 和自带 message REST 接口拒绝——后者一次
  `GET` 就等于消费掉一条消息。
- HTTP 三个后端：路径先解析成 URL，再校验 origin 必须等于配置的主机，`//`、`\`、绝对地址都出不去；不跟随重定向，
  3xx 直接报错并给出 Location。

## 配置数据源

`vulkara.json` 的插件 options 是项目级静态配置，插件设置的 `sources` 是用户级运行配置，同名条目后者覆盖前者：

```json
{
  "plugins": {
    "vulkara.dbro": {
      "defaultSource": "mall",
      "sources": [
        "biz=dm://SYSDBA@10.0.0.5:5236/BIZ",
        "mysql://readonly@10.0.0.6:3306/im",
        "fin=ora://scott@10.0.0.8:1521/ORCLPDB1",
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

字符串格式是 `名字=方言://用户@主机:端口/库`，`名字=` 可省略。`database` 的含义随引擎变化：达梦是 schema，
MySQL 是库名（必填），PostgreSQL 是连接库（省略时 `postgres`），Oracle 是服务名（必填），Redis 是逻辑库编号
（省略时 0），HTTP 引擎不用。`rediss://` 或 `?secure=true` 走 TLS，只对 Redis 和三个 HTTP 引擎生效。

口令查找顺序：插件加密凭据 `source.<name>.password` → 条目里的明文 `password` → `passwordEnv` →
`DBRO_<NAME>_PASSWORD` → 引擎自己的环境变量（`DM8_PASSWORD` 等）→ 引擎默认（达梦 `SYSDBA`、RabbitMQ
`guest`、ActiveMQ `admin`，其余空口令）。HTTP 引擎用 `user` + 口令做 Basic 认证。

## 构建与打包

```sh
bun run build   # dist/server/main.js（含五个驱动）+ dist/skills
bun run pack    # ~/.distribution/plugins/vulkara.dbro/<version>/
```

`build` 用 `Bun.build` 把入口和驱动（`mysql2`、`pg`、`dmdb`、`oracledb`、`ioredis`）打进单个 `main.js`；宿主模块
（`effect`、`@vulkara/vix`、`@vulkara/schema`）保持 external，与宿主共享模块实例。目标机器不需要 Python、JDBC
或 Oracle Instant Client。
