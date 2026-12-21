use protocol::message::Message;
use protocol::model::{ModelRef, TokenUsage};
use serde_json::Value;

use crate::tool::ToolDefinition;

/// 传给 provider 的一次推理请求。
#[derive(Clone, Debug)]
pub(crate) struct ModelRequest {
    pub(crate) model: ModelRef,
    pub(crate) system_prompt: String,
    pub(crate) messages: Vec<Message>,
    pub(crate) tools: Vec<ToolDefinition>,
}

/// provider 适配器折叠后的流事件。
#[derive(Clone, Debug)]
pub(crate) enum ModelStreamEvent {
    TextDelta(String),
    ToolCall {
        id: String,
        name: String,
        arguments: Value,
    },
    Finished {
        usage: Option<TokenUsage>,
    },
}
