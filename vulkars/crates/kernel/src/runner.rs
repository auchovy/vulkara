//! 回合执行：模型流式推理、工具调用、权限门禁与事件发布。

use std::sync::Arc;

use futures_util::StreamExt;
use protocol::event::Event;
use protocol::id::TurnId;
use protocol::message::{ContentPart, Message, Role, ToolCall, ToolResult};
use protocol::model::TokenUsage;
use protocol::permission::PermissionReply;
use tokio::sync::watch;

use crate::bus::EventBus;
use crate::clock::now_millis;
use crate::config::KernelConfig;
use crate::error::KernelError;
use crate::ids;
use crate::model::{ModelRequest, ModelStreamEvent, ResolvedModel, RetryDecision, RetryPolicy};
use crate::permission::PermissionBroker;
use crate::provider::ModelProvider;
use crate::session::Session;
use crate::store::SessionStore;
use crate::tool::{ToolCatalog, ToolExecutor};

/// 一个进行中的回合所需的全部依赖。
pub(crate) struct Run {
    pub(crate) session: Session,
    pub(crate) turn_id: TurnId,
    pub(crate) text: String,
    pub(crate) config: KernelConfig,
    pub(crate) resolution: ResolvedModel,
    pub(crate) provider: Arc<dyn ModelProvider>,
    pub(crate) store: Arc<dyn SessionStore>,
    pub(crate) bus: EventBus,
    pub(crate) permissions: Arc<PermissionBroker>,
    pub(crate) tools: ToolCatalog,
    pub(crate) executor: Arc<dyn ToolExecutor>,
    pub(crate) cancel: watch::Receiver<bool>,
}

enum Outcome {
    Completed { usage: Option<TokenUsage> },
    Cancelled,
}

/// 执行一个回合，并把成功、失败或取消都转成事件发布。
pub(crate) async fn execute(mut run: Run) {
    let session_id = run.session.info.id.clone();
    let turn_id = run.turn_id.clone();
    let bus = run.bus.clone();
    let permissions = run.permissions.clone();
    match run_turn(&mut run).await {
        Ok(Outcome::Completed { usage }) => {
            bus.publish(Event::TurnCompleted {
                session_id,
                turn_id,
                usage,
            });
        }
        Ok(Outcome::Cancelled) => {
            permissions.withdraw_session(&session_id);
            bus.publish(Event::TurnCancelled {
                session_id,
                turn_id,
            });
        }
        Err(error) => {
            permissions.withdraw_session(&session_id);
            bus.publish(Event::TurnFailed {
                session_id,
                turn_id,
                error: error.to_string(),
            });
        }
    }
}

async fn run_turn(run: &mut Run) -> Result<Outcome, KernelError> {
    let session_id = run.session.info.id.clone();
    let turn_id = run.turn_id.clone();
    run.bus.publish(Event::TurnStarted {
        session_id: session_id.clone(),
        turn_id: turn_id.clone(),
    });
    record(
        run,
        Role::User,
        vec![ContentPart::Text {
            text: run.text.clone(),
        }],
    )?;

    let mut usage = None;
    for _ in 0..run.config.max_steps {
        if *run.cancel.borrow() {
            return Ok(Outcome::Cancelled);
        }
        let Some(step) = model_step(run).await? else {
            return Ok(Outcome::Cancelled);
        };
        if let Some(step_usage) = step.usage {
            usage = Some(step_usage);
        }
        if !step.text.is_empty() || !step.calls.is_empty() {
            let parts = assistant_parts(&step);
            record(run, Role::Assistant, parts)?;
        }
        if step.calls.is_empty() {
            return Ok(Outcome::Completed { usage });
        }
        for call in step.calls {
            let result = execute_tool(run, call).await?;
            let Some(result) = result else {
                return Ok(Outcome::Cancelled);
            };
            record(run, Role::Tool, vec![ContentPart::ToolResult(result)])?;
        }
    }
    Err(KernelError::InvalidRequest(format!(
        "turn exceeded maximum of {} steps",
        run.config.max_steps
    )))
}

struct StepOutput {
    text: String,
    reasoning: String,
    calls: Vec<ToolCall>,
    usage: Option<TokenUsage>,
}

