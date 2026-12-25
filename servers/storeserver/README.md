# Vulkara Store

一个独立的制品分发服务：插件（`.vkx`）、技能（`SKILL.md`）和桌面安装包。单体 Spring Boot 应用，管理页面是内嵌的静态资源（`static/admin/` 下的 HTML、CSS 和 ES 模块），不需要额外的前端构建。

这个目录是一个独立的 Maven 项目，和仓库里的 TypeScript 包没有构建关系。

## 构建与运行

```sh
cd servers/storeserver
mvn package
java -jar target/vulkara-store-0.1.0.jar
```

开发时可以直接 `mvn spring-boot:run`。管理页面在 `http://localhost:8080/admin/`（`/` 也指向它）：没有令牌时以只读方式浏览公开目录，输入管理令牌后开启上传、下架、删除与任意制品下载。

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `STORE_PORT` | `8080` | HTTP 端口 |
| `STORE_DATA_DIR` | `./data` | SQLite 数据库和制品文件的根目录 |
| `STORE_ADMIN_TOKEN` | 未设置时随机生成 | 管理 API 的 Bearer token；随机生成时启动日志会打印一次 |
| `STORE_DOWNLOAD_TOKEN` | 空 | 下载 `.vkx` bundle 的令牌，与管理令牌互不通用；为空时拒绝所有 bundle 下载 |
| `STORE_FLEET_TOKEN` | 空 | 跨机接口令牌，与管理、下载令牌互不通用 |
| `STORE_PUBLIC_URL` | 空 | `catalog` 里下载 URL 的绝对前缀；空值时返回相对路径 |
| `STORE_VERSION` | `0.1.0` | `/api/v1/health` 与管理页状态面板展示的版本号 |

## 数据布局

```
data/
  store.db                              SQLite，只存索引
  files/
    plugins/<id>/<version>/<id>-<version>.vkx
    skills/<id>/<version>/SKILL.md
    skills/<id>/<version>/icon.svg      可选
    apps/<channel>/<file>               安装包、blockmap、latest*.yml
    .tmp/                               上传暂存，和 files 同一个文件系统
    .tmp/uploads/<id>/                  分块上传会话：<index>.part + session.json
```

SQLite 只保存元数据，文件原样落在磁盘上。删除一条记录会连同它独占的目录或文件一起删除。

## 只读 API

