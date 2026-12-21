//! 服务器连接、列表解析、健康检查状态机与插件服务器状态机。
//!
//! 对应 Electron 侧：
//! - `packages/app/src/runtime/server/registry.tsx`
//! - `packages/app/src/runtime/server/persistence.ts`
//! - `packages/app/src/runtime/server/health-machine.ts`
//! - `packages/app/src/runtime/server/plugin-machine.ts`
//!
//! 状态机保持纯函数：不读写时钟、不发请求，只返回下一状态与效果列表。
//! 真正的 HTTP 探测由 [`check_server_health`] 驱动。

use std::collections::BTreeMap;
use std::fmt;

use client::{Client, ClientError};
use serde::{Deserialize, Serialize};

use crate::runtime::persistence::{SERVER_KEY, SERVER_KEY_V3};

/// 服务器连接键：HTTP 连接使用规范 URL，sidecar 固定为 `sidecar`，
/// 插件服务器使用 `plugin:id`。
#[derive(
    Clone,
    Debug,
    Default,
    PartialEq,
    Eq,
    PartialOrd,
    Ord,
    Hash,
    Serialize,
    Deserialize,
)]
pub struct ServerKey(String);

impl ServerKey {
    /// 由任意字符串构造连接键。
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    /// 取得键的文本形式。
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// 取出拥有的键字符串。
    pub fn into_string(self) -> String {
        self.0
    }
}

impl fmt::Display for ServerKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl From<&str> for ServerKey {
    fn from(value: &str) -> Self {
        Self::new(value)
    }
}

impl From<String> for ServerKey {
    fn from(value: String) -> Self {
        Self(value)
    }
}

/// HTTP 基础端点：URL 与可选的 Basic 密码。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ServerHttpBase {
    /// 服务根地址，末尾不含 `/`。
    pub url: String,
    /// HTTP Basic 密码；用户名恒为 `opencode`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
}

impl ServerHttpBase {
    /// 构造一个不带密码的端点。
    pub fn new(url: impl Into<String>) -> Self {
        Self {
            url: url.into(),
            password: None,
        }
    }

    /// 构造一个带密码的端点。
    pub fn with_password(
        url: impl Into<String>,
        password: Option<String>,
    ) -> Self {
        Self {
            url: url.into(),
            password,
        }
    }
}

/// 插件贡献的服务器所报告的阶段；`ready` 时携带端点。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum PluginServerStatus {
    /// 尚未运行。
    Stopped,
    /// 正在启动。
    Starting,
    /// 等待用户登录。
    Auth,
    /// 启动失败。
    Failed,
    /// 与本客户端不兼容。
    Incompatible,
    /// 已就绪，可以进行探测与调用。
    Ready {
        /// 该服务器提供的端点。
        http: ServerHttpBase,
    },
}

/// 插件服务器被宿主记录的阶段，不含 `ready`。
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum PluginStage {
    /// 尚未运行。
    Stopped,
    /// 正在启动。
    Starting,
    /// 等待登录。
    Auth,
    /// 启动失败。
    Failed,
    /// 版本不兼容。
    Incompatible,
}

impl PluginServerStatus {
    /// 不是 `ready` 时返回对应的阶段。
    pub fn stage(&self) -> Option<PluginStage> {
        match self {
            Self::Stopped => Some(PluginStage::Stopped),
            Self::Starting => Some(PluginStage::Starting),
            Self::Auth => Some(PluginStage::Auth),
            Self::Failed => Some(PluginStage::Failed),
            Self::Incompatible => Some(PluginStage::Incompatible),
            Self::Ready { .. } => None,
        }
    }
}

/// 应用列表中的一个服务器连接。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum ServerConnection {
    /// 普通 HTTP(S) 服务器。
    Http {
        /// 端点信息。
        http: ServerHttpBase,
        /// 启动参数提供的令牌覆盖了持久化凭据。
        #[serde(
            default,
            rename = "authToken",
            skip_serializing_if = "Option::is_none"
        )]
        auth_token: Option<bool>,
        /// 用户自定义显示名。
        #[serde(
            default,
            rename = "displayName",
            skip_serializing_if = "Option::is_none"
        )]
        display_name: Option<String>,
        /// 列表中的标签。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    /// 桌面端随应用启动的 sidecar。
    Sidecar {
        /// 变体名，内置服务器为 `base`。
        variant: String,
        /// 端点信息。
        http: ServerHttpBase,
        /// 用户自定义显示名。
        #[serde(
            default,
            rename = "displayName",
            skip_serializing_if = "Option::is_none"
        )]
        display_name: Option<String>,
        /// 列表中的标签。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    /// GUI 插件贡献的服务器，例如 SSH 或 WSL。
    Plugin {
        /// 连接键，形如 `plugin:id`。
        key: String,
        /// 所属插件 ID。
        plugin: String,
        /// 插件报告的状态。
        status: PluginServerStatus,
        /// 端点由插件重新解析（例如隧道），连接可能断开再恢复。
        managed: bool,
        /// 用户自定义显示名。
        #[serde(
            default,
            rename = "displayName",
            skip_serializing_if = "Option::is_none"
        )]
        display_name: Option<String>,
        /// 列表中的标签。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
}

impl ServerConnection {
    /// 服务器连接键。
    pub fn key(&self) -> ServerKey {
        match self {
            Self::Http { http, .. } => ServerKey::new(http.url.as_str()),
            Self::Sidecar { .. } => ServerKey::new("sidecar"),
            Self::Plugin { key, .. } => ServerKey::new(key.as_str()),
        }
    }

    /// 可探测或调用的端点；插件服务器尚未就绪时为 `None`。
    pub fn http(&self) -> Option<&ServerHttpBase> {
        match self {
            Self::Http { http, .. } | Self::Sidecar { http, .. } => Some(http),
            Self::Plugin { status, .. } => match status {
                PluginServerStatus::Ready { http } => Some(http),
                _ => None,
            },
        }
    }

    /// 用户自定义显示名。
    pub fn display_name(&self) -> Option<&str> {
        match self {
            Self::Http { display_name, .. }
            | Self::Sidecar { display_name, .. }
            | Self::Plugin { display_name, .. } => display_name.as_deref(),
        }
    }

    /// 转为健康检查输入，对应 TS `healthInput`。
    pub fn health_input(&self) -> ServerHealthInput {
        let key = self.key();
        match self {
            Self::Plugin {
                status, managed, ..
            } => match status {
                PluginServerStatus::Ready { http } => {
                    ServerHealthInput::Endpoint {
                        key,
                        http: http.clone(),
                        managed: *managed,
                    }
                }
                other => match other.stage() {
                    Some(stage) => ServerHealthInput::Staged { key, stage },
                    None => ServerHealthInput::Staged {
                        key,
                        stage: PluginStage::Failed,
                    },
                },
            },
            _ => match self.http() {
                Some(http) => ServerHealthInput::Endpoint {
                    key,
                    http: http.clone(),
                    managed: false,
                },
                None => ServerHealthInput::Staged {
                    key,
                    stage: PluginStage::Failed,
                },
            },
        }
    }
}

/// 规范化用户输入的服务器地址。
///
/// 去掉首尾空白；缺少协议时补 `http://`；末尾的 `/` 全部去掉。
/// 空输入返回 `None`。
pub fn normalize_server_url(input: &str) -> Option<String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return None;
    }
    let with_protocol = if trimmed.starts_with("http://")
        || trimmed.starts_with("https://")
    {
        trimmed.to_owned()
    } else {
        format!("http://{trimmed}")
    };
    Some(with_protocol.trim_end_matches('/').to_owned())
}

/// 从 URL 中取出去掉协议与末尾斜杠的显示地址。
fn display_url_name(url: &str) -> String {
    let without_scheme = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .unwrap_or(url);
    without_scheme.trim_end_matches('/').to_owned()
}

/// 服务器列表中的名称。
pub fn server_name(
    conn: Option<&ServerConnection>,
    ignore_display_name: bool,
) -> String {
    let Some(conn) = conn else {
        return String::new();
    };
    if !ignore_display_name {
        if let Some(name) = conn.display_name() {
            if !name.is_empty() {
                return name.to_owned();
            }
        }
    }
    conn.http()
        .map(|http| display_url_name(&http.url))
        .unwrap_or_default()
}

/// 当前服务器名称的回退信息。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ServerLabelCurrent {
    /// 服务器上次健康检查报告的主机名。
    pub hostname: Option<String>,
    /// 主机名缺失时显示的回退名，例如“本机”。
    pub fallback: String,
}

/// 切换器与标题使用的服务器名称。
///
/// 自定义显示名优先；当前服务器使用主机名或回退名；其余服务器显示地址。
pub fn server_label(
    conn: &ServerConnection,
    current: Option<&ServerLabelCurrent>,
) -> String {
    if let Some(name) = conn.display_name() {
        if !name.is_empty() {
            return name.to_owned();
        }
    }
    if let Some(current) = current {
        return match current.hostname.as_deref() {
            Some(hostname) if !hostname.is_empty() => hostname.to_owned(),
            _ => current.fallback.clone(),
        };
    }
    server_name(Some(conn), false)
}

/// 是否为内置 sidecar 服务器（`sidecar` 的 `base` 变体）。
pub fn builtin(conn: &ServerConnection) -> bool {
    matches!(
        conn,
        ServerConnection::Sidecar { variant, .. } if variant == "base"
    )
}

