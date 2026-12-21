use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::id::{PermissionId, SessionId};

/// 等待用户决定的权限请求。
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PermissionRequest {
    pub id: PermissionId,
    pub session_id: SessionId,
    /// 被审批的动作，例如工具名。
    pub action: String,
    /// 动作涉及的资源描述。
    pub resources: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata: Option<Value>,
}

/// 用户对权限请求的答复；`reject` 会以工具错误回填给模型。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionReply {
    Once,
    Always,
    Reject,
}

/// 权限规则的判定结果。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionEffect {
    Allow,
    Deny,
    Ask,
}

/// 一条工具权限规则；规则集按顺序匹配，后匹配者优先。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PermissionRule {
    pub action: String,
    pub resource: String,
    pub effect: PermissionEffect,
}

/// 有序的权限规则集。
pub type PermissionRuleset = Vec<PermissionRule>;

/// 权限请求的来源；当前只有工具调用发起一种。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum PermissionSource {
    Tool {
        #[serde(rename = "messageID")]
        message_id: String,
        id: String,
    },
}
