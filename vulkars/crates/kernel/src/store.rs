//! 内核持久化边界：会话、凭据与账号状态；内存实现用于测试。

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};

use protocol::account::{AccountInfo, AccountState};
use protocol::credential::CredentialValue;
use protocol::id::{CredentialId, SessionId};
use protocol::session::SessionInfo;

use crate::error::KernelError;
use crate::session::Session;

mod schema;
mod sqlite;
pub(crate) use sqlite::SqliteStore;

/// 存储层的凭据记录（对应 TS `credential` 表一行）。
#[derive(Clone, Debug)]
pub(crate) struct CredentialRecord {
    pub id: CredentialId,
    pub integration_id: String,
    pub label: String,
    pub value: CredentialValue,
    pub active: bool,
    pub time_created: i64,
    pub time_updated: i64,
}

/// 内核存储接口；SQLite 与内存实现共享同一套语义。
pub(crate) trait SessionStore: Send + Sync {
    fn list(&self) -> Result<Vec<SessionInfo>, KernelError>;
    fn load(&self, id: &SessionId) -> Result<Option<Session>, KernelError>;
    fn save(&self, session: &Session) -> Result<(), KernelError>;

    /// 全部凭据，按创建顺序（`time_created`, `id`）升序。
    fn credentials(&self) -> Result<Vec<CredentialRecord>, KernelError>;
    fn credential(&self, id: &CredentialId) -> Result<Option<CredentialRecord>, KernelError>;
    /// 某个集成当前选中的凭据：`active`、创建时间与 `id` 依次降序取第一。
    fn credential_current(
        &self,
        integration_id: &str,
    ) -> Result<Option<CredentialRecord>, KernelError>;
    fn insert_credential(&self, record: &CredentialRecord) -> Result<(), KernelError>;
    fn update_credential(
        &self,
        id: &CredentialId,
        label: Option<&str>,
        value: Option<&CredentialValue>,
    ) -> Result<(), KernelError>;
    fn delete_credential(&self, id: &CredentialId) -> Result<bool, KernelError>;
    fn set_credential_active(
        &self,
        id: &CredentialId,
        active: bool,
        now: i64,
    ) -> Result<(), KernelError>;
    fn deactivate_credentials(&self, integration_id: &str, now: i64)
    -> Result<(), KernelError>;

    fn accounts(&self) -> Result<Vec<AccountInfo>, KernelError>;
    fn account(&self, id: &str) -> Result<Option<AccountInfo>, KernelError>;
    fn save_account(&self, account: &AccountInfo) -> Result<(), KernelError>;
    fn delete_account(&self, id: &str) -> Result<bool, KernelError>;
    fn account_state(&self) -> Result<AccountState, KernelError>;
    fn save_account_state(&self, state: &AccountState) -> Result<(), KernelError>;
}

/// 内存实现；测试与未配置数据库时使用。
#[derive(Default)]
pub(crate) struct MemoryStore {
    sessions: Mutex<HashMap<SessionId, Session>>,
    credentials: Mutex<Vec<CredentialRecord>>,
    accounts: Mutex<Vec<AccountInfo>>,
    account_state: Mutex<AccountState>,
}