/// 解析 URL 的协议、主机与端口，用于回环来源比较。
fn parse_url_origin(url: &str) -> Option<(String, String, String)> {
    let (scheme, rest) = url.split_once("://")?;
    if scheme.is_empty() {
        return None;
    }
    let scheme = scheme.to_ascii_lowercase();
    let authority_end = rest
        .find(|ch| matches!(ch, '/' | '?' | '#'))
        .unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    if authority.is_empty() {
        return None;
    }
    // 去掉 userinfo，只保留主机与端口。
    let host_port = authority
        .rsplit_once('@')
        .map(|(_, host)| host)
        .unwrap_or(authority);
    if host_port.is_empty() {
        return None;
    }
    if let Some(stripped) = host_port.strip_prefix('[') {
        let (host, after) = stripped.split_once(']')?;
        let port = after.strip_prefix(':').unwrap_or("");
        if !port.is_empty() && port.parse::<u16>().is_err() {
            return None;
        }
        return Some((
            scheme,
            format!("[{host}]").to_ascii_lowercase(),
            port.to_owned(),
        ));
    }
    let (host, port) = match host_port.rsplit_once(':') {
        Some((host, port)) => (host, port),
        None => (host_port, ""),
    };
    if host.is_empty() {
        return None;
    }
    if !port.is_empty() && port.parse::<u16>().is_err() {
        return None;
    }
    if host.contains(char::is_whitespace) {
        return None;
    }
    Some((scheme, host.to_ascii_lowercase(), port.to_owned()))
}

/// 回环地址的规范来源；非回环或无法解析时返回 `None`。
///
/// 对应 TS `loopbackOrigin`：`localhost`、`127.0.0.1`、`[::1]` 统一成
/// `协议://127.0.0.1:端口`，缺省端口按协议取 80/443。
pub fn loopback_origin(url: &str) -> Option<String> {
    let (scheme, host, port) = parse_url_origin(url)?;
    if !matches!(host.as_str(), "localhost" | "127.0.0.1" | "[::1]") {
        return None;
    }
    let port = if port.is_empty() {
        if scheme == "https" {
            "443".to_owned()
        } else {
            "80".to_owned()
        }
    } else {
        port
    };
    Some(format!("{scheme}://127.0.0.1:{port}"))
}

/// 该服务器是否就是本机侧服务器。
///
/// 内置 sidecar 总是本地；HTTP 连接需与 `own_url` 指向同一回环来源。
/// 其他回环端口可能属于 WSL 服务器、隧道或容器，不算本地。
pub fn local(
    conn: Option<&ServerConnection>,
    own_url: Option<&str>,
) -> bool {
    let Some(conn) = conn else {
        return false;
    };
    if builtin(conn) {
        return true;
    }
    let ServerConnection::Http { http, .. } = conn else {
        return false;
    };
    let Some(own_url) = own_url else {
        return false;
    };
    match (loopback_origin(&http.url), loopback_origin(own_url)) {
        (Some(origin), Some(own)) => origin == own,
        _ => false,
    }
}

/// 合并两个同键 HTTP 连接的字段：`incoming` 的已设置字段覆盖 `existing`。
fn merge_connection(
    existing: &ServerConnection,
    incoming: &ServerConnection,
) -> ServerConnection {
    match (existing, incoming) {
        (
            ServerConnection::Http {
                http: old_http,
                auth_token: old_auth,
                display_name: old_display,
                label: old_label,
            },
            ServerConnection::Http {
                http: new_http,
                auth_token: new_auth,
                display_name: new_display,
                label: new_label,
            },
        ) => ServerConnection::Http {
            http: ServerHttpBase {
                url: new_http.url.clone(),
                password: new_http
                    .password
                    .clone()
                    .or_else(|| old_http.password.clone()),
            },
            auth_token: new_auth.or(*old_auth),
            display_name: new_display
                .clone()
                .or_else(|| old_display.clone()),
            label: new_label.clone().or_else(|| old_label.clone()),
        },
        _ => incoming.clone(),
    }
}

/// 合并启动参数提供的服务器与持久化列表，对应 TS `resolveServerList`。
///
/// 启动参数中的同 URL 服务器覆盖持久化项；未显式给出的密码等字段保留。
pub fn resolve_server_list(
    provided: &[ServerConnection],
    stored: &[ServerConnection],
) -> Vec<ServerConnection> {
    let mut merged: Vec<(ServerKey, ServerConnection)> = Vec::new();
    for conn in provided {
        let key = conn.key();
        if let Some((_, slot)) = merged.iter_mut().find(|(k, _)| *k == key) {
            *slot = conn.clone();
        } else {
            merged.push((key, conn.clone()));
        }
    }
    for conn in stored {
        let key = conn.key();
        if let Some((_, slot)) = merged.iter_mut().find(|(k, _)| *k == key) {
            *slot = merge_connection(slot, conn);
        } else {
            merged.push((key, conn.clone()));
        }
    }
    merged.into_iter().map(|(_, conn)| conn).collect()
}

/// 是否可以移除一个服务器。
///
/// 启动参数提供的服务器不可移除；只有持久化列表中存在该键时才能移除。
pub fn can_remove_server(
    key: &ServerKey,
    provided: &[ServerConnection],
    stored: &[ServerConnection],
) -> bool {
    if provided.iter().any(|conn| conn.key() == *key) {
        return false;
    }
    stored.iter().any(|conn| match conn {
        ServerConnection::Http { http, .. } => http.url == key.as_str(),
        _ => false,
    })
}

/// 首页与切换器可见的服务器，对应 TS `resolveVisibleServers`。
///
/// 全部被隐藏时仍至少显示一个：优先内置服务器，否则第一个。
pub fn resolve_visible_servers(
    servers: &[ServerConnection],
    hidden: &BTreeMap<String, bool>,
) -> Vec<ServerConnection> {
    let visible: Vec<ServerConnection> = servers
        .iter()
        .filter(|conn| {
            !hidden
                .get(conn.key().as_str())
                .copied()
                .unwrap_or(false)
        })
        .cloned()
        .collect();
    if !visible.is_empty() || servers.is_empty() {
        return visible;
    }
    let fallback = servers
        .iter()
        .find(|conn| builtin(conn))
        .unwrap_or(&servers[0]);
    vec![fallback.clone()]
}

/// 旧版构建保留的目录记录，迁移后删除。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredProject {
    /// 工作区目录。
    pub worktree: String,
}

/// 服务器列表持久化状态，对应 TS `ServerState`。
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ServerState {
    /// 持久化的服务器列表。
    pub list: Vec<ServerConnection>,
    /// 每个服务器键是否被隐藏。
    pub hidden: BTreeMap<String, bool>,
    /// 每个作用域最后使用的项目 ID。
    #[serde(rename = "lastProjectID")]
    pub last_project_id: BTreeMap<String, String>,
    /// 每个作用域使用过的项目 ID。
    #[serde(rename = "usedProjectIDs")]
    pub used_project_ids: BTreeMap<String, Vec<String>>,
    /// 每个服务器最后报告的主机名。
    pub hostnames: BTreeMap<String, String>,
    /// 旧版按作用域保存的目录列表，等待迁移消费。
    pub projects: BTreeMap<String, Vec<StoredProject>>,
}

/// 服务器列表的存储与变更入口。
///
/// 存储键为 `server`，迁移来源为 `server.v3`。
pub struct ServerRegistry {
    /// 当前持久化状态。
    pub state: ServerState,
}

impl ServerRegistry {
    /// 存储键，对应 `Persist.global("server")`。
    pub const STORAGE_KEY: &'static str = SERVER_KEY;
    /// 旧版存储键，仅作为迁移来源。
    pub const PREVIOUS_KEY: &'static str = SERVER_KEY_V3;

    /// 创建一个空的服务器注册表。
    pub fn new() -> Self {
        Self {
            state: ServerState::default(),
        }
    }

    /// 由持久化状态恢复。
    pub fn from_state(state: ServerState) -> Self {
        Self { state }
    }

    /// 全部服务器：启动参数与持久化列表合并后的结果。
    pub fn all_servers(
        &self,
        provided: &[ServerConnection],
    ) -> Vec<ServerConnection> {
        resolve_server_list(provided, &self.state.list)
    }

    /// 首页可见的服务器。
    pub fn visible_servers(
        &self,
        provided: &[ServerConnection],
    ) -> Vec<ServerConnection> {
        resolve_visible_servers(
            &self.all_servers(provided),
            &self.state.hidden,
        )
    }

    /// 添加或替换一个 HTTP 服务器，返回规范化后的连接。
    pub fn add_http(
        &mut self,
        mut conn: ServerConnection,
    ) -> Option<ServerConnection> {
        let ServerConnection::Http {
            http,
            auth_token,
            ..
        } = &mut conn
        else {
            return None;
        };
        let url = normalize_server_url(&http.url)?;
        http.url = url.clone();
        *auth_token = None;
        if let Some(index) = self.state.list.iter().position(|item| {
            matches!(
                item,
                ServerConnection::Http { http, .. } if http.url == url
            )
        }) {
            self.state.list[index] = conn.clone();
        } else {
            self.state.list.push(conn.clone());
        }
        Some(conn)
    }

