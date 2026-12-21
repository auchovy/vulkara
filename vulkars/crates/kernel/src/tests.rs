//! 内核单元测试：用假 provider 与内存存储跑通回合执行链。

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use futures_util::stream;
use protocol::event::Event;
use protocol::id::SessionId;
use protocol::message::{ContentPart, Role, ToolCall};
use protocol::model::{ModelRef, ProviderId, TokenUsage};
use protocol::permission::PermissionReply;
use serde_json::json;
use tokio::sync::broadcast;

use crate::config::KernelConfig;
use crate::error::KernelError;
use crate::kernel::Kernel;
use crate::model::{ModelRequest, ModelStreamEvent};
use crate::provider::{ModelProvider, ProviderRegistry, ProviderStream};
use crate::runtime;
use crate::store::MemoryStore;
use crate::tool::{ToolCatalog, ToolDefinition, ToolExecutor, ToolFuture};

const MODEL: &str = "mock-model";
const PROVIDER: &str = "mock";

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

struct MockProvider {
    responses: Mutex<VecDeque<Vec<ModelStreamEvent>>>,
    requests: Mutex<Vec<ModelRequest>>,
}

impl MockProvider {
    fn new(responses: Vec<Vec<ModelStreamEvent>>) -> Self {
        Self {
            responses: Mutex::new(responses.into_iter().collect()),
            requests: Mutex::new(Vec::new()),
        }
    }

    fn requests(&self) -> Vec<ModelRequest> {
        lock(&self.requests).clone()
    }
}

impl ModelProvider for MockProvider {
    fn stream<'a>(&'a self, request: ModelRequest) -> ProviderStream<'a> {
        lock(&self.requests).push(request);
        let events = lock(&self.responses).pop_front().unwrap_or_default();
        Box::pin(stream::iter(events.into_iter().map(Ok)))
    }
}

struct PendingProvider;

impl ModelProvider for PendingProvider {
    fn stream<'a>(&'a self, _request: ModelRequest) -> ProviderStream<'a> {
        Box::pin(stream::pending::<Result<ModelStreamEvent, KernelError>>())
    }
}

#[derive(Default)]
struct RecordingTools {
    calls: Mutex<Vec<ToolCall>>,
}

impl RecordingTools {
    fn calls(&self) -> Vec<ToolCall> {
        lock(&self.calls).clone()
    }
}

impl ToolExecutor for RecordingTools {
    fn execute<'a>(&'a self, call: &'a ToolCall) -> ToolFuture<'a> {
        Box::pin(async move {
            lock(&self.calls).push(call.clone());
            Ok(format!("ran {}", call.name))
        })
    }
}

fn test_config() -> KernelConfig {
    let isolated = std::env::temp_dir().join(format!("vulkars-kernel-test-{}", std::process::id()));
    KernelConfig {
        providers: vec![crate::config::ProviderConfig {
            id: PROVIDER.into(),
            base_url: "http://127.0.0.1:9/v1".to_owned(),
            api_key: None,
        }],
        default_model: Some(ModelRef::new(PROVIDER, MODEL)),
        system_prompt: "You are a test.".to_owned(),
        max_steps: 4,
        workspace_root: None,
        database_path: None,
        config_directory: Some(isolated.join("project")),
        config_global_directory: Some(isolated.join("global")),
        home_directory: Some(isolated.join("home")),
    }
}

fn start(
    provider: Arc<dyn ModelProvider>,
    tools: ToolCatalog,
    executor: Arc<dyn ToolExecutor>,
) -> Kernel {
    let registry = ProviderRegistry::from_provider(ProviderId::new(PROVIDER), provider);
    runtime::start_with(
        test_config(),
        Arc::new(MemoryStore::new()),
        registry,
        tools,
        executor,
    )
    .expect("kernel starts inside a tokio runtime")
}

fn echo_tool() -> ToolCatalog {
    ToolCatalog::new(vec![ToolDefinition {
        name: "echo".to_owned(),
        description: "Echo text back.".to_owned(),
        parameters: json!({ "type": "object" }),
    }])
}

