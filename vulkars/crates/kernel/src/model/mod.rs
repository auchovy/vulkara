//! 模型请求契约、模型目录、解析器与重试策略。

use std::collections::BTreeMap;

use protocol::message::Message;
use protocol::model::{Compatibility, TokenUsage};
use serde_json::Value;

use crate::tool::ToolDefinition;

mod catalog;
mod resolver;
mod retry;

pub(crate) use catalog::{supports_text, ModelCatalog};
pub(crate) use resolver::{ModelResolver, ResolvedModel};
pub(crate) use retry::{RetryDecision, RetryPolicy};

/// 传给 provider 的一次推理请求；已携带解析后的运行时配置。
#[derive(Clone, Debug)]
pub(crate) struct ModelRequest {
    /// 发给上游的供应商 API 模型 ID（可能不同于目录 ID）。
    pub(crate) api_model_id: String,
    pub(crate) system_prompt: String,
    pub(crate) messages: Vec<Message>,
    pub(crate) tools: Vec<ToolDefinition>,
    pub(crate) settings: BTreeMap<String, Value>,
    pub(crate) headers: BTreeMap<String, String>,
    pub(crate) body: BTreeMap<String, Value>,
    pub(crate) compatibility: Option<Compatibility>,
    pub(crate) api_key: Option<String>,
    pub(crate) auth_token: Option<String>,
}

/// provider 适配器折叠后的流事件。
#[derive(Clone, Debug)]
pub(crate) enum ModelStreamEvent {
    TextDelta(String),
    ReasoningDelta(String),
    ToolCall {
        id: String,
        name: String,
        arguments: Value,
    },
    Finished {
        usage: Option<TokenUsage>,
    },
}