    /// 移除持久化列表中的服务器，并确保不会把所有服务器都隐藏。
    pub fn remove(
        &mut self,
        key: &ServerKey,
        provided: &[ServerConnection],
    ) {
        self.state.list.retain(|item| match item {
            ServerConnection::Http { http, .. } => {
                http.url != key.as_str()
            }
            _ => true,
        });
        self.unhide_shown(provided);
    }

    /// 设置服务器的隐藏标记；首页必须至少显示一个，隐藏唯一可见项无效。
    pub fn set_hidden(
        &mut self,
        key: &ServerKey,
        hidden: bool,
        provided: &[ServerConnection],
    ) {
        if hidden
            && self
                .visible_servers(provided)
                .iter()
                .all(|conn| conn.key() == *key)
        {
            return;
        }
        self.state
            .hidden
            .insert(key.as_str().to_owned(), hidden);
    }

    /// 清除那些即使被标记隐藏也仍会在首页显示的服务器标记。
    pub fn unhide_shown(&mut self, provided: &[ServerConnection]) {
        let shown = self.visible_servers(provided);
        for conn in shown {
            let key = conn.key().into_string();
            if self.state.hidden.get(&key).copied().unwrap_or(false) {
                self.state.hidden.insert(key, false);
            }
        }
    }
}

impl Default for ServerRegistry {
    fn default() -> Self {
        Self::new()
    }
}

/// 一次 `/api/info` 探测的答案。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ServerProbeResult {
    /// 服务器应答；版本与主机名可能缺省。
    Healthy {
        /// 服务器报告的版本。
        version: Option<String>,
        /// 服务器报告的主机名。
        hostname: Option<String>,
    },
    /// 凭据被拒绝（HTTP 401）。
    Unauthorized,
    /// 无法连接或返回其他错误。
    Unreachable,
}

/// 界面看到的服务器健康状态。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ServerHealth {
    /// 健康。
    Healthy {
        /// 服务器报告的版本。
        version: Option<String>,
        /// 服务器报告的主机名。
        hostname: Option<String>,
    },
    /// 未授权。
    Unauthorized,
    /// 不可达。
    Unreachable,
    /// 等待当前端点的第一次应答。
    Checking {
        /// 端点是否由插件托管（会重新解析）。
        managed: bool,
    },
    /// 版本不兼容。
    Incompatible,
    /// 插件服务器正在启动。
    Starting,
    /// 插件服务器等待登录。
    Auth,
    /// 插件服务器已停止。
    Stopped,
}

/// 健康检查状态机的输入：服务器列表快照。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ServerHealthInput {
    /// 尚未就绪的插件服务器。
    Staged {
        /// 连接键。
        key: ServerKey,
        /// 插件阶段。
        stage: PluginStage,
    },
    /// 可探测的端点。
    Endpoint {
        /// 连接键。
        key: ServerKey,
        /// 端点信息。
        http: ServerHttpBase,
        /// 是否由插件托管。
        managed: bool,
    },
}

impl ServerHealthInput {
    /// 输入对应的连接键。
    pub fn key(&self) -> &ServerKey {
        match self {
            Self::Staged { key, .. } | Self::Endpoint { key, .. } => key,
        }
    }
}

/// 健康检查绑定的端点快照。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ServerEndpoint {
    /// 端点信息。
    pub http: ServerHttpBase,
    /// 端点凭据串：`url\npassword`。
    pub auth: String,
    /// 是否由插件托管。
    pub managed: bool,
}

/// 端点的凭据串，对应 TS `endpointCredentials`。
///
/// 密码或 URL 变化都会改变凭据串，从而被识别为另一个探测目标。
pub fn endpoint_credentials(http: &ServerHttpBase) -> String {
    format!(
        "{}\n{}",
        http.url,
        http.password.as_deref().unwrap_or("")
    )
}

/// 单个服务器的健康检查槽位。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ServerHealthSlot {
    /// 插件尚未就绪。
    Staged {
        /// 插件阶段。
        stage: PluginStage,
        /// 当前尝试编号。
        attempt: u32,
    },
    /// 首次探测进行中。
    Checking {
        /// 端点。
        endpoint: ServerEndpoint,
        /// 尝试编号。
        attempt: u32,
    },
    /// 已得到答案，等待下一次轮询。
    Settled {
        /// 端点。
        endpoint: ServerEndpoint,
        /// 最近一次答案。
        result: ServerProbeResult,
        /// 尝试编号。
        attempt: u32,
    },
    /// 后台轮询进行中，保留上次答案用于展示。
    Refreshing {
        /// 端点。
        endpoint: ServerEndpoint,
        /// 上次答案。
        result: ServerProbeResult,
        /// 尝试编号。
        attempt: u32,
    },
}

impl ServerHealthSlot {
    /// 当前尝试编号。
    pub fn attempt(&self) -> u32 {
        match self {
            Self::Staged { attempt, .. }
            | Self::Checking { attempt, .. }
            | Self::Settled { attempt, .. }
            | Self::Refreshing { attempt, .. } => *attempt,
        }
    }

    /// 槽位绑定的端点；尚未就绪时为 `None`。
    pub fn endpoint(&self) -> Option<&ServerEndpoint> {
        match self {
            Self::Staged { .. } => None,
            Self::Checking { endpoint, .. }
            | Self::Settled { endpoint, .. }
            | Self::Refreshing { endpoint, .. } => Some(endpoint),
        }
    }
}

/// 一次 `retry` 调用等待的目标：每个服务器至少等到给定尝试编号。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RetryWaiter {
    /// 调用方分配的标识，用于在效果里对应到外部回调。
    pub id: u64,
    /// 服务器键到目标尝试编号的映射。
    pub targets: BTreeMap<ServerKey, u32>,
}

/// 健康检查状态机的状态。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ServerHealthState {
    /// 每个服务器的槽位。
    pub entries: BTreeMap<ServerKey, ServerHealthSlot>,
    /// 等待探测完成的调用方。
    pub waiters: Vec<RetryWaiter>,
}

/// 一次被接受的探测答案及其凭据。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ServerProbe {
    /// 服务器键。
    pub key: ServerKey,
    /// 探测所用端点凭据串。
    pub auth: String,
    /// 探测结果。
    pub result: ServerProbeResult,
}

/// 健康检查状态机的事件。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ServerHealthEvent {
    /// 服务器列表同步。
    ServersSynced {
        /// 当前列表快照。
        servers: Vec<ServerHealthInput>,
    },
    /// 轮询定时器到期。
    PollDue,
    /// 请求立即重试全部服务器。
    RetryRequested {
        /// 调用方分配的 waiter 标识。
        waiter_id: u64,
    },
    /// 一次探测返回结果。
    ProbeSettled {
        /// 服务器键。
        key: ServerKey,
        /// 发起探测时的尝试编号。
        attempt: u32,
        /// 探测结果。
        result: ServerProbeResult,
    },
    /// 状态机销毁。
    Disposed,
}

/// 健康检查状态机产生的效果。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ServerHealthEffect {
    /// 发起一次探测。
    Probe {
        /// 服务器键。
        key: ServerKey,
        /// 尝试编号。
        attempt: u32,
        /// 探测端点。
        http: ServerHttpBase,
    },
    /// 将探测结果通知监听者。
    NotifyProbe {
        /// 探测结果与凭据。
        probe: ServerProbe,
    },
    /// 启动轮询定时器。
    TimerStart {
        /// 轮询间隔（毫秒）。
        interval_ms: u64,
    },
    /// 停止轮询定时器。
    TimerStop,
    /// 解析对应的 retry 等待者。
    WaitersResolve {
        /// 需要触发的 waiter 标识。
        waiter_ids: Vec<u64>,
    },
}

/// 健康检查状态机的转移结果。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ServerHealthTransition {
    /// 下一状态。
    pub state: ServerHealthState,
    /// 需要执行的效果。
    pub effects: Vec<ServerHealthEffect>,
}

/// 后台健康检查轮询间隔。
pub const SERVER_HEALTH_POLL_MS: u64 = 10_000;

/// 创建一个空的健康检查状态。
pub fn create_server_health_state() -> ServerHealthState {
    ServerHealthState::default()
}

/// 健康检查状态转移，对应 TS `transitionServerHealth`。
pub fn transition_server_health(
    state: ServerHealthState,
    event: ServerHealthEvent,
) -> ServerHealthTransition {
    match event {
        ServerHealthEvent::ServersSynced { servers } => {
            synced_servers(state, &servers)
        }
        ServerHealthEvent::PollDue => polled(state),
        ServerHealthEvent::RetryRequested { waiter_id } => {
            retried(state, waiter_id)
        }
        ServerHealthEvent::ProbeSettled {
            key,
            attempt,
            result,
        } => answered(state, &key, attempt, result),
        ServerHealthEvent::Disposed => disposed(state),
    }
}

fn unchanged(state: ServerHealthState) -> ServerHealthTransition {
    ServerHealthTransition {
        state,
        effects: Vec::new(),
    }
}

fn probe_effect(
    key: &ServerKey,
    endpoint: &ServerEndpoint,
    attempt: u32,
) -> ServerHealthEffect {
    ServerHealthEffect::Probe {
        key: key.clone(),
        attempt,
        http: endpoint.http.clone(),
    }
}