async fn collect_until<F>(receiver: &mut broadcast::Receiver<Event>, mut done: F) -> Vec<Event>
where
    F: FnMut(&Event) -> bool,
{
    let mut events = Vec::new();
    loop {
        let event = tokio::time::timeout(Duration::from_secs(2), receiver.recv())
            .await
            .expect("timed out waiting for kernel event")
            .expect("kernel event bus closed");
        let finished = done(&event);
        events.push(event);
        if finished {
            return events;
        }
    }
}

#[tokio::test]
async fn prompt_streams_assistant_text() {
    let provider = Arc::new(MockProvider::new(vec![vec![
        ModelStreamEvent::TextDelta("hello".to_owned()),
        ModelStreamEvent::TextDelta(" world".to_owned()),
        ModelStreamEvent::Finished {
            usage: Some(TokenUsage {
                input_tokens: 3,
                output_tokens: 2,
            }),
        },
    ]]));
    let kernel = start(
        provider,
        ToolCatalog::empty(),
        Arc::new(RecordingTools::default()),
    );
    let mut events = kernel.subscribe();
    let session = kernel
        .create_session(Some("demo".to_owned()))
        .await
        .unwrap();
    kernel
        .submit_prompt(session.id.clone(), "hi".to_owned())
        .await
        .unwrap();
    let seen = collect_until(&mut events, |event| {
        matches!(event, Event::TurnCompleted { .. })
    })
    .await;
    assert!(seen.iter().any(|event| matches!(
        event,
        Event::AssistantDelta { text, .. } if text == "hello"
    )));
    assert!(matches!(
        seen.last(),
        Some(Event::TurnCompleted { usage: Some(usage), .. }) if usage.output_tokens == 2
    ));
    let snapshot = kernel.get_session(session.id).await.unwrap();
    assert_eq!(snapshot.messages.len(), 2);
    assert_eq!(snapshot.messages[0].role, Role::User);
    assert_eq!(snapshot.messages[1].role, Role::Assistant);
}

#[tokio::test]
async fn tool_call_waits_for_permission_then_continues() {
    let provider = Arc::new(MockProvider::new(vec![
        vec![
            ModelStreamEvent::ToolCall {
                id: "call_1".to_owned(),
                name: "echo".to_owned(),
                arguments: json!({ "text": "ping" }),
            },
            ModelStreamEvent::Finished { usage: None },
        ],
        vec![
            ModelStreamEvent::TextDelta("done".to_owned()),
            ModelStreamEvent::Finished { usage: None },
        ],
    ]));
    let executor = Arc::new(RecordingTools::default());
    let kernel = start(provider.clone(), echo_tool(), executor.clone());
    let mut events = kernel.subscribe();
    let session = kernel.create_session(None).await.unwrap();
    kernel
        .submit_prompt(session.id.clone(), "use echo".to_owned())
        .await
        .unwrap();

    let seen = collect_until(&mut events, |event| {
        matches!(event, Event::PermissionRequested { .. })
    })
    .await;
    let Some(Event::PermissionRequested { request }) = seen.last() else {
        unreachable!();
    };
    assert_eq!(request.action, "echo");
    kernel
        .resolve_permission(
            session.id.clone(),
            request.id.clone(),
            PermissionReply::Once,
        )
        .await
        .unwrap();

    collect_until(&mut events, |event| {
        matches!(event, Event::TurnCompleted { .. })
    })
    .await;
    assert_eq!(executor.calls().len(), 1);
    let requests = provider.requests();
    assert_eq!(requests.len(), 2);
    assert!(
        requests[1]
            .messages
            .iter()
            .any(|message| message.role == Role::Tool)
    );

    let snapshot = kernel.get_session(session.id).await.unwrap();
    let roles: Vec<Role> = snapshot
        .messages
        .iter()
        .map(|message| message.role)
        .collect();
    assert_eq!(
        roles,
        vec![Role::User, Role::Assistant, Role::Tool, Role::Assistant]
    );
}

