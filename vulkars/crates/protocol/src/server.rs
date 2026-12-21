use serde::{Deserialize, Serialize};

/// 服务端基本信息（对应 `GET /api/info`）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ServerInfo {
    pub name: String,
    pub version: String,
}
