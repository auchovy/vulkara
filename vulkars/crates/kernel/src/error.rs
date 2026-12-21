use protocol::id::{PermissionId, SessionId};
use protocol::model::ProviderId;

/// 内核及其 API 的错误。
#[derive(Debug, thiserror::Error)]
pub enum KernelError {
    #[error("session not found: {0}")]
    SessionNotFound(SessionId),
    #[error("turn already in progress for session: {0}")]
    TurnInProgress(SessionId),
    #[error("model is not configured")]
    ModelNotConfigured,
    #[error("provider is not configured: {0}")]
    ProviderNotConfigured(ProviderId),
    #[error("permission request not found: {0}")]
    PermissionNotFound(PermissionId),
    #[error("provider error: {0}")]
    Provider(String),
    #[error("storage error: {0}")]
    Storage(String),
    #[error("kernel runtime stopped")]
    RuntimeStopped,
    #[error("kernel requires an active tokio runtime")]
    RuntimeMissing,
    #[error("invalid kernel request: {0}")]
    InvalidRequest(String),
}
