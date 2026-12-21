//! 内核对外句柄。外部只能通过这里提交命令和订阅事件。

use protocol::config::{ConfigEntry, ConfigPatch, ShellOption};
use protocol::credential::{CredentialCreateInput, CredentialEntry, CredentialUpdate};
use protocol::event::Event;
use protocol::id::{CredentialId, PermissionId, SessionId};
use protocol::model::{ModelInfo, ProviderId, ProviderInfo};
use protocol::permission::PermissionReply;
use protocol::provider::{ProviderModelsEntry, ProviderModelsInput};
use protocol::session::{SessionInfo, SessionSnapshot};
use tokio::sync::{broadcast, mpsc, oneshot};

use crate::bus::EventBus;
use crate::command::Command;
use crate::config::KernelConfig;
use crate::error::KernelError;
use crate::runtime;

/// 克隆后共享同一个内核实例。
#[derive(Clone)]
pub struct Kernel {
    commands: mpsc::UnboundedSender<Command>,
    bus: EventBus,
}

impl Kernel {
    /// 在已有 tokio 运行时中启动内核任务。
    pub async fn new(config: KernelConfig) -> Result<Self, KernelError> {
        runtime::start(config)
    }

    pub(crate) fn from_parts(commands: mpsc::UnboundedSender<Command>, bus: EventBus) -> Self {
        Self { commands, bus }
    }

    /// 订阅内核广播事件；订阅之后产生的事件都会进入返回的 receiver。
    pub fn subscribe(&self) -> broadcast::Receiver<Event> {
        self.bus.subscribe()
    }

    pub async fn create_session(&self, title: Option<String>) -> Result<SessionInfo, KernelError> {
        self.request(|reply| Command::CreateSession { title, reply })
            .await
    }

    pub async fn list_sessions(&self) -> Result<Vec<SessionInfo>, KernelError> {
        self.request(|reply| Command::ListSessions { reply }).await
    }

    pub async fn get_session(&self, session_id: SessionId) -> Result<SessionSnapshot, KernelError> {
        self.request(|reply| Command::GetSession { session_id, reply })
            .await
    }

    /// 提交一轮用户提示词；回合在后台执行，结果通过事件流返回。
    pub async fn submit_prompt(
        &self,
        session_id: SessionId,
        text: String,
    ) -> Result<(), KernelError> {
        self.request(|reply| Command::SubmitPrompt {
            session_id,
            text,
            reply,
        })
        .await
    }

    /// 中断会话当前进行中的回合；没有进行中的回合时幂等成功。
    pub async fn cancel_turn(&self, session_id: SessionId) -> Result<(), KernelError> {
        self.request(|reply| Command::CancelTurn { session_id, reply })
            .await
    }

    pub async fn resolve_permission(
        &self,
        session_id: SessionId,
        request_id: PermissionId,
        decision: PermissionReply,
    ) -> Result<(), KernelError> {
        self.request(|reply| Command::ResolvePermission {
            session_id,
            request_id,
            decision,
            reply,
        })
        .await
    }

    pub async fn get_config(&self) -> Result<Vec<ConfigEntry>, KernelError> {
        self.request(|reply| Command::GetConfig { reply }).await
    }

    pub async fn update_config(&self, patch: ConfigPatch) -> Result<bool, KernelError> {
        self.request(|reply| Command::UpdateConfig { patch, reply })
            .await
    }

    pub async fn list_shells(&self) -> Result<Vec<ShellOption>, KernelError> {
        self.request(|reply| Command::ListShells { reply }).await
    }

    pub async fn list_providers(&self) -> Result<Vec<ProviderInfo>, KernelError> {
        self.request(|reply| Command::ListProviders { reply }).await
    }

    pub async fn get_provider(&self, provider_id: ProviderId) -> Result<ProviderInfo, KernelError> {
        self.request(|reply| Command::GetProvider { provider_id, reply })
            .await
    }

    pub async fn list_provider_models(
        &self,
        input: ProviderModelsInput,
    ) -> Result<Vec<ProviderModelsEntry>, KernelError> {
        self.request(|reply| Command::ListProviderModels { input, reply })
            .await
    }

    pub async fn list_models(
        &self,
        types: Option<Vec<String>>,
    ) -> Result<Vec<ModelInfo>, KernelError> {
        self.request(|reply| Command::ListModels { types, reply })
            .await
    }

    pub async fn default_model(&self) -> Result<Option<ModelInfo>, KernelError> {
        self.request(|reply| Command::DefaultModel { reply }).await
    }

    pub async fn list_credentials(&self) -> Result<Vec<CredentialEntry>, KernelError> {
        self.request(|reply| Command::ListCredentials { reply }).await
    }

    pub async fn create_credential(
        &self,
        input: CredentialCreateInput,
    ) -> Result<CredentialEntry, KernelError> {
        self.request(|reply| Command::CreateCredential { input, reply })
            .await
    }

    pub async fn update_credential(
        &self,
        id: CredentialId,
        update: CredentialUpdate,
    ) -> Result<(), KernelError> {
        self.request(|reply| Command::UpdateCredential { id, update, reply })
            .await
    }

    pub async fn activate_credential(&self, id: CredentialId) -> Result<(), KernelError> {
        self.request(|reply| Command::ActivateCredential { id, reply })
            .await
    }

    pub async fn delete_credential(&self, id: CredentialId) -> Result<(), KernelError> {
        self.request(|reply| Command::DeleteCredential { id, reply })
            .await
    }

    async fn request<T>(
        &self,
        build: impl FnOnce(crate::command::Reply<T>) -> Command,
    ) -> Result<T, KernelError> {
        let (sender, receiver) = oneshot::channel();
        self.commands
            .send(build(sender))
            .map_err(|_| KernelError::RuntimeStopped)?;
        receiver.await.map_err(|_| KernelError::RuntimeStopped)?
    }
}