匿名可读。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/v1/catalog` | 插件和技能的目录；带 `ETag`，可 `If-None-Match` 换 304 |
| `GET` | `/api/v1/channels` | 当前有已发布安装包的通道 id 列表 |
| `GET` | `/api/v1/plugins/{id}/{version}/bundle` | 下载指定版本的 `.vkx` |
| `GET` | `/api/v1/plugins/{id}/latest/bundle` | 下载最新发布版本 |
| `GET` | `/api/v1/plugins/{id}/readme?version=` | 该版本里的 `README.md`，`text/markdown`；不带 `version` 取最新发布版本 |
| `GET` | `/api/v1/apps/{channel}` | 下载页清单：每个平台一条最新发布包 |
| `GET` | `/api/v1/apps/{channel}/history` | 各平台除最新版本以外的历史版本 |
| `GET` | `/api/v1/updates/{channel}/{fileName}` | `electron-updater` 的 generic feed |
| `GET` | `/api/v1/health` | 存活检查，返回 `{"status":"ok","version":…,"time":…}` |

### 下载、Range 与断点续传

所有文件下载（`.vkx`、安装包、更新 feed 里的文件）都支持标准 HTTP Range：

- 响应带强 ETag（制品的 sha256）、`Last-Modified` 和 `Accept-Ranges: bytes`；`If-None-Match` 命中回 304。
- 单段 `Range: bytes=…` 回 206 和 `Content-Range`；越界的范围回 416，并带 `Content-Range: bytes */<size>`。
- 续传时带 `If-Range: <ETag 或 Last-Modified>`：对不上就回整包 200，不会把两个版本拼成一个文件。
- 多段 Range、解析不了的 Range 一律回整包 200（HTTP 允许忽略 Range）。客户端要并行下载就开多条连接，每条要一段：把文件切成 8MiB 左右的分片，用 4 条以上的连接并发拉取，管理页的下载器就是这么做的（切分大小和并发数取 `/api/admin/system` 的 `upload.chunkBytes` / `upload.concurrency`）。
- 管理页下载器在浏览器端按分片并发 `fetch`，每片记录已收字节；暂停后从 `start + received` 续传，已经收完的分片不再请求。下载完成后在内存里按分片顺序组装 `Blob` 触发保存。

下载和分片上传都是阻塞 IO，并发上限是 `server.tomcat.threads.max`（现为 400），最大连接数是 `server.tomcat.max-connections`（现为 8192）。

每次流式下载响应结束（包括中断）都会按实际发出的字节写入 `download_stat` 表；管理页通过 `/api/admin/transfers` 看正在传输的连接，通过 `/api/admin/stats` 看按制品汇总的请求次数与字节数。多连接分片下载每一条连接各计一次请求、各计它发出的字节。

README 不在 `catalog` 里：它在详情页打开时才取，从已发布的 `.vkx` 里现读那一个条目，不另存副本。缺 README、版本未发布、版本不存在，一律 404，不用 403 确认存在性。

`/api/v1/apps/{channel}` 返回：

```json
[
  {
    "platform": "win-x64",
    "version": "3.6.0",
    "file": "Vulkara-Setup-3.6.0.exe",
    "url": "https://host/api/v1/updates/latest/Vulkara-Setup-3.6.0.exe",
    "sha256": "…",
    "size": 123456789,
    "publishedAt": "2026-12-10T09:00:00Z"
  }
]
```

- 每个平台只出一条，取 **semver 最大**的版本，不是最后上传的那个；回铸的旧版不会变成 latest。
- `latest*.yml` 和 `.blockmap` 只是更新的附属文件，不进这个数组；没有版本号或没有平台的行也不进。
- `platform` 是固定枚举：`win-x64`、`darwin-arm64`、`darwin-x64`。上传时带了别的值直接 400；不带平台的上传（如 `latest.yml`）仍然允许。

匿名读接口对 `GET`/`HEAD`/`OPTIONS` 开了 CORS（`Access-Control-Allow-Origin: *`，暴露 `ETag`、`Content-Length`、`Content-Range`、`Accept-Ranges`、`Content-Disposition`），管理接口不开。

`catalog` 的字段刻意对齐 Vulkara 的 `Plugin.LocalEntry` 和 `Skill.Info`：

```json
{
  "plugins": [
    {
      "id": "vulkara.dbro",
      "name": "DBRO",
      "display": { "name": "DBRO", "description": "...", "category": "data", "tools": ["dbro.*"] },
      "runtime": null,
      "versions": [
        {
          "version": "0.3.0",
          "file": "vulkara.dbro-0.3.0.vkx",
          "url": "/api/v1/plugins/vulkara.dbro/0.3.0/bundle",
          "sha256": "…",
          "size": 123456
        }
      ]
    }
  ],
  "skills": [
    {
      "id": "creator",
      "version": "1.0.0",
      "name": "Creator",
      "description": "...",
      "category": "developer-tools",
      "icon": "<svg …/>",
      "content": "# …",
      "updatedAt": "2026-12-10T08:00:00Z"
    }
  ]
}
```

`display` 和 `runtime` 原样来自 `.vkx` 的 `METAINF`；技能的 `content` 是 `SKILL.md` 去掉 frontmatter 后的正文。

## 管理 API

除健康检查和只读目录外，管理接口都需要：

```
Authorization: Bearer <STORE_ADMIN_TOKEN>
```

也接受 `X-Admin-Token`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/admin/artifacts?kind=plugin\|skill\|app` | 列出所有记录，含已下架 |
| `POST` | `/api/admin/artifacts` | multipart 上传，`kind` 必填 |
| `PATCH` | `/api/admin/artifacts/{id}` | `{"published": false}` 下架/上架 |
| `DELETE` | `/api/admin/artifacts/{id}` | 删除记录和文件 |
| `GET` | `/api/admin/artifacts/{id}/download` | 下载任意制品（含草稿与附属文件），同样支持 Range、ETag 与下载计数 |
| `GET` | `/api/admin/uploads` | 列出未完成的上传会话与进度 |
| `GET` | `/api/admin/uploads/{id}` | 会话状态与已到达的分片下标，续传前先问它 |
| `PUT` | `/api/admin/uploads/{id}/chunks/{index}` | 上传单个分片，可乱序、可重发 |
| `POST` | `/api/admin/uploads/{id}/complete` | 组装、校验并发布，缺片回 409 |
| `DELETE` | `/api/admin/uploads/{id}` | 放弃会话，连同已上传的分片一起删掉 |
| `GET` | `/api/admin/transfers` | 当前活跃的下载连接与未完成的上传会话 |
| `GET` | `/api/admin/stats` | 按制品汇总的下载请求次数、发送字节与最近下载时间 |
| `GET` | `/api/admin/system` | 版本、数据目录、线程与连接上限、上传策略、存储占用、凭据存在性 |

上传参数：

- `plugin`：`file`（`.vkx`）。`id` 和 `version` 从包内 `METAINF` 读取，表单值被忽略。
- `skill`：`file`（`SKILL.md`）、`id`、`version`，可选 `icon`（`icon.svg`，优先于 frontmatter 里的 `icon`）。
- `app`：`file`、`channel`、可选 `platform`/`version`。同名文件按 channel 覆盖，逐个文件上传。

