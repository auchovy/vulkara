# Vulkara Distribution

一个独立的制品分发服务：插件（`.vix`）、技能（`SKILL.md`）和桌面安装包。单体 Spring Boot 应用，管理页面是内嵌的静态资源，不需要额外的前端构建。

这个目录是一个独立的 Maven 项目，和仓库里的 TypeScript 包没有构建关系。

## 构建与运行

```sh
cd servers/distribution
mvn package
java -jar target/vulkara-distribution-0.1.0.jar
```

开发时可以直接 `mvn spring-boot:run`。管理页面在 `http://localhost:8080/admin/`，公开的问题页在 `http://localhost:8080/issues`。

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DISTRIBUTION_PORT` | `8080` | HTTP 端口 |
| `DISTRIBUTION_DATA_DIR` | `./data` | SQLite 数据库和制品文件的根目录 |
| `DISTRIBUTION_ADMIN_TOKEN` | 未设置时随机生成 | 管理 API 的 Bearer token；随机生成时启动日志会打印一次 |
| `DISTRIBUTION_PUBLIC_URL` | 空 | `catalog` 里下载 URL 的绝对前缀；空值时返回相对路径 |

## 数据布局

```
data/
  distribution.db                       SQLite，只存索引
  files/
    plugins/<id>/<version>/<id>-<version>.vix
    skills/<id>/<version>/SKILL.md
    skills/<id>/<version>/icon.svg      可选
    apps/<channel>/<file>               安装包、blockmap、latest*.yml
    issues/attachments/<id>.<ext>       issue 和讨论里贴的图片
    .tmp/                               上传暂存，和 files 同一个文件系统
    .tmp/uploads/<id>/                  分块上传会话：<index>.part + session.json
```

SQLite 只保存元数据，文件原样落在磁盘上。删除一条记录会连同它独占的目录或文件一起删除。

## 只读 API

匿名可读。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/v1/catalog` | 插件和技能的目录；带 `ETag`，可 `If-None-Match` 换 304 |
| `GET` | `/api/v1/plugins/{id}/{version}/bundle` | 下载指定版本的 `.vix` |
| `GET` | `/api/v1/plugins/{id}/latest/bundle` | 下载最新发布版本 |
| `GET` | `/api/v1/plugins/{id}/readme?version=` | 该版本里的 `README.md`，`text/markdown`；不带 `version` 取最新发布版本 |
| `GET` | `/api/v1/apps/{channel}` | 下载页清单：每个平台一条最新发布包 |
| `GET` | `/api/v1/updates/{channel}/{fileName}` | `electron-updater` 的 generic feed |
| `GET` | `/api/v1/issues?q=&page=&size=` | 公开问题列表，含回复数；`q` 搜标题和正文，按时间倒序分页 |
| `GET` | `/api/v1/issues/{id}` | 单个问题，不含回复 |
| `GET` | `/api/v1/issues/{id}/comments?page=&size=` | 讨论分页：一页若干顶层回复，连同楼里全部回复 |
| `GET` | `/api/v1/issues/attachments/{id}` | issue 里的图片，`inline` 返回 |
| `GET` | `/api/v1/health` | 存活检查 |

### 下载、Range 与断点续传

所有文件下载（`.vix`、安装包、更新 feed 里的文件）都支持标准 HTTP Range：

- 响应带强 ETag（制品的 sha256）、`Last-Modified` 和 `Accept-Ranges: bytes`；`If-None-Match` 命中回 304。
- 单段 `Range: bytes=…` 回 206 和 `Content-Range`；越界的范围回 416，并带 `Content-Range: bytes */<size>`。
- 续传时带 `If-Range: <ETag 或 Last-Modified>`：对不上就回整包 200，不会把两个版本拼成一个文件。
- 多段 Range、解析不了的 Range 一律回整包 200（HTTP 允许忽略 Range）。客户端要并行下载就开多条连接，每条要一段。

下载和分片上传都是阻塞 IO，并发上限是 `server.tomcat.threads.max`（现为 400）。

README 不在 `catalog` 里：它在详情页打开时才取，从已发布的 `.vix` 里现读那一个条目，不另存副本。缺 README、版本未发布、版本不存在，一律 404，不用 403 确认存在性。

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

匿名读接口对 `GET`/`HEAD`/`OPTIONS` 开了 CORS（`Access-Control-Allow-Origin: *`，暴露 `ETag`、`Content-Length`），管理接口不开。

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
          "file": "vulkara.dbro-0.3.0.vix",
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

`display` 和 `runtime` 原样来自 `.vix` 的 `METAINF`；技能的 `content` 是 `SKILL.md` 去掉 frontmatter 后的正文。

## Issue 与讨论

