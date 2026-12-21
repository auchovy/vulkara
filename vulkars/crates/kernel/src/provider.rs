//! 模型 provider 适配；kernel 唯一允许发起模型网络请求的位置。

use std::collections::{BTreeMap, HashMap};
use std::pin::Pin;
use std::sync::Arc;

use futures_util::{Stream, StreamExt};
use protocol::message::{ContentPart, Message, Role};
use protocol::model::{ProviderId, TokenUsage};
use serde_json::{Value, json};
use tokio::sync::mpsc;

use crate::config::{KernelConfig, ProviderConfig};
use crate::error::KernelError;
use crate::model::{ModelRequest, ModelStreamEvent};

pub(crate) type ProviderStream<'a> =
    Pin<Box<dyn Stream<Item = Result<ModelStreamEvent, KernelError>> + Send + 'a>>;

/// 流式模型推理接口；测试用假实现替换真实网络调用。
pub(crate) trait ModelProvider: Send + Sync {
    fn stream<'a>(&'a self, request: ModelRequest) -> ProviderStream<'a>;
}

/// 按 provider id 查找模型适配器。
pub(crate) struct ProviderRegistry {
    providers: HashMap<ProviderId, Arc<dyn ModelProvider>>,
}

impl ProviderRegistry {
    pub(crate) fn from_config(config: &KernelConfig) -> Self {
        let providers = config
            .providers
            .iter()
            .map(|provider| {
                let adapter: Arc<dyn ModelProvider> =
                    Arc::new(OpenAiProvider::new(provider.clone()));
                (provider.id.clone(), adapter)
            })
            .collect();
        Self { providers }
    }

    #[cfg(test)]
    pub(crate) fn from_provider(provider_id: ProviderId, provider: Arc<dyn ModelProvider>) -> Self {
        Self {
            providers: HashMap::from([(provider_id, provider)]),
        }
    }

    pub(crate) fn get(&self, provider_id: &ProviderId) -> Option<Arc<dyn ModelProvider>> {
        self.providers.get(provider_id).cloned()
    }
}

/// OpenAI 兼容的 `/chat/completions` 流式适配器。
struct OpenAiProvider {
    http: reqwest::Client,
    config: ProviderConfig,
}

impl OpenAiProvider {
    fn new(config: ProviderConfig) -> Self {
        Self {
            http: reqwest::Client::new(),
            config,
        }
    }
}

impl ModelProvider for OpenAiProvider {
    fn stream<'a>(&'a self, request: ModelRequest) -> ProviderStream<'a> {
        let (sender, receiver) = mpsc::channel(32);
        let client = self.http.clone();
        let base_url = self.config.base_url.clone();
        let api_key = self.config.api_key.clone();
        tokio::spawn(async move {
            if let Err(error) = pump(client, base_url, api_key, request, &sender).await {
                let _ = sender.send(Err(error)).await;
            }
        });
        Box::pin(futures_util::stream::unfold(
            receiver,
            |mut receiver| async move { receiver.recv().await.map(|item| (item, receiver)) },
        ))
    }
}

async fn pump(
    client: reqwest::Client,
    base_url: String,
    api_key: Option<String>,
    request: ModelRequest,
    sender: &mpsc::Sender<Result<ModelStreamEvent, KernelError>>,
) -> Result<(), KernelError> {
    let url = format!("{}/chat/completions", base_url.trim_end_matches('/'));
    let mut builder = client.post(url).json(&request_body(&request));
    if let Some(key) = api_key {
        builder = builder.bearer_auth(key);
    }
    let response = builder
        .send()
        .await
        .map_err(|error| KernelError::Provider(error.to_string()))?;
    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        return Err(KernelError::Provider(format!("HTTP {status}: {body}")));
    }
    consume_stream(response, sender).await
}

async fn consume_stream(
    response: reqwest::Response,
    sender: &mpsc::Sender<Result<ModelStreamEvent, KernelError>>,
) -> Result<(), KernelError> {
    let mut stream = response.bytes_stream();
    let mut buffer = String::new();
    let mut calls: BTreeMap<usize, PendingCall> = BTreeMap::new();
    let mut usage = None;
    let mut done = false;

    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| KernelError::Provider(error.to_string()))?;
        buffer.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(position) = buffer.find('\n') {
            let line = buffer[..position].trim().to_owned();
            buffer.drain(..=position);
            let Some(data) = line.strip_prefix("data:") else {
                continue;
            };
            let data = data.trim();
            if data == "[DONE]" {
                done = true;
                break;
            }
            let value: Value = serde_json::from_str(data)
                .map_err(|error| KernelError::Provider(format!("invalid stream chunk: {error}")))?;
            handle_chunk(&value, sender, &mut calls, &mut usage).await?;
        }
        if done {
            break;
        }
    }

    flush_calls(&mut calls, sender).await?;
    sender
        .send(Ok(ModelStreamEvent::Finished { usage }))
        .await
        .map_err(|_| KernelError::RuntimeStopped)?;
    Ok(())
}

