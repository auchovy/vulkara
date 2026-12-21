//! 内核常驻任务：持有内核状态，分派命令，管理进行中的回合。

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

use protocol::config::{ConfigEntry, ConfigPatch};
use protocol::event::Event;
use protocol::id::{SessionId, TurnId};
use protocol::model::{ModelRef, ProviderId, ProviderInfo};
use protocol::permission::PermissionReply;
use tokio::sync::{mpsc, watch};

use crate::bus::EventBus;
use crate::command::Command;
use crate::config::{ConfigService, KernelConfig};
use crate::credential::CredentialService;
use crate::error::KernelError;
use crate::ids;
use crate::kernel::Kernel;
use crate::model::{ModelCatalog, ModelResolver};
use crate::permission::PermissionBroker;
use crate::provider::{self, ProviderCatalog, ProviderRegistry};
use crate::runner::{self, Run};
use crate::shell;
use crate::session::Session;
use crate::store::{MemoryStore, SessionStore, SqliteStore};
use crate::tool::{LocalToolExecutor, ToolCatalog, ToolExecutor};

struct ActiveTurn {
    turn_id: TurnId,
    cancel: watch::Sender<bool>,
}

/// 进行中的回合表；回合任务在退出时通过 [`TurnGuard`] 移除自己。
#[derive(Default)]
struct TurnBoard {
    turns: Mutex<HashMap<SessionId, ActiveTurn>>,
}

impl TurnBoard {
    fn lock(&self) -> MutexGuard<'_, HashMap<SessionId, ActiveTurn>> {
        self.turns
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn contains(&self, session_id: &SessionId) -> bool {
        self.lock().contains_key(session_id)
    }

    fn insert(&self, session_id: SessionId, turn_id: TurnId, cancel: watch::Sender<bool>) {
        let previous = self
            .lock()
            .insert(session_id, ActiveTurn { turn_id, cancel });
        debug_assert!(previous.is_none(), "turn inserted twice");
    }

    fn cancel(&self, session_id: &SessionId) -> Option<watch::Sender<bool>> {
        self.lock().remove(session_id).map(|turn| turn.cancel)
    }

    fn remove(&self, session_id: &SessionId, turn_id: &TurnId) {
        let mut turns = self.lock();
        let matches = turns
            .get(session_id)
            .is_some_and(|turn| &turn.turn_id == turn_id);
        if matches {
            turns.remove(session_id);
        }
    }

    fn cancel_all(&self) {
        let turns = std::mem::take(&mut *self.lock());
        for turn in turns.into_values() {
            let _ = turn.cancel.send(true);
        }
    }
}

struct TurnGuard {
    turns: Arc<TurnBoard>,
    session_id: SessionId,
    turn_id: TurnId,
}

impl Drop for TurnGuard {
    fn drop(&mut self) {
        self.turns.remove(&self.session_id, &self.turn_id);
    }
}

struct Runtime {
    config: KernelConfig,
    store: Arc<dyn SessionStore>,
    registry: ProviderRegistry,
    config_service: ConfigService,
    credentials: CredentialService,
    providers: ProviderCatalog,
    models: ModelCatalog,
    tools: ToolCatalog,
    executor: Arc<dyn ToolExecutor>,
    bus: EventBus,
    permissions: Arc<PermissionBroker>,
    turns: Arc<TurnBoard>,
}

/// 默认虚拟工作目录；工具的相对路径都以它为基准。
const WORKSPACE: &str = "/workspace";

/// 启动默认内核：按配置选择 SQLite 或内存会话存储、配置驱动的 provider、
/// 经 VFS 访问文件的本地工具。
pub(crate) fn start(config: KernelConfig) -> Result<Kernel, KernelError> {
    if tokio::runtime::Handle::try_current().is_err() {
        return Err(KernelError::RuntimeMissing);
    }
    let vfs = workspace_vfs(config.workspace_root.as_deref())?;
    let store = session_store(config.database_path.as_deref())?;
    start_runtime(
        config,
        store,
        ProviderRegistry::default(),
        LocalToolExecutor::catalog(),
        Arc::new(LocalToolExecutor::new(vfs)),
    )
}

/// 配置了数据库路径时落盘 SQLite，否则使用内存存储隔离测试环境。
fn session_store(path: Option<&std::path::Path>) -> Result<Arc<dyn SessionStore>, KernelError> {
    match path {
        Some(path) => Ok(Arc::new(SqliteStore::open(path)?)),
        None => Ok(Arc::new(MemoryStore::new())),
    }
}