`/issues` 是公开的问题页，列表和详情不需要任何 token。发帖和回复只需要署名，不建账号：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/v1/issues` | `{"title","description","type","authorId","authorName"}`，`type` 是 `bug`／`suggestion`／`other`，省略按 `other` |
| `POST` | `/api/v1/issues/{id}/comments` | `{"body","parentId","authorId","authorName"}`，`parentId` 为空即顶层 |
| `POST` | `/api/v1/issues/attachments` | multipart `file`，返回图片 URL |

- `authorId` 是工号，只接受字母、数字、点、下划线、连字符；`authorName` 是姓名。两个字段都必填，页面把它们缓存在浏览器的 `localStorage` 里。
- 描述和回复按原样存 Markdown，由页面渲染；后端不存 HTML。
- `type` 是 `bug`、`suggestion` 或 `other`，`status` 是 `open` 或 `closed`，列表和详情都会带上。新建页面按类型铺对应模板（Bug 是复现步骤／预期／实际／环境，建议是背景／建议／预期收益），已经写下的正文不会被模板覆盖。
- 关闭和重开走 `/api/admin/issues/{id}/status`，用的是和后台一致的 admin token；页面读取 `/admin/` 保存在 `localStorage` 里的同一个 token，有 token 的浏览器才会看到这个按钮。
- 回复可以指向同一 issue 里的另一条回复（`parentId`），页面按楼中楼缩进渲染；父级不在本 issue 里时返回 400。
- 列表和讨论都分页，响应形如 `{"items":[…],"page":1,"size":20,"total":42,"pages":3}`，每页默认 20 条（上限 100）。讨论按「楼」切页：一页取若干顶层回复连同楼里全部回复，楼不会被劈到两页；页码越界会夹回有效范围，所以发完新回复直接取最后一页也不会落空。
- 编辑器是单窗的：`static/issues/editor.js` 用 Milkdown（ProseMirror + remark）在编辑时显示渲染结果，提交时序列化回 Markdown。`**粗体**`、`## `、`- ` 这类写法一闭合就变成对应格式，` ``` ` 回车开代码块、再一行 ` ``` ` 回车收尾。插入符是自绘的终端方块（原生插入符透明），页面上的单行输入框也由 `static/issues/caret.js` 接管成同样的方块；「退格跳出引用、合并段落」这类结构删除由 ProseMirror 官方的 `baseKeymap` 提供。粘贴进来的纯文本按原样插入，不做 Markdown 解析；图片靠粘贴或拖入上传。依赖打包在 `static/issues/vendor/milkdown.js`，重建方法见同目录 README。
- 图片只接受 PNG、JPEG、GIF、WebP，按文件头判断，单张上限 10 MB。上传时额外要求 `X-Vulkara-Issue: 1`，避免跨站表单直接往接口塞文件。图片一旦写入不可变，可以长期缓存。
- 图片不绑定到具体 issue：同一张图可以同时出现在正文和回复里。

## 管理 API

除健康检查和只读目录外，管理接口都需要：

```
Authorization: Bearer <DISTRIBUTION_ADMIN_TOKEN>
```

也接受 `X-Admin-Token`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/admin/artifacts?kind=plugin\|skill\|app` | 列出所有记录，含已下架 |
| `POST` | `/api/admin/artifacts` | multipart 上传，`kind` 必填 |
| `PATCH` | `/api/admin/artifacts/{id}` | `{"published": false}` 下架/上架 |
| `DELETE` | `/api/admin/artifacts/{id}` | 删除记录和文件 |
| `POST` | `/api/admin/issues/{id}/status` | `{"status":"open"\|"closed"}`，关闭或重开 issue |

上传参数：

- `plugin`：`file`（`.vix`）。`id` 和 `version` 从包内 `METAINF` 读取，表单值被忽略。
- `skill`：`file`（`SKILL.md`）、`id`、`version`，可选 `icon`（`icon.svg`，优先于 frontmatter 里的 `icon`）。
- `app`：`file`、`channel`、可选 `platform`/`version`。同名文件按 channel 覆盖，逐个文件上传。

### 分块上传

一个安装包几百 MB，单条 TCP 连接跑不满带宽。管理页对超过 16MB 的文件改用分块会话：切片、四条连接并发，
断了只补没到的那几片。小文件仍然走一次 multipart。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/admin/uploads` | 建会话：`{"kind","fileName","size","chunkSize",…}`，返回 `{id,chunkSize,chunks,size}` |
| `GET` | `/api/admin/uploads/{id}` | 会话状态与已到达的分片下标，续传前先问它 |
| `PUT` | `/api/admin/uploads/{id}/chunks/{index}` | 请求体是这一片的原始字节，不套 multipart；可乱序、可重发 |
| `POST` | `/api/admin/uploads/{id}/complete` | 全部分片到位后组装、校验、发布；缺片回 409 |
| `DELETE` | `/api/admin/uploads/{id}` | 放弃会话，连同已上传的分片一起删掉 |

- `chunkSize` 取 1MiB–64MiB，`size` 上限 1024MB（和 multipart 一致）；每片长度都核对，最后一片是余数。
- 创建时就校验 kind 专属字段（技能 `id`/`version`、app 的 `channel`/`platform`、`.vix` 后缀），不会等一个 G 落盘才报错。
- 会话是 `files/.tmp/uploads/<id>/` 下的一组 `<index>.part` 加 `session.json`；12 小时没动静会被清理。
- 发布走和 multipart 上传同一条校验路径，`.vix` 仍然要逐项对哈希。

## 上传校验

- `.vix` 是 gzip 压缩的 ustar tar。服务端读取 `METAINF`，再逐项核对其中 `files[].sha256`；任何一项不匹配都拒绝发布。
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
- 服务端不校验 `.vix` 以外的签名；`.vix` 自身的文件哈希是完整性校验，不是发布者身份认证。
