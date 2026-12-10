# Vulkara Store

一个独立的制品分发服务：插件（`.vix`）、技能（`SKILL.md`）和桌面安装包。单体 Spring Boot 应用，管理页面是内嵌的静态资源，不需要额外的前端构建。

这个目录是一个独立的 Maven 项目，和仓库里的 TypeScript 包没有构建关系。

## 构建与运行

```sh
cd server/store
mvn package
java -jar target/vulkara-store-0.1.0.jar
```

开发时可以直接 `mvn spring-boot:run`。管理页面在 `http://localhost:8080/admin/`。

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `STORE_PORT` | `8080` | HTTP 端口 |
| `STORE_DATA_DIR` | `./data` | SQLite 数据库和制品文件的根目录 |
| `STORE_ADMIN_TOKEN` | 未设置时随机生成 | 管理 API 的 Bearer token；随机生成时启动日志会打印一次 |
| `STORE_PUBLIC_URL` | 空 | `catalog` 里下载 URL 的绝对前缀；空值时返回相对路径 |

## 数据布局

```
data/
  store.db                              SQLite，只存索引
  files/
    plugins/<id>/<version>/<id>-<version>.vix
    skills/<id>/<version>/SKILL.md
    skills/<id>/<version>/icon.svg      可选
    apps/<channel>/<file>               安装包、blockmap、latest*.yml
    .tmp/                               上传暂存，和 files 同一个文件系统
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
| `GET` | `/api/v1/health` | 存活检查 |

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

上传参数：

- `plugin`：`file`（`.vix`）。`id` 和 `version` 从包内 `METAINF` 读取，表单值被忽略。
- `skill`：`file`（`SKILL.md`）、`id`、`version`，可选 `icon`（`icon.svg`，优先于 frontmatter 里的 `icon`）。
- `app`：`file`、`channel`、可选 `platform`/`version`。同名文件按 channel 覆盖，逐个文件上传。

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