/// 按配置挂载工作区：有宿主目录用本地后端，否则用内存后端隔离测试环境。
fn workspace_vfs(root: Option<&std::path::Path>) -> Result<Arc<vfs::VFS>, KernelError> {
    let mut vfs = vfs::VFS::new();
    let mounted = match root {
        Some(dir) => {
            let local = vfs::LocalFS::new(dir).map_err(|error| {
                KernelError::InvalidRequest(format!(
                    "workspace root {} is unavailable: {error}",
                    dir.display()
                ))
            })?;
            vfs.mount(WORKSPACE, local)
        }
        None => vfs.mount(WORKSPACE, vfs::MemoryFS::new()),
    };
    mounted
        .map_err(|error| KernelError::InvalidRequest(format!("cannot mount workspace: {error}")))?;
    Ok(Arc::new(vfs))
}

/// 用指定的存储、provider 与工具执行器启动内核；测试也走这条通道。
#[cfg(test)]
pub(crate) fn start_with(
    config: KernelConfig,
    store: Arc<dyn SessionStore>,
    registry: ProviderRegistry,
    tools: ToolCatalog,
    executor: Arc<dyn ToolExecutor>,
) -> Result<Kernel, KernelError> {
    start_runtime(config, store, registry, tools, executor)
}

fn start_runtime(
    config: KernelConfig,
    store: Arc<dyn SessionStore>,
    registry: ProviderRegistry,
    tools: ToolCatalog,
    executor: Arc<dyn ToolExecutor>,
) -> Result<Kernel, KernelError> {
    if tokio::runtime::Handle::try_current().is_err() {
        return Err(KernelError::RuntimeMissing);
    }
    let directory = config.config_directory.clone().unwrap_or_else(|| {
        std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
    });
    let config_service =
        ConfigService::new(directory, config.config_global_directory.clone());
    let info = config_service.snapshot()?;
    let providers = ProviderCatalog::build(&config, &info);
    let models = ModelCatalog::build(&providers, requested_default(&config, &info));
    let (sender, receiver) = mpsc::unbounded_channel();
    let bus = EventBus::new();
    let credentials = CredentialService::new(store.clone(), bus.clone());
    let runtime = Runtime {
        config,
        store,
        registry,
        config_service,
        credentials,
        providers,
        models,
        tools,
        executor,
        bus: bus.clone(),
        permissions: Arc::new(PermissionBroker::new()),
        turns: Arc::new(TurnBoard::default()),
    };
    tokio::spawn(runtime.run(receiver));
    Ok(Kernel::from_parts(sender, bus))
}

/// 配置里的默认模型：启动配置优先，其次配置文件里的 `model` 选择。
fn requested_default(config: &KernelConfig, info: &protocol::config::ConfigInfo) -> Option<ModelRef> {
    config
        .default_model
        .clone()
        .or_else(|| info.model.clone().map(ModelRef::from))
}

/// 命令回复的接收端可能已经离开，此时忽略发送失败即可。
fn respond<T>(reply: crate::command::Reply<T>, result: Result<T, KernelError>) {
    let _ = reply.send(result);
}

impl Runtime {
    async fn run(mut self, mut commands: mpsc::UnboundedReceiver<Command>) {
        while let Some(command) = commands.recv().await {
            self.handle(command);
        }
        self.turns.cancel_all();
    }

    fn handle(&mut self, command: Command) {
        match command {
            Command::CreateSession { title, reply } => {
                respond(reply, self.create_session(title));
            }
            Command::ListSessions { reply } => {
                respond(reply, self.store.list());
            }
            Command::GetSession { session_id, reply } => {
                respond(reply, self.get_session(&session_id));
            }
            Command::SubmitPrompt {
                session_id,
                text,
                reply,
            } => {
                respond(reply, self.submit_prompt(session_id, text));
            }
            Command::CancelTurn { session_id, reply } => {
                respond(reply, self.cancel_turn(&session_id));
            }
            Command::ResolvePermission {
                session_id,
                request_id,
                decision,
                reply,
            } => {
                respond(
                    reply,
                    self.resolve_permission(&session_id, &request_id, decision),
                );
            }
            Command::GetConfig { reply } => {
                respond(reply, self.config_entries());
            }
            Command::UpdateConfig { patch, reply } => {
                respond(reply, self.update_config(&patch));
            }
            Command::ListShells { reply } => {
                respond(reply, Ok(shell::list()));
            }
            Command::ListProviders { reply } => {
                respond(reply, Ok(self.providers.available()));
            }
            Command::GetProvider {
                provider_id,
                reply,
            } => {
                respond(reply, self.get_provider(&provider_id));
            }
            Command::ListProviderModels { input, reply } => {
                tokio::spawn(async move {
                    let result =
                        provider::list_models(&input.base_url, input.api_key.as_deref()).await;
                    respond(reply, result);
                });
            }
            Command::ListModels { types, reply } => {
                respond(reply, Ok(self.models.available(types.as_deref())));
            }
            Command::DefaultModel { reply } => {
                respond(reply, Ok(self.models.default().cloned()));
            }
            Command::ListCredentials { reply } => {
                respond(reply, self.credentials.list());
            }
            Command::CreateCredential { input, reply } => {
                respond(reply, self.credentials.create(input));
            }
            Command::UpdateCredential { id, update, reply } => {
                respond(reply, self.credentials.update(&id, &update));
            }
            Command::ActivateCredential { id, reply } => {
                respond(reply, self.credentials.activate(&id));
            }
            Command::DeleteCredential { id, reply } => {
                respond(reply, self.credentials.remove(&id));
            }
        }
    }