fn synced_servers(
    state: ServerHealthState,
    servers: &[ServerHealthInput],
) -> ServerHealthTransition {
    let mut entries = BTreeMap::new();
    let mut effects = Vec::new();
    let mut changed = false;
    for input in servers {
        let key = input.key().clone();
        let old = state.entries.get(&key);
        let next = listed(old, input);
        if old != Some(&next) {
            changed = true;
        }
        if let ServerHealthSlot::Checking {
            endpoint, attempt, ..
        } = &next
        {
            if old.map(ServerHealthSlot::attempt) != Some(*attempt) {
                effects.push(probe_effect(&key, endpoint, *attempt));
            }
        }
        entries.insert(key, next);
    }
    if entries.len() != state.entries.len() {
        changed = true;
    }
    if !changed {
        return ServerHealthTransition { state, effects };
    }
    settle(state, entries, effects)
}

fn listed(
    slot: Option<&ServerHealthSlot>,
    input: &ServerHealthInput,
) -> ServerHealthSlot {
    match input {
        ServerHealthInput::Staged { stage, .. } => {
            if let Some(ServerHealthSlot::Staged {
                stage: current,
                ..
            }) = slot
            {
                if current == stage {
                    return slot.cloned().expect("matched staged slot");
                }
            }
            ServerHealthSlot::Staged {
                stage: *stage,
                attempt: slot.map(ServerHealthSlot::attempt).unwrap_or(0),
            }
        }
        ServerHealthInput::Endpoint { http, managed, .. } => {
            let auth = endpoint_credentials(http);
            if let Some(existing) = slot.and_then(ServerHealthSlot::endpoint)
            {
                if existing.auth == auth {
                    if existing.managed == *managed {
                        return slot.cloned().expect("matched endpoint slot");
                    }
                    let mut next =
                        slot.cloned().expect("matched endpoint slot");
                    match &mut next {
                        ServerHealthSlot::Checking { endpoint, .. }
                        | ServerHealthSlot::Settled { endpoint, .. }
                        | ServerHealthSlot::Refreshing { endpoint, .. } => {
                            endpoint.managed = *managed;
                            return next;
                        }
                        ServerHealthSlot::Staged { .. } => {}
                    }
                }
            }
            ServerHealthSlot::Checking {
                endpoint: ServerEndpoint {
                    http: http.clone(),
                    auth,
                    managed: *managed,
                },
                attempt: slot.map(ServerHealthSlot::attempt).unwrap_or(0) + 1,
            }
        }
    }
}

fn polled(state: ServerHealthState) -> ServerHealthTransition {
    let mut entries = state.entries.clone();
    let mut effects = Vec::new();
    for (key, slot) in &state.entries {
        if let ServerHealthSlot::Settled {
            endpoint,
            result,
            attempt,
        } = slot
        {
            let next_attempt = attempt + 1;
            effects.push(probe_effect(key, endpoint, next_attempt));
            entries.insert(
                key.clone(),
                ServerHealthSlot::Refreshing {
                    endpoint: endpoint.clone(),
                    result: result.clone(),
                    attempt: next_attempt,
                },
            );
        }
    }
    if effects.is_empty() {
        return unchanged(state);
    }
    ServerHealthTransition {
        state: ServerHealthState {
            entries,
            waiters: state.waiters,
        },
        effects,
    }
}

fn retried(
    state: ServerHealthState,
    waiter_id: u64,
) -> ServerHealthTransition {
    let mut entries = state.entries.clone();
    let mut targets = BTreeMap::new();
    let mut effects = Vec::new();
    for (key, slot) in &state.entries {
        let next = match slot {
            ServerHealthSlot::Staged { .. } => continue,
            ServerHealthSlot::Checking { endpoint, attempt } => {
                ServerHealthSlot::Checking {
                    endpoint: endpoint.clone(),
                    attempt: attempt + 1,
                }
            }
            ServerHealthSlot::Settled {
                endpoint,
                result,
                attempt,
            } => ServerHealthSlot::Refreshing {
                endpoint: endpoint.clone(),
                result: result.clone(),
                attempt: attempt + 1,
            },
            ServerHealthSlot::Refreshing {
                endpoint,
                result,
                attempt,
            } => ServerHealthSlot::Refreshing {
                endpoint: endpoint.clone(),
                result: result.clone(),
                attempt: attempt + 1,
            },
        };
        let attempt = next.attempt();
        if let Some(endpoint) = next.endpoint() {
            effects.push(probe_effect(key, endpoint, attempt));
        }
        entries.insert(key.clone(), next);
        targets.insert(key.clone(), attempt);
    }
    if targets.is_empty() {
        return ServerHealthTransition {
            state,
            effects: vec![ServerHealthEffect::WaitersResolve {
                waiter_ids: vec![waiter_id],
            }],
        };
    }
    let mut waiters = state.waiters;
    waiters.push(RetryWaiter { id: waiter_id, targets });
    effects.push(ServerHealthEffect::TimerStart {
        interval_ms: SERVER_HEALTH_POLL_MS,
    });
    ServerHealthTransition {
        state: ServerHealthState { entries, waiters },
        effects,
    }
}

fn answered(
    state: ServerHealthState,
    key: &ServerKey,
    event_attempt: u32,
    result: ServerProbeResult,
) -> ServerHealthTransition {
    let Some(slot) = state.entries.get(key) else {
        return unchanged(state);
    };
    let endpoint = match slot {
        ServerHealthSlot::Checking { endpoint, attempt }
        | ServerHealthSlot::Refreshing {
            endpoint, attempt, ..
        } if *attempt == event_attempt => endpoint.clone(),
        _ => return unchanged(state),
    };
    let mut entries = state.entries.clone();
    entries.insert(
        key.clone(),
        ServerHealthSlot::Settled {
            endpoint: endpoint.clone(),
            result: result.clone(),
            attempt: event_attempt,
        },
    );
    let effects = vec![ServerHealthEffect::NotifyProbe {
        probe: ServerProbe {
            key: key.clone(),
            auth: endpoint.auth,
            result,
        },
    }];
    settle(state, entries, effects)
}

fn settle(
    state: ServerHealthState,
    entries: BTreeMap<ServerKey, ServerHealthSlot>,
    mut effects: Vec<ServerHealthEffect>,
) -> ServerHealthTransition {
    let mut next_waiters = Vec::new();
    let mut resolved = Vec::new();
    for waiter in &state.waiters {
        let mut targets = BTreeMap::new();
        for (key, attempt) in &waiter.targets {
            if !answered_since(entries.get(key), *attempt) {
                targets.insert(key.clone(), *attempt);
            }
        }
        if targets.is_empty() {
            resolved.push(waiter.id);
        } else if targets.len() == waiter.targets.len() {
            next_waiters.push(waiter.clone());
        } else {
            next_waiters.push(RetryWaiter {
                id: waiter.id,
                targets,
            });
        }
    }
    let next = ServerHealthState {
        entries,
        waiters: next_waiters,
    };
    let was_polling = polling(&state);
    let now_polling = polling(&next);
    if !was_polling && now_polling {
        effects.push(ServerHealthEffect::TimerStart {
            interval_ms: SERVER_HEALTH_POLL_MS,
        });
    }
    if was_polling && !now_polling {
        effects.push(ServerHealthEffect::TimerStop);
    }
    if !resolved.is_empty() {
        effects.push(ServerHealthEffect::WaitersResolve {
            waiter_ids: resolved,
        });
    }
    ServerHealthTransition {
        state: next,
        effects,
    }
}

fn answered_since(slot: Option<&ServerHealthSlot>, attempt: u32) -> bool {
    match slot {
        None | Some(ServerHealthSlot::Staged { .. }) => true,
        Some(ServerHealthSlot::Settled {
            attempt: settled, ..
        }) => *settled >= attempt,
        Some(ServerHealthSlot::Checking { .. })
        | Some(ServerHealthSlot::Refreshing { .. }) => false,
    }
}

fn polling(state: &ServerHealthState) -> bool {
    state
        .entries
        .values()
        .any(|slot| !matches!(slot, ServerHealthSlot::Staged { .. }))
}

fn disposed(state: ServerHealthState) -> ServerHealthTransition {
    if state.entries.is_empty() && state.waiters.is_empty() {
        return unchanged(state);
    }
    let mut effects = Vec::new();
    if polling(&state) {
        effects.push(ServerHealthEffect::TimerStop);
    }
    let ids: Vec<u64> = state.waiters.iter().map(|slot| slot.id).collect();
    if !ids.is_empty() {
        effects.push(ServerHealthEffect::WaitersResolve { waiter_ids: ids });
    }
    ServerHealthTransition {
        state: create_server_health_state(),
        effects,
    }
}

/// 每个服务器当前的健康状态，对应 TS `selectServerHealthRecord`。
pub fn select_server_health_record(
    state: &ServerHealthState,
) -> BTreeMap<ServerKey, ServerHealth> {
    state
        .entries
        .iter()
        .map(|(key, slot)| (key.clone(), select_server_health(slot)))
        .collect()
}