impl MemoryStore {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    fn sessions_guard(&self) -> MutexGuard<'_, HashMap<SessionId, Session>> {
        lock(&self.sessions)
    }

    fn credentials_guard(&self) -> MutexGuard<'_, Vec<CredentialRecord>> {
        lock(&self.credentials)
    }

    fn accounts_guard(&self) -> MutexGuard<'_, Vec<AccountInfo>> {
        lock(&self.accounts)
    }

    fn state_guard(&self) -> MutexGuard<'_, AccountState> {
        lock(&self.account_state)
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl SessionStore for MemoryStore {
    fn list(&self) -> Result<Vec<SessionInfo>, KernelError> {
        let mut sessions: Vec<SessionInfo> = self
            .sessions_guard()
            .values()
            .map(|session| session.info.clone())
            .collect();
        sessions.sort_by_key(|session| std::cmp::Reverse(session.updated_at));
        Ok(sessions)
    }

    fn load(&self, id: &SessionId) -> Result<Option<Session>, KernelError> {
        Ok(self.sessions_guard().get(id).cloned())
    }

    fn save(&self, session: &Session) -> Result<(), KernelError> {
        self.sessions_guard().insert(session.info.id.clone(), session.clone());
        Ok(())
    }

    fn credentials(&self) -> Result<Vec<CredentialRecord>, KernelError> {
        let mut rows = self.credentials_guard().clone();
        rows.sort_by(|left, right| {
            left.time_created
                .cmp(&right.time_created)
                .then_with(|| left.id.as_str().cmp(right.id.as_str()))
        });
        Ok(rows)
    }

    fn credential(&self, id: &CredentialId) -> Result<Option<CredentialRecord>, KernelError> {
        Ok(self
            .credentials_guard()
            .iter()
            .find(|row| &row.id == id)
            .cloned())
    }

    fn credential_current(
        &self,
        integration_id: &str,
    ) -> Result<Option<CredentialRecord>, KernelError> {
        Ok(self
            .credentials_guard()
            .iter()
            .filter(|row| row.integration_id == integration_id)
            .max_by(|left, right| {
                left.active
                    .cmp(&right.active)
                    .then_with(|| left.time_created.cmp(&right.time_created))
                    .then_with(|| left.id.as_str().cmp(right.id.as_str()))
            })
            .cloned())
    }

    fn insert_credential(&self, record: &CredentialRecord) -> Result<(), KernelError> {
        let mut rows = self.credentials_guard();
        if rows.iter().any(|row| row.id == record.id) {
            return Err(KernelError::Storage(format!(
                "credential already exists: {}",
                record.id
            )));
        }
        rows.push(record.clone());
        Ok(())
    }

    fn update_credential(
        &self,
        id: &CredentialId,
        label: Option<&str>,
        value: Option<&CredentialValue>,
    ) -> Result<(), KernelError> {
        if let Some(row) = self.credentials_guard().iter_mut().find(|row| &row.id == id) {
            if let Some(label) = label {
                row.label = label.to_owned();
            }
            if let Some(value) = value {
                row.value = value.clone();
            }
            row.time_updated = crate::clock::now_millis();
        }
        Ok(())
    }

    fn delete_credential(&self, id: &CredentialId) -> Result<bool, KernelError> {
        let mut rows = self.credentials_guard();
        let before = rows.len();
        rows.retain(|row| &row.id != id);
        Ok(rows.len() != before)
    }

    fn set_credential_active(
        &self,
        id: &CredentialId,
        active: bool,
        now: i64,
    ) -> Result<(), KernelError> {
        if let Some(row) = self.credentials_guard().iter_mut().find(|row| &row.id == id) {
            row.active = active;
            row.time_updated = now;
        }
        Ok(())
    }

    fn deactivate_credentials(
        &self,
        integration_id: &str,
        now: i64,
    ) -> Result<(), KernelError> {
        for row in self
            .credentials_guard()
            .iter_mut()
            .filter(|row| row.integration_id == integration_id)
        {
            row.active = false;
            row.time_updated = now;
        }
        Ok(())
    }

    fn accounts(&self) -> Result<Vec<AccountInfo>, KernelError> {
        let mut rows = self.accounts_guard().clone();
        rows.sort_by(|left, right| {
            left.time_created
                .cmp(&right.time_created)
                .then_with(|| left.id.cmp(&right.id))
        });
        Ok(rows)
    }

    fn account(&self, id: &str) -> Result<Option<AccountInfo>, KernelError> {
        Ok(self
            .accounts_guard()
            .iter()
            .find(|account| account.id == id)
            .cloned())
    }

    fn save_account(&self, account: &AccountInfo) -> Result<(), KernelError> {
        let mut rows = self.accounts_guard();
        match rows.iter_mut().find(|row| row.id == account.id) {
            Some(existing) => *existing = account.clone(),
            None => rows.push(account.clone()),
        }
        Ok(())
    }

    fn delete_account(&self, id: &str) -> Result<bool, KernelError> {
        let mut rows = self.accounts_guard();
        let before = rows.len();
        rows.retain(|account| account.id != id);
        Ok(rows.len() != before)
    }

    fn account_state(&self) -> Result<AccountState, KernelError> {
        Ok(self.state_guard().clone())
    }

    fn save_account_state(&self, state: &AccountState) -> Result<(), KernelError> {
        *self.state_guard() = state.clone();
        Ok(())
    }
}