    fn config_entries(&self) -> Result<Vec<ConfigEntry>, KernelError> {
        self.config_service.entries()
    }

    fn update_config(&mut self, patch: &ConfigPatch) -> Result<bool, KernelError> {
        let changed = self.config_service.update(patch)?;
        if !changed {
            return Ok(false);
        }
        let info = self.config_service.snapshot()?;
        self.providers = ProviderCatalog::build(&self.config, &info);
        self.models = ModelCatalog::build(&self.providers, requested_default(&self.config, &info));
        self.bus.publish(Event::ConfigUpdated {});
        self.bus.publish(Event::ProviderUpdated {});
        self.bus.publish(Event::ModelUpdated {});
        Ok(true)
    }

    fn get_provider(&self, provider_id: &ProviderId) -> Result<ProviderInfo, KernelError> {
        self.providers
            .get(provider_id)
            .ok_or_else(|| KernelError::ProviderNotFound(provider_id.clone()))
    }

    fn create_session(
        &self,
        title: Option<String>,
    ) -> Result<protocol::session::SessionInfo, KernelError> {
        let session = Session::new(ids::session_id(), title);
        self.store.save(&session)?;
        self.bus.publish(Event::SessionCreated {
            session: session.info.clone(),
        });
        Ok(session.info)
    }

    fn get_session(
        &self,
        session_id: &SessionId,
    ) -> Result<protocol::session::SessionSnapshot, KernelError> {
        let session = self
            .store
            .load(session_id)?
            .ok_or_else(|| KernelError::SessionNotFound(session_id.clone()))?;
        Ok(session.snapshot())
    }

    fn submit_prompt(&mut self, session_id: SessionId, text: String) -> Result<(), KernelError> {
        let session = self
            .store
            .load(&session_id)?
            .ok_or_else(|| KernelError::SessionNotFound(session_id.clone()))?;
        if self.turns.contains(&session_id) {
            return Err(KernelError::TurnInProgress(session_id));
        }
        let (resolution, provider) = {
            let resolver = ModelResolver::new(&self.models, &self.providers, &self.credentials);
            let resolution = resolver
                .resolve(None)?
                .ok_or(KernelError::ModelNotConfigured)?;
            let provider = self
                .registry
                .get(&resolution.selected.provider_id)
                .unwrap_or_else(|| provider::adapter(resolution.vendor));
            (resolution, provider)
        };

        let turn_id = ids::turn_id();
        let (cancel_tx, cancel_rx) = watch::channel(false);
        self.turns
            .insert(session_id.clone(), turn_id.clone(), cancel_tx);
        let guard = TurnGuard {
            turns: self.turns.clone(),
            session_id: session_id.clone(),
            turn_id: turn_id.clone(),
        };
        let run = Run {
            session,
            turn_id,
            text,
            config: self.config.clone(),
            resolution,
            provider,
            store: self.store.clone(),
            bus: self.bus.clone(),
            permissions: self.permissions.clone(),
            tools: self.tools.clone(),
            executor: self.executor.clone(),
            cancel: cancel_rx,
        };
        tokio::spawn(async move {
            let _guard = guard;
            runner::execute(run).await;
        });
        Ok(())
    }

    fn cancel_turn(&self, session_id: &SessionId) -> Result<(), KernelError> {
        if let Some(cancel) = self.turns.cancel(session_id) {
            let _ = cancel.send(true);
        }
        Ok(())
    }

    fn resolve_permission(
        &self,
        session_id: &SessionId,
        request_id: &protocol::id::PermissionId,
        decision: PermissionReply,
    ) -> Result<(), KernelError> {
        self.permissions.reply(session_id, request_id, decision)?;
        self.bus.publish(Event::PermissionResolved {
            session_id: session_id.clone(),
            request_id: request_id.clone(),
            reply: decision,
        });
        Ok(())
    }
}