async fn model_step(run: &mut Run) -> Result<Option<StepOutput>, KernelError> {
    let mut policy = RetryPolicy::new();
    loop {
        let request = build_request(run);
        let mut stream = run.provider.stream(request);
        let mut text = String::new();
        let mut reasoning = String::new();
        let mut calls = Vec::new();
        let mut usage = None;
        let mut emitted = false;
        let mut retry: Option<RetryDecision> = None;
        loop {
            let next = tokio::select! {
                biased;
                _ = wait_cancelled(run.cancel.clone()) => return Ok(None),
                item = stream.next() => item,
            };
            match next {
                Some(Ok(ModelStreamEvent::TextDelta(delta))) => {
                    emitted = true;
                    text.push_str(&delta);
                    run.bus.publish(Event::AssistantDelta {
                        session_id: run.session.info.id.clone(),
                        turn_id: run.turn_id.clone(),
                        text: delta,
                    });
                }
                Some(Ok(ModelStreamEvent::ReasoningDelta(delta))) => {
                    emitted = true;
                    reasoning.push_str(&delta);
                }
                Some(Ok(ModelStreamEvent::ToolCall {
                    id,
                    name,
                    arguments,
                })) => {
                    emitted = true;
                    calls.push(ToolCall {
                        id,
                        name,
                        arguments,
                    });
                }
                Some(Ok(ModelStreamEvent::Finished { usage: step_usage })) => {
                    usage = step_usage;
                }
                Some(Err(error)) if !emitted => {
                    let KernelError::Provider(failure) = &error else {
                        return Err(error);
                    };
                    match policy.decide(failure) {
                        Some(decision) if decision.retry => {
                            retry = Some(decision);
                            break;
                        }
                        _ => return Err(error),
                    }
                }
                Some(Err(error)) => return Err(error),
                None => break,
            }
        }
        if let Some(decision) = retry {
            if !wait_delay(&run.cancel, decision.delay_ms).await {
                return Ok(None);
            }
            continue;
        }
        return Ok(Some(StepOutput {
            text,
            reasoning,
            calls,
            usage,
        }));
    }
}

fn build_request(run: &Run) -> ModelRequest {
    ModelRequest {
        api_model_id: run.resolution.api_model_id(),
        system_prompt: run.config.system_prompt.clone(),
        messages: run.session.messages.clone(),
        tools: run.tools.definitions().to_vec(),
        settings: run.resolution.settings.clone(),
        headers: run.resolution.headers.clone(),
        body: run.resolution.body.clone(),
        compatibility: run.resolution.compatibility(),
        api_key: run.resolution.api_key.clone(),
        auth_token: run.resolution.auth_token.clone(),
    }
}

fn assistant_parts(step: &StepOutput) -> Vec<ContentPart> {
    let mut parts = Vec::new();
    if !step.reasoning.is_empty() {
        parts.push(ContentPart::Reasoning {
            text: step.reasoning.clone(),
        });
    }
    if !step.text.is_empty() {
        parts.push(ContentPart::Text {
            text: step.text.clone(),
        });
    }
    for call in &step.calls {
        parts.push(ContentPart::ToolCall(call.clone()));
    }
    parts
}

async fn execute_tool(run: &mut Run, call: ToolCall) -> Result<Option<ToolResult>, KernelError> {
    let session_id = run.session.info.id.clone();
    let turn_id = run.turn_id.clone();
    if !run.tools.contains(&call.name) {
        return Ok(Some(ToolResult {
            call_id: call.id,
            name: call.name,
            content: "tool is not available".to_owned(),
            is_error: true,
        }));
    }

    let request = run.permissions.request(&session_id, &call);
    let request_id = request.request.id.clone();
    run.bus.publish(Event::PermissionRequested {
        request: request.request,
    });
    let decision = tokio::select! {
        biased;
        _ = wait_cancelled(run.cancel.clone()) => {
            run.permissions.withdraw(&request_id);
            return Ok(None);
        }
        reply = request.reply => reply.unwrap_or(PermissionReply::Reject),
    };
    if decision == PermissionReply::Reject {
        return Ok(Some(ToolResult {
            call_id: call.id,
            name: call.name,
            content: "permission rejected".to_owned(),
            is_error: true,
        }));
    }

    run.bus.publish(Event::ToolStarted {
        session_id: session_id.clone(),
        turn_id: turn_id.clone(),
        call_id: call.id.clone(),
        name: call.name.clone(),
        arguments: call.arguments.clone(),
    });
    let execution = tokio::select! {
        biased;
        _ = wait_cancelled(run.cancel.clone()) => return Ok(None),
        result = run.executor.execute(&call) => result,
    };
    let (content, is_error) = match execution {
        Ok(output) => (output, false),
        Err(error) => (error.to_string(), true),
    };
    run.bus.publish(Event::ToolCompleted {
        session_id,
        turn_id,
        call_id: call.id.clone(),
        output: content.clone(),
        is_error,
    });
    Ok(Some(ToolResult {
        call_id: call.id,
        name: call.name,
        content,
        is_error,
    }))
}

fn record(run: &mut Run, role: Role, parts: Vec<ContentPart>) -> Result<(), KernelError> {
    let message = Message {
        id: ids::message_id(),
        role,
        parts,
        created_at: now_millis(),
    };
    run.session.append(message.clone());
    run.store.save(&run.session)?;
    run.bus.publish(Event::MessageAppended {
        session_id: run.session.info.id.clone(),
        message,
    });
    Ok(())
}

async fn wait_cancelled(mut cancel: watch::Receiver<bool>) {
    let _ = cancel.wait_for(|cancelled| *cancelled).await;
}

/// 等待重试前的退避；期间收到取消信号返回 `false`。
async fn wait_delay(cancel: &watch::Receiver<bool>, delay_ms: u64) -> bool {
    tokio::select! {
        biased;
        _ = wait_cancelled(cancel.clone()) => false,
        _ = tokio::time::sleep(std::time::Duration::from_millis(delay_ms)) => true,
    }
}
