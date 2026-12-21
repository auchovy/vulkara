use protocol::config::{ConfigEntry, ConfigPatch, ShellOption};
use protocol::credential::{CredentialCreateInput, CredentialEntry, CredentialUpdate};
use protocol::id::{CredentialId, PermissionId, SessionId};
use protocol::model::{ModelInfo, ProviderId, ProviderInfo};
use protocol::permission::PermissionReply;
use protocol::provider::{ProviderModelsEntry, ProviderModelsInput};
use protocol::session::{SessionInfo, SessionSnapshot};
use tokio::sync::oneshot;

use crate::error::KernelError;

pub(crate) type Reply<T> = oneshot::Sender<Result<T, KernelError>>;

/// 外部进入内核的命令；只有这一组入口能触发 AI 活动。
pub(crate) enum Command {
    CreateSession {
        title: Option<String>,
        reply: Reply<SessionInfo>,
    },
    ListSessions {
        reply: Reply<Vec<SessionInfo>>,
    },
    GetSession {
        session_id: SessionId,
        reply: Reply<SessionSnapshot>,
    },
    SubmitPrompt {
        session_id: SessionId,
        text: String,
        reply: Reply<()>,
    },
    CancelTurn {
        session_id: SessionId,
        reply: Reply<()>,
    },
    ResolvePermission {
        session_id: SessionId,
        request_id: PermissionId,
        decision: PermissionReply,
        reply: Reply<()>,
    },
    GetConfig {
        reply: Reply<Vec<ConfigEntry>>,
    },
    UpdateConfig {
        patch: ConfigPatch,
        reply: Reply<bool>,
    },
    ListShells {
        reply: Reply<Vec<ShellOption>>,
    },
    ListProviders {
        reply: Reply<Vec<ProviderInfo>>,
    },
    GetProvider {
        provider_id: ProviderId,
        reply: Reply<ProviderInfo>,
    },
    ListProviderModels {
        input: ProviderModelsInput,
        reply: Reply<Vec<ProviderModelsEntry>>,
    },
    ListModels {
        types: Option<Vec<String>>,
        reply: Reply<Vec<ModelInfo>>,
    },
    DefaultModel {
        reply: Reply<Option<ModelInfo>>,
    },
    ListCredentials {
        reply: Reply<Vec<CredentialEntry>>,
    },
    CreateCredential {
        input: CredentialCreateInput,
        reply: Reply<CredentialEntry>,
    },
    UpdateCredential {
        id: CredentialId,
        update: CredentialUpdate,
        reply: Reply<()>,
    },
    ActivateCredential {
        id: CredentialId,
        reply: Reply<()>,
    },
    DeleteCredential {
        id: CredentialId,
        reply: Reply<()>,
    },
}