/// 把槽位折叠成界面可见的健康状态。
pub fn select_server_health(slot: &ServerHealthSlot) -> ServerHealth {
    match slot {
        ServerHealthSlot::Staged { stage, .. } => match stage {
            PluginStage::Stopped => ServerHealth::Stopped,
            PluginStage::Starting => ServerHealth::Starting,
            PluginStage::Auth => ServerHealth::Auth,
            PluginStage::Failed => ServerHealth::Unreachable,
            PluginStage::Incompatible => ServerHealth::Incompatible,
        },
        ServerHealthSlot::Checking { endpoint, .. } => ServerHealth::Checking {
            managed: endpoint.managed,
        },
        ServerHealthSlot::Settled { result, .. }
        | ServerHealthSlot::Refreshing { result, .. } => match result {
            ServerProbeResult::Healthy { version, hostname } => {
                ServerHealth::Healthy {
                    version: version.clone(),
                    hostname: hostname.clone(),
                }
            }
            ServerProbeResult::Unauthorized => ServerHealth::Unauthorized,
            ServerProbeResult::Unreachable => ServerHealth::Unreachable,
        },
    }
}

/// 服务器是否健康。
pub fn is_server_healthy(health: Option<&ServerHealth>) -> bool {
    matches!(health, Some(ServerHealth::Healthy { .. }))
}

/// 服务器是否可以使用：健康、检查中或尚未检查。
pub fn can_use_server(health: Option<&ServerHealth>) -> bool {
    match health {
        None => true,
        Some(ServerHealth::Healthy { .. })
        | Some(ServerHealth::Checking { .. }) => true,
        Some(_) => false,
    }
}

/// 最近一次答案或插件阶段是否表明服务器不可用。
pub fn is_server_failed(health: Option<&ServerHealth>) -> bool {
    matches!(
        health,
        Some(ServerHealth::Unreachable)
            | Some(ServerHealth::Unauthorized)
            | Some(ServerHealth::Incompatible)
    )
}

/// 服务器是否未授权。
pub fn is_server_unauthorized(health: Option<&ServerHealth>) -> bool {
    matches!(health, Some(ServerHealth::Unauthorized))
}

/// 服务器是否版本不兼容。
pub fn is_server_incompatible(health: Option<&ServerHealth>) -> bool {
    matches!(health, Some(ServerHealth::Incompatible))
}

/// 服务器报告的版本。
pub fn select_server_version(
    health: Option<&ServerHealth>,
) -> Option<&str> {
    match health {
        Some(ServerHealth::Healthy { version, .. }) => version.as_deref(),
        _ => None,
    }
}

/// 服务器报告的主机名。
pub fn select_server_hostname(
    health: Option<&ServerHealth>,
) -> Option<&str> {
    match health {
        Some(ServerHealth::Healthy { hostname, .. }) => {
            hostname.as_deref()
        }
        _ => None,
    }
}

/// 排序权重：健康在前，等待中其次，失败在后。
pub fn select_server_health_rank(health: Option<&ServerHealth>) -> u8 {
    if is_server_healthy(health) {
        return 0;
    }
    if is_server_failed(health) {
        return 2;
    }
    1
}

/// 服务器行显示的状态标记。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServerIndicator {
    /// 未知或尚未检查。
    Unknown,
    /// 需要登录。
    Auth,
    /// 正在连接。
    Connecting,
    /// 健康。
    Healthy,
    /// 不可达。
    Unreachable,
    /// 不兼容。
    Incompatible,
}

impl ServerIndicator {
    /// 与 TS 返回值一致的标识文本。
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Unknown => "unknown",
            Self::Auth => "auth",
            Self::Connecting => "connecting",
            Self::Healthy => "healthy",
            Self::Unreachable => "unreachable",
            Self::Incompatible => "incompatible",
        }
    }
}

/// 选择服务器行的状态标记，对应 TS `selectServerIndicator`。
pub fn select_server_indicator(
    health: Option<&ServerHealth>,
) -> ServerIndicator {
    match health {
        None | Some(ServerHealth::Stopped) => ServerIndicator::Unknown,
        Some(ServerHealth::Auth) | Some(ServerHealth::Unauthorized) => {
            ServerIndicator::Auth
        }
        Some(ServerHealth::Starting) => ServerIndicator::Connecting,
        Some(ServerHealth::Checking { managed }) => {
            if *managed {
                ServerIndicator::Connecting
            } else {
                ServerIndicator::Unknown
            }
        }
        Some(ServerHealth::Healthy { .. }) => ServerIndicator::Healthy,
        Some(ServerHealth::Unreachable) => ServerIndicator::Unreachable,
        Some(ServerHealth::Incompatible) => ServerIndicator::Incompatible,
    }
}

/// 探测一个 HTTP 服务器：`/api/info` 应答即健康，401 为未授权。
///
/// 目前 `Client` 不接受 Basic 密码，调用方需在接线前补齐。
pub async fn check_server_health(client: &Client) -> ServerProbeResult {
    match client.info().await {
        Ok(info) => ServerProbeResult::Healthy {
            version: Some(info.version),
            hostname: None,
        },
        Err(ClientError::Status { status: 401, .. }) => {
            ServerProbeResult::Unauthorized
        }
        Err(_) => ServerProbeResult::Unreachable,
    }
}

/// 插件服务器 `ServerEntry.state` 的对应物（含 `ready`）。
///
/// 在 `plugin` 模块中以 `ServerState` 的名字重导出。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PluginEntryState {
    /// 未运行。
    Stopped,
    /// 正在启动。
    Starting,
    /// 等待登录。
    Auth,
    /// 已就绪。
    Ready,
    /// 启动失败。
    Failed,
    /// 不兼容。
    Incompatible,
}

/// 插件连接等待登录的超时时间（毫秒）。
pub const PLUGIN_CONNECT_TIMEOUT_MS: u64 = 120_000;

/// 从插件 `ServerEntry` 读取的纯值快照。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PluginEntrySnapshot {
    /// 插件报告的阶段。
    pub state: PluginEntryState,
    /// 就绪时的端点。
    pub http: Option<ServerHttpBase>,
}

/// 登录进行中时插件报告的阶段。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReportedStage {
    /// 需要登录。
    Auth,
    /// 正在启动。
    Starting,
}

impl ReportedStage {
    /// 转换回阶段枚举。
    pub fn stage(self) -> PluginStage {
        match self {
            Self::Auth => PluginStage::Auth,
            Self::Starting => PluginStage::Starting,
        }
    }
}

/// 一个插件贡献服务器的状态机状态。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PluginServerState {
    /// 普通阶段。
    Stage {
        /// 插件阶段。
        status: PluginStage,
        /// 尝试/世代编号。
        attempt: u32,
    },
    /// 就绪，携带端点。
    Ready {
        /// 尝试/世代编号。
        attempt: u32,
        /// 端点。
        http: ServerHttpBase,
    },
    /// 用户已发起登录，等待插件报告就绪或超时。
    Authenticating {
        /// 尝试/世代编号。
        attempt: u32,
        /// 登录结束但未就绪时回退到的阶段。
        reported: ReportedStage,
        /// 就绪后要触发的回调标识。
        callbacks: Vec<u64>,
    },
}

impl PluginServerState {
    /// 当前尝试/世代编号。
    pub fn attempt(&self) -> u32 {
        match self {
            Self::Stage { attempt, .. }
            | Self::Ready { attempt, .. }
            | Self::Authenticating { attempt, .. } => *attempt,
        }
    }
}

/// 插件服务器状态机的事件。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PluginServerEvent {
    /// 插件报告了新快照。
    EntryUpdated {
        /// 新快照。
        entry: PluginEntrySnapshot,
    },
    /// 用户请求登录。
    Authenticate {
        /// 就绪后触发的回调标识。
        on_connected: Option<u64>,
    },
    /// 插件报告的连接尝试结束。
    ConnectSettled {
        /// 尝试编号。
        attempt: u32,
        /// 连接是否成功。
        ready: bool,
    },
    /// 登录等待超时。
    ConnectTimedOut {
        /// 尝试编号。
        attempt: u32,
    },
    /// 服务器从列表移除。
    Disposed,
}

/// 插件服务器状态机产生的效果。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PluginServerEffect {
    /// 请插件连接，并启动超时计时器。
    Connect {
        /// 尝试编号。
        attempt: u32,
        /// 超时毫秒数。
        timeout_ms: u64,
    },
    /// 取消超时计时器。
    TimeoutCancel,
    /// 通知登录已完成，触发回调。
    NotifyConnected {
        /// 需要触发的回调标识。
        callbacks: Vec<u64>,
    },
}

/// 插件服务器状态机的转移结果。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PluginServerTransition {
    /// 下一状态。
    pub state: PluginServerState,
    /// 需要执行的效果。
    pub effects: Vec<PluginServerEffect>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum PluginTarget {
    Stage(PluginStage),
    Ready(ServerHttpBase),
}

fn plugin_target(entry: &PluginEntrySnapshot) -> PluginTarget {
    match entry.state {
        PluginEntryState::Ready => match &entry.http {
            Some(http) => PluginTarget::Ready(ServerHttpBase {
                url: http.url.clone(),
                password: http.password.clone(),
            }),
            // 报告 ready 却没有端点无法访问，永远不显示为就绪。
            None => PluginTarget::Stage(PluginStage::Failed),
        },
        PluginEntryState::Stopped => {
            PluginTarget::Stage(PluginStage::Stopped)
        }
        PluginEntryState::Starting => {
            PluginTarget::Stage(PluginStage::Starting)
        }
        PluginEntryState::Auth => PluginTarget::Stage(PluginStage::Auth),
        PluginEntryState::Failed => PluginTarget::Stage(PluginStage::Failed),
        PluginEntryState::Incompatible => {
            PluginTarget::Stage(PluginStage::Incompatible)
        }
    }
}