#[derive(Default)]
struct PendingCall {
    id: String,
    name: String,
    arguments: String,
}

async fn handle_chunk(
    value: &Value,
    sender: &mpsc::Sender<Result<ModelStreamEvent, KernelError>>,
    calls: &mut BTreeMap<usize, PendingCall>,
    usage: &mut Option<TokenUsage>,
) -> Result<(), KernelError> {
    if let Some(raw) = value.get("usage").and_then(Value::as_object) {
        *usage = Some(TokenUsage {
            input_tokens: raw
                .get("prompt_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(0),
            output_tokens: raw
                .get("completion_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(0),
        });
    }
    let Some(delta) = value.pointer("/choices/0/delta") else {
        return Ok(());
    };
    if let Some(content) = delta
        .get("content")
        .and_then(Value::as_str)
        .filter(|content| !content.is_empty())
    {
        sender
            .send(Ok(ModelStreamEvent::TextDelta(content.to_owned())))
            .await
            .map_err(|_| KernelError::RuntimeStopped)?;
    }
    let Some(entries) = delta.get("tool_calls").and_then(Value::as_array) else {
        return Ok(());
    };
    for (position, entry) in entries.iter().enumerate() {
        let index = entry
            .get("index")
            .and_then(Value::as_u64)
            .map(|index| index as usize)
            .unwrap_or(position);
        let pending = calls.entry(index).or_default();
        if let Some(id) = entry
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
        {
            pending.id = id.to_owned();
        }
        let Some(function) = entry.get("function") else {
            continue;
        };
        if let Some(name) = function
            .get("name")
            .and_then(Value::as_str)
            .filter(|name| !name.is_empty() && pending.name.is_empty())
        {
            pending.name = name.to_owned();
        }
        if let Some(arguments) = function.get("arguments").and_then(Value::as_str) {
            pending.arguments.push_str(arguments);
        }
    }
    Ok(())
}

async fn flush_calls(
    calls: &mut BTreeMap<usize, PendingCall>,
    sender: &mpsc::Sender<Result<ModelStreamEvent, KernelError>>,
) -> Result<(), KernelError> {
    for (_, call) in std::mem::take(calls) {
        let arguments =
            serde_json::from_str(&call.arguments).unwrap_or(Value::String(call.arguments));
        let event = ModelStreamEvent::ToolCall {
            id: call.id,
            name: call.name,
            arguments,
        };
        sender
            .send(Ok(event))
            .await
            .map_err(|_| KernelError::RuntimeStopped)?;
    }
    Ok(())
}

fn request_body(request: &ModelRequest) -> Value {
    let mut body = json!({
        "model": request.model.model,
        "stream": true,
        "messages": encode_messages(request),
    });
    if !request.tools.is_empty() {
        let tools: Vec<Value> = request
            .tools
            .iter()
            .map(|tool| {
                json!({
                    "type": "function",
                    "function": {
                        "name": tool.name,
                        "description": tool.description,
                        "parameters": tool.parameters,
                    }
                })
            })
            .collect();
        body["tools"] = Value::Array(tools);
        body["tool_choice"] = json!("auto");
    }
    body
}

fn encode_messages(request: &ModelRequest) -> Vec<Value> {
    let mut messages = vec![json!({
        "role": "system",
        "content": request.system_prompt,
    })];
    for message in &request.messages {
        messages.extend(encode_message(message));
    }
    messages
}

fn encode_message(message: &Message) -> Vec<Value> {
    match message.role {
        Role::User | Role::System => {
            let role = if message.role == Role::User {
                "user"
            } else {
                "system"
            };
            vec![json!({ "role": role, "content": text_content(message) })]
        }
        Role::Assistant => {
            let text = text_content(message);
            let calls: Vec<Value> = message
                .parts
                .iter()
                .filter_map(|part| match part {
                    ContentPart::ToolCall(call) => Some(json!({
                        "id": call.id,
                        "type": "function",
                        "function": {
                            "name": call.name,
                            "arguments": call.arguments.to_string(),
                        }
                    })),
                    _ => None,
                })
                .collect();
            if calls.is_empty() {
                vec![json!({ "role": "assistant", "content": text })]
            } else {
                let content = if text.is_empty() {
                    Value::Null
                } else {
                    Value::String(text)
                };
                vec![json!({
                    "role": "assistant",
                    "content": content,
                    "tool_calls": calls,
                })]
            }
        }
        Role::Tool => message
            .parts
            .iter()
            .filter_map(|part| match part {
                ContentPart::ToolResult(result) => Some(json!({
                    "role": "tool",
                    "tool_call_id": result.call_id,
                    "content": result.content,
                })),
                _ => None,
            })
            .collect(),
    }
}

fn text_content(message: &Message) -> String {
    message
        .parts
        .iter()
        .filter_map(|part| match part {
            ContentPart::Text { text } => Some(text.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("")
}