### 分块上传

一个安装包几百 MB，单条 TCP 连接跑不满带宽。管理页对超过 16MB 的文件改用分块会话：每片 8MiB、四路连接并发，
断了只补没到的那几片；重新选择同一个文件时，管理页先查 `/api/admin/uploads` 找出匹配的会话，从 `/api/admin/uploads/{id}` 拿到已到达的分片下标，只发剩余分片。小文件仍然走一次 multipart。
上传策略由 `/api/admin/system` 的 `upload` 字段返回（`multipartThresholdBytes`、`chunkBytes`、`minChunkBytes`、`maxChunkBytes`、`concurrency`、`maxFileBytes`），页面不写死。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/admin/uploads` | 建会话：`{"kind","fileName","size","chunkSize",…}`，返回 `{id,chunkSize,chunks,size}` |
| `GET` | `/api/admin/uploads` | 列出未完成会话：`{id,kind,fileName,size,chunkSize,chunks,received,…}`，`received` 是已收分片数 |
| `GET` | `/api/admin/uploads/{id}` | 会话状态与已到达的分片下标，续传前先问它 |
| `PUT` | `/api/admin/uploads/{id}/chunks/{index}` | 请求体是这一片的原始字节，不套 multipart；可乱序、可重发 |
| `POST` | `/api/admin/uploads/{id}/complete` | 全部分片到位后组装、校验、发布；缺片回 409 |
| `DELETE` | `/api/admin/uploads/{id}` | 放弃会话，连同已上传的分片一起删掉 |

- `chunkSize` 取 1MiB–64MiB，`size` 上限 1024MB（和 multipart 一致）；每片长度都核对，最后一片是余数。
- 创建时就校验 kind 专属字段（技能 `id`/`version`、app 的 `channel`/`platform`、`.vkx` 后缀），不会等一个 G 落盘才报错。
- 会话是 `files/.tmp/uploads/<id>/` 下的一组 `<index>.part` 加 `session.json`；12 小时没动静会被清理。
- 发布走和 multipart 上传同一条校验路径，`.vkx` 仍然要逐项对哈希。

### 传输与下载统计

- `/api/admin/transfers` 返回 `{"downloads":[…],"uploads":[…]}`。`downloads` 每条对应一个正在发送的响应，包含制品、客户端地址、`start`/`end` 字节区间与已发送字节 `sent`；`uploads` 是未完成的上传会话。
- `/api/admin/stats` 返回 `{"items":[{artifactId,requests,bytes,lastAt}],"requests":…,"bytes":…}`，按请求次数倒序。一行统计对应一个制品记录（`Artifact.id`）；删除记录或同名覆盖安装包时旧记录的统计会一起清掉。
- `/api/admin/system` 返回 `version`、`publicUrl`、`dataDir`、`threadsMax`、`maxConnections`、`upload`、`storage`（数据目录、磁盘与制品占用）、`activeDownloads`、`activeUploads`、`credentials`（只返回令牌是否配置，不返回明文）与 `time`。

## 上传校验

- `.vkx` 是 gzip 压缩的 ustar tar。服务端读取 `METAINF`，再逐项核对其中 `files[].sha256`；任何一项不匹配都拒绝发布。
- 技能的 `category` 只接受 `automation`、`productivity`、`design`、`developer-tools`、`data`。客户端不认识的 shelf 会直接丢弃条目，所以这里提前拒绝。
- id、version、channel 只能是单个路径段：字母、数字、点、下划线、加号、连字符。

## 与 Vulkara 对接

1. 在 Vulkara server 的配置里加一个 registry 地址，拉 `/api/v1/catalog`。
2. 客户端把 `loadLocalCatalog` 切到远端数据源；`display`、`versions` 的形状不用改。
3. 插件安装时由 Vulkara server 下载 `url` 到临时文件，再复用现有的 `PluginBundle.install`（校验、staging、解包）。
4. 技能不需要下载接口：`catalog` 已经内联 `content`，现有 `file.write` 安装流程可以直接写 `SKILL.md`。
5. 桌面自动更新：把 `electron-builder.config.ts` 里三个 `publish.url` 指向 `https://<host>/api/v1/updates/<channel>/`，然后上传 electron-builder 产出的 `latest*.yml`、安装包和 `.blockmap`。

## 限制

- 技能目前只支持单个 `SKILL.md`。带脚本的多文件技能需要另定打包格式，不要在这个接口上加隐式约定。
- SQLite 只适合单实例。需要多副本时先换数据库，再考虑文件存储。
- 服务端不校验 `.vkx` 以外的签名；`.vkx` 自身的文件哈希是完整性校验，不是发布者身份认证。