fn plugin_state_from_target(
    target: PluginTarget,
    attempt: u32,
) -> PluginServerState {
    match target {
        PluginTarget::Stage(status) => {
            PluginServerState::Stage { status, attempt }
        }
        PluginTarget::Ready(http) => {
            PluginServerState::Ready { attempt, http }
        }
    }
}

fn plugin_target_matches(
    state: &PluginServerState,
    target: &PluginTarget,
) -> bool {
    match (state, target) {
        (
            PluginServerState::Stage { status, .. },
            PluginTarget::Stage(next),
        ) => status == next,
        (PluginServerState::Ready { http, .. }, PluginTarget::Ready(next)) => {
            http == next
        }
        _ => false,
    }
}

fn plugin_unchanged(
    state: PluginServerState,
) -> PluginServerTransition {
    PluginServerTransition {
        state,
        effects: Vec::new(),
    }
}

/// 由插件条目快照创建初始状态，对应 TS `createPluginServerState`。
pub fn create_plugin_server_state(
    entry: PluginEntrySnapshot,
) -> PluginServerState {
    let target = plugin_target(&entry);
    plugin_state_from_target(target, 0)
}

/// 插件服务器状态转移，对应 TS `transitionPluginServer`。
pub fn transition_plugin_server(
    state: PluginServerState,
    event: PluginServerEvent,
) -> PluginServerTransition {
    match event {
        PluginServerEvent::EntryUpdated { entry } => {
            plugin_updated(state, &entry)
        }
        PluginServerEvent::Authenticate { on_connected } => {
            plugin_authenticate(state, on_connected)
        }
        PluginServerEvent::Disposed => plugin_disposed(state),
        PluginServerEvent::ConnectTimedOut { attempt } => {
            plugin_connect_finished(state, attempt, false, true)
        }
        PluginServerEvent::ConnectSettled { attempt, ready } => {
            plugin_connect_finished(state, attempt, ready, false)
        }
    }
}

fn plugin_updated(
    state: PluginServerState,
    entry: &PluginEntrySnapshot,
) -> PluginServerTransition {
    let target = plugin_target(entry);
    match state {
        PluginServerState::Authenticating {
            attempt,
            reported,
            callbacks,
        } => match target {
            PluginTarget::Ready(http) => {
                let mut effects = vec![PluginServerEffect::TimeoutCancel];
                if !callbacks.is_empty() {
                    effects.push(PluginServerEffect::NotifyConnected {
                        callbacks,
                    });
                }
                PluginServerTransition {
                    state: PluginServerState::Ready { attempt, http },
                    effects,
                }
            }
            PluginTarget::Stage(
                stage @ (PluginStage::Auth | PluginStage::Starting),
            ) => {
                let next_reported = if stage == PluginStage::Auth {
                    ReportedStage::Auth
                } else {
                    ReportedStage::Starting
                };
                if next_reported == reported {
                    PluginServerTransition {
                        state: PluginServerState::Authenticating {
                            attempt,
                            reported,
                            callbacks,
                        },
                        effects: Vec::new(),
                    }
                } else {
                    PluginServerTransition {
                        state: PluginServerState::Authenticating {
                            attempt,
                            reported: next_reported,
                            callbacks,
                        },
                        effects: Vec::new(),
                    }
                }
            }
            PluginTarget::Stage(stage) => PluginServerTransition {
                state: PluginServerState::Stage {
                    status: stage,
                    attempt,
                },
                effects: vec![PluginServerEffect::TimeoutCancel],
            },
        },
        other => {
            if plugin_target_matches(&other, &target) {
                return plugin_unchanged(other);
            }
            let attempt = other.attempt();
            PluginServerTransition {
                state: plugin_state_from_target(target, attempt),
                effects: Vec::new(),
            }
        }
    }
}

fn plugin_authenticate(
    state: PluginServerState,
    on_connected: Option<u64>,
) -> PluginServerTransition {
    match state {
        PluginServerState::Stage {
            status: PluginStage::Auth,
            attempt,
        } => {
            let attempt = attempt + 1;
            let callbacks = on_connected.into_iter().collect();
            PluginServerTransition {
                state: PluginServerState::Authenticating {
                    attempt,
                    reported: ReportedStage::Auth,
                    callbacks,
                },
                effects: vec![PluginServerEffect::Connect {
                    attempt,
                    timeout_ms: PLUGIN_CONNECT_TIMEOUT_MS,
                }],
            }
        }
        PluginServerState::Authenticating {
            attempt,
            reported,
            mut callbacks,
        } => {
            if let Some(callback) = on_connected {
                callbacks.push(callback);
                return PluginServerTransition {
                    state: PluginServerState::Authenticating {
                        attempt,
                        reported,
                        callbacks,
                    },
                    effects: Vec::new(),
                };
            }
            PluginServerTransition {
                state: PluginServerState::Authenticating {
                    attempt,
                    reported,
                    callbacks,
                },
                effects: Vec::new(),
            }
        }
        other => plugin_unchanged(other),
    }
}

fn plugin_disposed(state: PluginServerState) -> PluginServerTransition {
    if matches!(
        &state,
        PluginServerState::Stage {
            status: PluginStage::Stopped,
            ..
        }
    ) {
        return plugin_unchanged(state);
    }
    let attempt = state.attempt();
    let cancelling = matches!(
        &state,
        PluginServerState::Authenticating { .. }
    );
    PluginServerTransition {
        state: PluginServerState::Stage {
            status: PluginStage::Stopped,
            attempt,
        },
        effects: if cancelling {
            vec![PluginServerEffect::TimeoutCancel]
        } else {
            Vec::new()
        },
    }
}

fn plugin_connect_finished(
    state: PluginServerState,
    event_attempt: u32,
    ready: bool,
    timed_out: bool,
) -> PluginServerTransition {
    let (current, reported) = match &state {
        PluginServerState::Authenticating {
            attempt, reported, ..
        } => (*attempt, *reported),
        _ => return plugin_unchanged(state),
    };
    if event_attempt != current {
        return plugin_unchanged(state);
    }
    if timed_out {
        return PluginServerTransition {
            state: PluginServerState::Stage {
                status: reported.stage(),
                attempt: current,
            },
            effects: Vec::new(),
        };
    }
    if ready {
        return plugin_unchanged(state);
    }
    PluginServerTransition {
        state: PluginServerState::Stage {
            status: reported.stage(),
            attempt: current,
        },
        effects: vec![PluginServerEffect::TimeoutCancel],
    }
}

/// 应用看到并连接的插件服务器状态；登录进行中显示为 Starting。
pub fn select_plugin_status(
    state: &PluginServerState,
) -> PluginServerStatus {
    match state {
        PluginServerState::Ready { http, .. } => {
            PluginServerStatus::Ready { http: http.clone() }
        }
        PluginServerState::Authenticating { .. } => {
            PluginServerStatus::Starting
        }
        PluginServerState::Stage { status, .. } => match status {
            PluginStage::Stopped => PluginServerStatus::Stopped,
            PluginStage::Starting => PluginServerStatus::Starting,
            PluginStage::Auth => PluginServerStatus::Auth,
            PluginStage::Failed => PluginServerStatus::Failed,
            PluginStage::Incompatible => {
                PluginServerStatus::Incompatible
            }
        },
    }
}

