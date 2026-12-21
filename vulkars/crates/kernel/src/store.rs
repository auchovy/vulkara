use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};

use protocol::id::SessionId;
use protocol::session::SessionInfo;

use crate::error::KernelError;
use crate::session::Session;

mod sqlite;
// 待 runtime 接入后替换 MemoryStore。
#[allow(unused_imports)]
pub(crate) use sqlite::SqliteStore;

/// 会话持久化边界；SQLite 实现接入同一接口。
pub(crate) trait SessionStore: Send + Sync {
    fn list(&self) -> Result<Vec<SessionInfo>, KernelError>;
    fn load(&self, id: &SessionId) -> Result<Option<Session>, KernelError>;
    fn save(&self, session: &Session) -> Result<(), KernelError>;
}

/// 内存实现；当前迁移阶段用来承载内核会话状态。
#[derive(Default)]
pub(crate) struct MemoryStore {
    sessions: Mutex<HashMap<SessionId, Session>>,
}

impl MemoryStore {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<SessionId, Session>> {
        self.sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl SessionStore for MemoryStore {
    fn list(&self) -> Result<Vec<SessionInfo>, KernelError> {
        let mut sessions: Vec<SessionInfo> = self
            .lock()
            .values()
            .map(|session| session.info.clone())
            .collect();
        sessions.sort_by_key(|session| std::cmp::Reverse(session.updated_at));
        Ok(sessions)
    }

    fn load(&self, id: &SessionId) -> Result<Option<Session>, KernelError> {
        Ok(self.lock().get(id).cloned())
    }

    fn save(&self, session: &Session) -> Result<(), KernelError> {
        self.lock().insert(session.info.id.clone(), session.clone());
        Ok(())
    }
}