#[tokio::test]
async fn rejected_permission_skips_tool_and_reports_error() {
    let provider = Arc::new(MockProvider::new(vec![
        vec![
            ModelStreamEvent::ToolCall {
                id: "call_1".to_owned(),
                name: "echo".to_owned(),
                arguments: json!({ "text": "ping" }),
            },
            ModelStreamEvent::Finished { usage: None },
        ],
        vec![
            ModelStreamEvent::TextDelta("ok".to_owned()),
            ModelStreamEvent::Finished { usage: None },
        ],
    ]));
    let executor = Arc::new(RecordingTools::default());
    let kernel = start(provider, echo_tool(), executor.clone());
    let mut events = kernel.subscribe();
    let session = kernel.create_session(None).await.unwrap();
    kernel
        .submit_prompt(session.id.clone(), "use echo".to_owned())
        .await
        .unwrap();
    let seen = collect_until(&mut events, |event| {
        matches!(event, Event::PermissionRequested { .. })
    })
    .await;
    let Some(Event::PermissionRequested { request }) = seen.last() else {
        unreachable!();
    };
    kernel
        .resolve_permission(
            session.id.clone(),
            request.id.clone(),
            PermissionReply::Reject,
        )
        .await
        .unwrap();
    collect_until(&mut events, |event| {
        matches!(event, Event::TurnCompleted { .. })
    })
    .await;

    assert!(executor.calls().is_empty());
    let snapshot = kernel.get_session(session.id).await.unwrap();
    let Some(ContentPart::ToolResult(result)) = snapshot.messages[2].parts.first() else {
        panic!("expected tool result message");
    };
    assert!(result.is_error);
}

#[tokio::test]
async fn cancel_turn_aborts_running_turn() {
    let kernel = start(
        Arc::new(PendingProvider),
        ToolCatalog::empty(),
        Arc::new(RecordingTools::default()),
    );
    let mut events = kernel.subscribe();
    let session = kernel.create_session(None).await.unwrap();
    kernel
        .submit_prompt(session.id.clone(), "wait".to_owned())
        .await
        .unwrap();
    let second = kernel
        .submit_prompt(session.id.clone(), "again".to_owned())
        .await;
    assert!(matches!(second, Err(KernelError::TurnInProgress(_))));

    collect_until(&mut events, |event| {
        matches!(event, Event::TurnStarted { .. })
    })
    .await;
    kernel.cancel_turn(session.id.clone()).await.unwrap();
    collect_until(&mut events, |event| {
        matches!(event, Event::TurnCancelled { .. })
    })
    .await;

    tokio::time::sleep(Duration::from_millis(50)).await;
    kernel
        .submit_prompt(session.id.clone(), "retry".to_owned())
        .await
        .unwrap();
    kernel.cancel_turn(session.id.clone()).await.unwrap();
}

#[tokio::test]
async fn session_crud_and_missing_session_error() {
    let kernel = start(
        Arc::new(MockProvider::new(Vec::new())),
        ToolCatalog::empty(),
        Arc::new(RecordingTools::default()),
    );
    let session = kernel
        .create_session(Some("first".to_owned()))
        .await
        .unwrap();
    assert_eq!(session.title.as_deref(), Some("first"));
    let sessions = kernel.list_sessions().await.unwrap();
    assert_eq!(sessions.len(), 1);
    let missing = kernel.get_session(SessionId::new("ses_missing")).await;
    assert!(matches!(missing, Err(KernelError::SessionNotFound(_))));
}

#[tokio::test]
async fn prompt_without_model_is_rejected() {
    let config = KernelConfig {
        default_model: None,
        ..KernelConfig::default()
    };
    let kernel = runtime::start_with(
        config,
        Arc::new(MemoryStore::new()),
        ProviderRegistry::default(),
        ToolCatalog::empty(),
        Arc::new(RecordingTools::default()),
    )
    .unwrap();
    let session = kernel.create_session(None).await.unwrap();
    let result = kernel.submit_prompt(session.id, "hi".to_owned()).await;
    assert!(matches!(result, Err(KernelError::ModelNotConfigured)));
}