/// 服务器是否等待登录，或登录进行中可加入。
pub fn can_authenticate_plugin_server(
    state: &PluginServerState,
) -> bool {
    matches!(
        state,
        PluginServerState::Stage {
            status: PluginStage::Auth,
            ..
        } | PluginServerState::Authenticating { .. }
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(name: &str) -> ServerKey {
        ServerKey::new(format!("http://{name}"))
    }

    fn endpoint_input(
        name: &str,
        password: Option<&str>,
        managed: bool,
    ) -> ServerHealthInput {
        ServerHealthInput::Endpoint {
            key: key(name),
            http: ServerHttpBase::with_password(
                format!("http://{name}"),
                password.map(str::to_owned),
            ),
            managed,
        }
    }

    fn staged_input(
        name: &str,
        stage: PluginStage,
    ) -> ServerHealthInput {
        ServerHealthInput::Staged {
            key: key(name),
            stage,
        }
    }

    fn synced_inputs(
        inputs: Vec<ServerHealthInput>,
    ) -> ServerHealthEvent {
        ServerHealthEvent::ServersSynced { servers: inputs }
    }

    fn probes(effects: &[ServerHealthEffect]) -> Vec<String> {
        effects
            .iter()
            .filter_map(|effect| match effect {
                ServerHealthEffect::Probe { key, attempt, .. } => {
                    Some(format!("{key} #{attempt}"))
                }
                _ => None,
            })
            .collect()
    }

    fn health_of<'a>(
        record: &'a BTreeMap<ServerKey, ServerHealth>,
        name: &str,
    ) -> &'a ServerHealth {
        record.get(&key(name)).expect("server health")
    }

    fn http_conn(url: &str, password: Option<&str>) -> ServerConnection {
        ServerConnection::Http {
            http: ServerHttpBase::with_password(
                url,
                password.map(str::to_owned),
            ),
            auth_token: None,
            display_name: None,
            label: None,
        }
    }

    fn sidecar_conn() -> ServerConnection {
        ServerConnection::Sidecar {
            variant: "base".to_owned(),
            http: ServerHttpBase::new("http://127.0.0.1:4096"),
            display_name: None,
            label: None,
        }
    }

    #[test]
    fn normalize_url_trims_and_adds_protocol() {
        assert_eq!(normalize_server_url("  "), None);
        assert_eq!(
            normalize_server_url(" localhost:4096/ "),
            Some("http://localhost:4096".to_owned())
        );
        assert_eq!(
            normalize_server_url("https://example.test///"),
            Some("https://example.test".to_owned())
        );
    }

    #[test]
    fn loopback_origin_matches_local_servers() {
        let own = "http://127.0.0.1:28894";
        let http_local = http_conn("http://localhost:28894", None);
        assert!(local(Some(&http_local), Some(own)));
        let ipv6 = http_conn("http://[::1]:28894", None);
        assert!(local(Some(&ipv6), Some(own)));
        let other_port = http_conn("http://localhost:4096", None);
        assert!(!local(Some(&other_port), Some(own)));
        assert!(!local(Some(&other_port), None));
        let remote = http_conn("https://server.example.test", None);
        assert!(!local(Some(&remote), Some(own)));
        let sidecar = sidecar_conn();
        assert!(local(Some(&sidecar), None));
        assert_eq!(
            loopback_origin("https://localhost"),
            Some("https://127.0.0.1:443".to_owned())
        );
        assert_eq!(loopback_origin("not a url"), None);
    }

    #[test]
    fn labels_prefer_display_name_then_hostname_or_address() {
        let sidecar = sidecar_conn();
        let remote = http_conn("https://apollo.example.test:4096/", None);
        let current = ServerLabelCurrent {
            hostname: Some("hailmary".to_owned()),
            fallback: "本机".to_owned(),
        };
        assert_eq!(server_label(&sidecar, Some(&current)), "hailmary");
        let fallback = ServerLabelCurrent {
            hostname: None,
            fallback: "本机".to_owned(),
        };
        assert_eq!(server_label(&sidecar, Some(&fallback)), "本机");
        assert_eq!(
            server_label(&remote, None),
            "apollo.example.test:4096"
        );
    }

    #[test]
    fn server_list_merging_preserves_password_and_overrides_with_props() {
        let url = "https://server.example.test";
        let stored = vec![http_conn(url, None)];
        let props = vec![ServerConnection::Http {
            http: ServerHttpBase::with_password(
                url,
                Some("secret".to_owned()),
            ),
            auth_token: Some(true),
            display_name: None,
            label: None,
        }];
        let merged = resolve_server_list(&props, &stored);
        assert_eq!(merged.len(), 1);
        match &merged[0] {
            ServerConnection::Http {
                http, auth_token, ..
            } => {
                assert_eq!(http.password.as_deref(), Some("secret"));
                assert_eq!(*auth_token, Some(true));
            }
            _ => panic!("expected http server"),
        }
        assert_eq!(merged[0].key().as_str(), url);

        let stored_pw = vec![http_conn(url, Some("saved"))];
        let bare = vec![http_conn(url, None)];
        let kept = resolve_server_list(&bare, &stored_pw);
        assert_eq!(
            kept[0].http().and_then(|http| http.password.as_deref()),
            Some("saved")
        );
    }

    #[test]
    fn removed_and_hidden_servers_keep_one_visible() {
        let sidecar = sidecar_conn();
        let remote = http_conn("https://apollo.example.test", None);
        let other = http_conn("https://zeus.example.test", None);
        let mut hidden = BTreeMap::new();
        hidden.insert(remote.key().into_string(), true);
        hidden.insert(other.key().into_string(), true);

        let servers = vec![remote.clone(), other.clone()];
        let visible = resolve_visible_servers(&servers, &hidden);
        assert_eq!(visible, vec![remote.clone()]);

        let with_sidecar = vec![other.clone(), sidecar.clone()];
        let mut hidden_all = BTreeMap::new();
        hidden_all.insert(other.key().into_string(), true);
        hidden_all.insert(sidecar.key().into_string(), true);
        let visible =
            resolve_visible_servers(&with_sidecar, &hidden_all);
        assert_eq!(visible, vec![sidecar.clone()]);

        let stored = vec![remote.clone(), other.clone()];
        let provided = vec![remote.clone()];
        assert!(!can_remove_server(
            &remote.key(),
            &provided,
            &stored
        ));
        assert!(can_remove_server(&other.key(), &provided, &stored));
        assert!(provided.iter().all(|conn| {
            can_remove_server(&conn.key(), &provided, &stored) == false
        }));
    }

    #[test]
    fn registry_adds_normalized_url_and_removes_server() {
        let mut registry =
            ServerRegistry::from_state(ServerState::default());
        let added = registry
            .add_http(http_conn(" localhost:4096/ ", None))
            .expect("added server");
        assert_eq!(
            added.http().map(|http| http.url.as_str()),
            Some("http://localhost:4096")
        );
        assert_eq!(registry.state.list.len(), 1);
        let key = ServerKey::new("http://localhost:4096");
        registry.remove(&key, &[]);
        assert!(registry.state.list.is_empty());
    }

    #[test]
    fn sidecar_key_is_stable_and_sole_server_cannot_hide() {
        let sidecar = sidecar_conn();
        assert_eq!(sidecar.key().as_str(), "sidecar");
        let mut registry = ServerRegistry::default();
        let key = sidecar.key();
        registry.set_hidden(&key, true, &[sidecar.clone()]);
        assert!(!registry
            .state
            .hidden
            .get("sidecar")
            .copied()
            .unwrap_or(false));
        let remote = http_conn("https://apollo.example.test", None);
        let servers = vec![sidecar.clone(), remote.clone()];
        registry.set_hidden(&sidecar.key(), true, &servers);
        assert_eq!(registry.visible_servers(&servers), vec![remote.clone()]);
        registry.set_hidden(&remote.key(), true, &servers);
        assert_eq!(registry.visible_servers(&servers), vec![sidecar]);
    }

    #[test]
    fn slow_server_answer_never_reverts_a_newer_one() {
        let transition = transition_server_health(
            create_server_health_state(),
            synced_inputs(vec![
                endpoint_input("fast", None, false),
                endpoint_input("slow", None, false),
            ]),
        );
        assert_eq!(
            probes(&transition.effects),
            vec!["http://fast #1", "http://slow #1"]
        );
        let answered = transition_server_health(
            transition.state,
            ServerHealthEvent::ProbeSettled {
                key: key("fast"),
                attempt: 1,
                result: ServerProbeResult::Unreachable,
            },
        );
        let polled = transition_server_health(
            answered.state,
            ServerHealthEvent::PollDue,
        );
        assert_eq!(probes(&polled.effects), vec!["http://fast #2"]);
        let fast = transition_server_health(
            polled.state.clone(),
            ServerHealthEvent::ProbeSettled {
                key: key("fast"),
                attempt: 2,
                result: ServerProbeResult::Healthy {
                    version: None,
                    hostname: None,
                },
            },
        );
        let end = transition_server_health(
            fast.state,
            ServerHealthEvent::ProbeSettled {
                key: key("slow"),
                attempt: 1,
                result: ServerProbeResult::Unreachable,
            },
        );
        let record = select_server_health_record(&end.state);
        assert_eq!(
            health_of(&record, "fast"),
            &ServerHealth::Healthy {
                version: None,
                hostname: None,
            }
        );
        assert_eq!(
            health_of(&record, "slow"),
            &ServerHealth::Unreachable
        );
    }

    #[test]
    fn stale_attempt_never_reaches_listeners() {
        let start = transition_server_health(
            create_server_health_state(),
            synced_inputs(vec![endpoint_input(
                "s",
                Some("pw1"),
                false,
            )]),
        );
        let retried = transition_server_health(
            start.state,
            ServerHealthEvent::RetryRequested { waiter_id: 1 },
        );
        assert_eq!(probes(&retried.effects), vec!["http://s #2"]);
        let current = transition_server_health(
            retried.state,
            ServerHealthEvent::ProbeSettled {
                key: key("s"),
                attempt: 2,
                result: ServerProbeResult::Healthy {
                    version: None,
                    hostname: None,
                },
            },
        );
        assert_eq!(
            current.effects,
            vec![
                ServerHealthEffect::NotifyProbe {
                    probe: ServerProbe {
                        key: key("s"),
                        auth: "http://s\npw1".to_owned(),
                        result: ServerProbeResult::Healthy {
                            version: None,
                            hostname: None,
                        },
                    },
                },
                ServerHealthEffect::WaitersResolve { waiter_ids: vec![1] },
            ]
        );
        let late = transition_server_health(
            current.state.clone(),
            ServerHealthEvent::ProbeSettled {
                key: key("s"),
                attempt: 1,
                result: ServerProbeResult::Unauthorized,
            },
        );
        assert_eq!(late, unchanged(current.state));
    }

    #[test]
    fn staged_servers_map_stage_to_health_and_skip_probing() {
        let stages = [
            (PluginStage::Stopped, ServerHealth::Stopped),
            (PluginStage::Starting, ServerHealth::Starting),
            (PluginStage::Auth, ServerHealth::Auth),
            (PluginStage::Failed, ServerHealth::Unreachable),
            (PluginStage::Incompatible, ServerHealth::Incompatible),
        ];
        for (stage, expected) in stages {
            let transition = transition_server_health(
                create_server_health_state(),
                synced_inputs(vec![staged_input("ssh", stage)]),
            );
            assert!(probes(&transition.effects).is_empty());
            let record = select_server_health_record(&transition.state);
            assert_eq!(health_of(&record, "ssh"), &expected);
            assert!(!can_use_server(Some(&expected)));
        }
    }

    #[test]
    fn poll_runs_only_while_a_server_has_an_endpoint() {
        let listed = transition_server_health(
            create_server_health_state(),
            synced_inputs(vec![staged_input("ssh", PluginStage::Auth)]),
        );
        assert!(listed.effects.is_empty());
        let ready = transition_server_health(
            listed.state,
            synced_inputs(vec![endpoint_input("ssh", None, false)]),
        );
        assert!(ready.effects.contains(&ServerHealthEffect::TimerStart {
            interval_ms: SERVER_HEALTH_POLL_MS,
        }));
        let stopped = transition_server_health(
            ready.state,
            synced_inputs(Vec::new()),
        );
        assert_eq!(stopped.effects, vec![ServerHealthEffect::TimerStop]);
    }

    #[test]
    fn retry_resolves_after_every_target_answers_or_leaves() {
        let start = transition_server_health(
            create_server_health_state(),
            synced_inputs(vec![
                endpoint_input("a", None, false),
                endpoint_input("b", None, false),
                staged_input("ssh", PluginStage::Auth),
            ]),
        );
        let retried = transition_server_health(
            start.state,
            ServerHealthEvent::RetryRequested { waiter_id: 7 },
        );
        assert_eq!(
            probes(&retried.effects),
            vec!["http://a #2", "http://b #2"]
        );
        let stale = transition_server_health(
            retried.state.clone(),
            ServerHealthEvent::ProbeSettled {
                key: key("b"),
                attempt: 1,
                result: ServerProbeResult::Healthy {
                    version: None,
                    hostname: None,
                },
            },
        );
        assert_eq!(stale.state, retried.state);
        let partial = transition_server_health(
            retried.state,
            ServerHealthEvent::ProbeSettled {
                key: key("a"),
                attempt: 2,
                result: ServerProbeResult::Healthy {
                    version: None,
                    hostname: None,
                },
            },
        );
        assert!(!partial.effects.iter().any(|effect| matches!(
            effect,
            ServerHealthEffect::WaitersResolve { .. }
        )));
        let done = transition_server_health(
            partial.state,
            ServerHealthEvent::ProbeSettled {
                key: key("b"),
                attempt: 2,
                result: ServerProbeResult::Healthy {
                    version: None,
                    hostname: None,
                },
            },
        );
        assert!(done.effects.contains(
            &ServerHealthEffect::WaitersResolve { waiter_ids: vec![7] }
        ));
        assert!(done.state.waiters.is_empty());
    }

    #[test]
    fn retry_without_probeable_server_resolves_at_once() {
        let start = transition_server_health(
            create_server_health_state(),
            synced_inputs(vec![staged_input("ssh", PluginStage::Auth)]),
        );
        let retried = transition_server_health(
            start.state,
            ServerHealthEvent::RetryRequested { waiter_id: 3 },
        );
        assert_eq!(
            retried.effects,
            vec![ServerHealthEffect::WaitersResolve { waiter_ids: vec![3] }]
        );
    }

    #[test]
    fn dispose_stops_poll_and_releases_waiters() {
        let start = transition_server_health(
            create_server_health_state(),
            synced_inputs(vec![endpoint_input("a", None, false)]),
        );
        let retried = transition_server_health(
            start.state,
            ServerHealthEvent::RetryRequested { waiter_id: 9 },
        );
        let disposed = transition_server_health(
            retried.state,
            ServerHealthEvent::Disposed,
        );
        assert_eq!(
            disposed.effects,
            vec![
                ServerHealthEffect::TimerStop,
                ServerHealthEffect::WaitersResolve { waiter_ids: vec![9] },
            ]
        );
        assert_eq!(disposed.state, create_server_health_state());
    }

    #[test]
    fn health_selectors_classify_states() {
        let checking = ServerHealth::Checking { managed: true };
        assert!(can_use_server(Some(&checking)));
        assert!(!is_server_failed(Some(&checking)));
        assert_eq!(
            select_server_indicator(Some(&checking)),
            ServerIndicator::Connecting
        );
        assert_eq!(
            select_server_indicator(Some(&ServerHealth::Checking {
                managed: false,
            })),
            ServerIndicator::Unknown
        );
        assert_eq!(
            select_server_indicator(Some(&ServerHealth::Unauthorized)),
            ServerIndicator::Auth
        );
        let healthy = ServerHealth::Healthy {
            version: Some("2.0.0".to_owned()),
            hostname: Some("box".to_owned()),
        };
        assert_eq!(select_server_health_rank(Some(&healthy)), 0);
        assert_eq!(
            select_server_version(Some(&healthy)),
            Some("2.0.0")
        );
        assert_eq!(
            select_server_hostname(Some(&healthy)),
            Some("box")
        );
        assert_eq!(
            select_server_health_rank(Some(&ServerHealth::Unreachable)),
            2
        );
        assert_eq!(select_server_health_rank(None), 1);
    }

    fn snapshot(
        state: PluginEntryState,
        url: Option<&str>,
    ) -> PluginEntrySnapshot {
        PluginEntrySnapshot {
            state,
            http: url.map(|url| ServerHttpBase::new(url)),
        }
    }

    #[test]
    fn plugin_ready_without_http_reads_as_failed() {
        let state = create_plugin_server_state(snapshot(
            PluginEntryState::Ready,
            None,
        ));
        assert_eq!(
            state,
            PluginServerState::Stage {
                status: PluginStage::Failed,
                attempt: 0,
            }
        );
        assert_eq!(
            select_plugin_status(&state),
            PluginServerStatus::Failed
        );
    }

    #[test]
    fn plugin_authenticate_waits_for_ready_and_notifies_back() {
        let state = create_plugin_server_state(snapshot(
            PluginEntryState::Auth,
            None,
        ));
        assert!(can_authenticate_plugin_server(&state));
        let started = transition_plugin_server(
            state,
            PluginServerEvent::Authenticate {
                on_connected: Some(11),
            },
        );
        assert_eq!(
            started.effects,
            vec![PluginServerEffect::Connect {
                attempt: 1,
                timeout_ms: PLUGIN_CONNECT_TIMEOUT_MS,
            }]
        );
        let joined = transition_plugin_server(
            started.state.clone(),
            PluginServerEvent::Authenticate {
                on_connected: Some(12),
            },
        );
        assert!(joined.effects.is_empty());

        let failed = transition_plugin_server(
            joined.state,
            PluginServerEvent::ConnectSettled {
                attempt: 1,
                ready: false,
            },
        );
        assert_eq!(
            failed.state,
            PluginServerState::Stage {
                status: PluginStage::Auth,
                attempt: 1,
            }
        );
        assert_eq!(failed.effects, vec![PluginServerEffect::TimeoutCancel]);

        let ready = transition_plugin_server(
            started.state,
            PluginServerEvent::EntryUpdated {
                entry: snapshot(
                    PluginEntryState::Ready,
                    Some("http://127.0.0.1:4096"),
                ),
            },
        );
        assert_eq!(
            ready.effects,
            vec![
                PluginServerEffect::TimeoutCancel,
                PluginServerEffect::NotifyConnected { callbacks: vec![11] },
            ]
        );
        assert_eq!(
            select_plugin_status(&ready.state),
            PluginServerStatus::Ready {
                http: ServerHttpBase::new("http://127.0.0.1:4096"),
            }
        );
    }

    #[test]
    fn plugin_timeout_returns_to_reported_stage() {
        let state = create_plugin_server_state(snapshot(
            PluginEntryState::Auth,
            None,
        ));
        let started = transition_plugin_server(
            state,
            PluginServerEvent::Authenticate {
                on_connected: None,
            },
        );
        let timed_out = transition_plugin_server(
            started.state,
            PluginServerEvent::ConnectTimedOut { attempt: 1 },
        );
        assert_eq!(
            timed_out.state,
            PluginServerState::Stage {
                status: PluginStage::Auth,
                attempt: 1,
            }
        );
        assert!(timed_out.effects.is_empty());
    }

    #[test]
    fn plugin_dispose_stops_and_cancels_sign_in() {
        let state = create_plugin_server_state(snapshot(
            PluginEntryState::Auth,
            None,
        ));
        let started = transition_plugin_server(
            state,
            PluginServerEvent::Authenticate {
                on_connected: None,
            },
        );
        let disposed = transition_plugin_server(
            started.state,
            PluginServerEvent::Disposed,
        );
        assert_eq!(
            disposed.state,
            PluginServerState::Stage {
                status: PluginStage::Stopped,
                attempt: 1,
            }
        );
        assert_eq!(
            disposed.effects,
            vec![PluginServerEffect::TimeoutCancel]
        );
    }
}
