# DBRO

让助手直接查你的数据库。它执行的都是查询，写操作在发出去之前就被拦掉。

## 用它做什么

你不用自己写 SQL，用平常的话问就行：

- 「昨天的订单比前天少了 30 笔，是哪一步掉的？」
- 「支付队列现在堆了多少条，最老的那条等了多久？」
- 「这个用户上个月改过哪些资料？」

助手把你的问题翻成对应后端听得懂的话：SQL、一条 Redis 命令，或者一行 HTTP 请求。发过去之后，它把结果整理成表格或文字给你。

## 配置数据源

写在 `vulkara.json` 的插件 options 里，或者写在客户端插件设置的 `sources` 里。两处都认，同名的条目以插件设置为准，所以项目里的默认配置可以被本机覆盖。条目可以是字符串，也可以是对象，两种混着写没问题。

```json
{
  "plugins": {
    "vulkara.dbro": {
      "defaultSource": "biz",
      "sources": [
        "biz=dm://SYSDBA@10.0.0.5:5236/BIZ",
        "mysql://readonly@10.0.0.6:3306/im",
        "cache=redis://10.0.0.9:6379/0",
        "mq=rabbitmq://monitor@10.0.0.11:15672",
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

字符串的格式是 `名字=方言://用户@主机:端口/库`。`名字=` 可以省略，省略时用方言和地址自动拼一个。方言写 `dm`、`mysql`、`pg`、`ora`、`redis`、`es`、`rabbitmq`、`activemq`，`dameng`、`postgres`、`oracle`、`elasticsearch` 这类别名也认。

`database` 的意思随引擎变：达梦是 schema，MySQL 是库名（必填），PostgreSQL 是连接的库（不写就用 `postgres`），Oracle 是服务名（必填），Redis 是逻辑库编号（不写就是 0）。三个 HTTP 引擎不用这一栏。

Redis 和 HTTP 引擎要走 TLS，就写 `rediss://`，或者在末尾加 `?secure=true`。SQL 引擎不认这个参数，写了也还是明文连接。

`defaultSource` 是助手没指定数据源时用的那个。

口令按下面的顺序找，找到第一个就用：

1. 插件里存的加密凭据 `source.<名字>.password`
2. 条目里直接写的 `password`
3. 条目里 `passwordEnv` 指定的环境变量
4. 环境变量 `DBRO_<名字>_PASSWORD`
5. 引擎自己的环境变量，比如 `PGPASSWORD`、`MYSQL_PASSWORD`
6. 引擎自带默认值：达梦 `SYSDBA`、RabbitMQ `guest`、ActiveMQ `admin`，其余是空口令

口令不用写进工具调用，助手也拿不到它。

## 支持的后端

达梦 8、MySQL、PostgreSQL、Oracle、Redis、Elasticsearch、RabbitMQ、ActiveMQ。

每种后端的「语句」就是它自己那一套：

- 达梦 8、MySQL、PostgreSQL、Oracle：SQL，比如 `select * from orders limit 10`。
- Redis：一条 Redis 命令，比如 `HGETALL orders:42`。
- Elasticsearch、RabbitMQ、ActiveMQ：一行 HTTP 请求，比如 `GET /orders/_search`。需要正文的读请求在请求行里写 `POST`，正文单独放在 `body` 字段。

## 它不会做的事

写入语句在请求发出去之前就被拒掉，服务端根本收不到，包括 `for update`、Redis 的 `EVAL`、RabbitMQ 管理接口上的写入。建表和改表也进不来。被拒的语句就按拒了处理，不会换个写法再试。

不消费消息。ActiveMQ 自带的 message REST 接口读一次就等于消费掉一条，所以这个接口直接不开。

一次调用只跑一条语句。想查两张表，分两次。

`dbro.sources` 只告诉你口令是从哪个来源取到的，不会把口令原文返回。

## 连不上的时候

先跑 `dbro.doctor`。它对每个数据源各做一次轻量读取，直接点名连不上的那个，并给出原因，不用一条一条猜。

再跑 `dbro.sources` 看地址、库名和口令来源对不对。配置写错时它会直接报出来，不会悄悄丢掉那一条。

## 几个限制

SQL 结果默认最多 200 行，连接和语句超时默认 30 秒，都能在插件设置里改，超时上限 120 秒。

输出超过 20 万个字符会被截断，这时得自己加过滤条件或者先聚合再查。

引擎开不了只读事务时会直接报错，不会只检查一遍语句就放行。
