//! SQLite 会话存储；待 runtime 接入，当前由自身单元测试覆盖。
//!
//! 表结构对齐 TS 的 `session` 与 `session_message`，但只保留 kernel
//! 当前需要的字段。TS 的 `session_part` 拆表在这里简化为
//! `session_message.parts` JSON 列：kernel 会话按整条消息读写，暂不需要
//! 按 part 查询或分页。TS 的 `event` / `event_sequence` 留给后续 durable
//! event 接入。

#![cfg_attr(not(test), allow(dead_code))]

use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use protocol::id::{MessageId, SessionId};
use protocol::message::{Message, Role};
use protocol::session::SessionInfo;
use rusqlite::{Connection, OptionalExtension, Transaction, params};

use crate::error::KernelError;
use crate::session::Session;
use crate::store::SessionStore;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS session (
    id TEXT PRIMARY KEY,
    title TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS session_updated_idx ON session(updated_at);
CREATE TABLE IF NOT EXISTS session_message (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    role TEXT NOT NULL,
    seq INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    parts TEXT NOT NULL,
    UNIQUE (session_id, seq)
);
CREATE INDEX IF NOT EXISTS session_message_session_idx
    ON session_message(session_id);
";

/// SQLite 会话存储；单连接加互斥锁即可满足 `Send + Sync`。
pub(crate) struct SqliteStore {
    connection: Mutex<Connection>,
}

impl SqliteStore {
    /// 打开文件数据库并确保表结构存在，父目录缺失时先创建。
    pub(crate) fn open(path: impl AsRef<Path>) -> Result<Self, KernelError> {
        let path = path.as_ref();
        if let Some(parent) = path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
        {
            std::fs::create_dir_all(parent).map_err(|error| {
                KernelError::Storage(format!(
                    "create database directory {}: {error}",
                    parent.display()
                ))
            })?;
        }
        Self::connect(path)
    }

    /// 测试用的内存数据库。
    pub(crate) fn in_memory() -> Result<Self, KernelError> {
        Self::connect(Path::new(":memory:"))
    }

    fn connect(path: &Path) -> Result<Self, KernelError> {
        let connection = Connection::open(path).map_err(storage)?;
        connection.execute_batch(SCHEMA).map_err(storage)?;
        Ok(Self {
            connection: Mutex::new(connection),
        })
    }

    fn lock(&self) -> MutexGuard<'_, Connection> {
        self.connection
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl SessionStore for SqliteStore {
    fn list(&self) -> Result<Vec<SessionInfo>, KernelError> {
        let connection = self.lock();
        let mut statement = connection
            .prepare(
                "SELECT id, title, created_at, updated_at
                 FROM session
                 ORDER BY updated_at DESC, id DESC",
            )
            .map_err(storage)?;
        let rows = statement.query_map([], read_session_row).map_err(storage)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(storage)
    }

    fn load(&self, id: &SessionId) -> Result<Option<Session>, KernelError> {
        let connection = self.lock();
        let info = connection
            .query_row(
                "SELECT id, title, created_at, updated_at
                 FROM session
                 WHERE id = ?1",
                params![id.as_str()],
                read_session_row,
            )
            .optional()
            .map_err(storage)?;
        let Some(info) = info else {
            return Ok(None);
        };
        let messages = read_messages(&connection, id)?;
        Ok(Some(Session { info, messages }))
    }

    fn save(&self, session: &Session) -> Result<(), KernelError> {
        let mut connection = self.lock();
        let transaction = connection.transaction().map_err(storage)?;
        save_session(&transaction, &session.info)?;
        replace_messages(&transaction, session)?;
        transaction.commit().map_err(storage)
    }
}

fn storage(error: impl std::fmt::Display) -> KernelError {
    KernelError::Storage(error.to_string())
}

fn read_session_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<SessionInfo> {
    Ok(SessionInfo {
        id: SessionId::new(row.get::<_, String>(0)?),
        title: row.get(1)?,
        created_at: row.get(2)?,
        updated_at: row.get(3)?,
    })
}

fn read_messages(
    connection: &Connection,
    session_id: &SessionId,
) -> Result<Vec<Message>, KernelError> {
    let mut statement = connection
        .prepare(
            "SELECT id, role, created_at, parts
             FROM session_message
             WHERE session_id = ?1
             ORDER BY seq ASC",
        )
        .map_err(storage)?;
    let rows = statement
        .query_map(params![session_id.as_str()], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, String>(3)?,
            ))
        })
        .map_err(storage)?;
    let mut messages = Vec::new();
    for row in rows {
        let (id, role, created_at, parts) = row.map_err(storage)?;
        messages.push(Message {
            id: MessageId::new(id),
            role: decode_role(&role)?,
            parts: serde_json::from_str(&parts).map_err(storage)?,
            created_at,
        });
    }
    Ok(messages)
}

fn save_session(transaction: &Transaction<'_>, info: &SessionInfo) -> Result<(), KernelError> {
    transaction
        .execute(
            "INSERT INTO session (id, title, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(id) DO UPDATE SET
                 title = excluded.title,
                 created_at = excluded.created_at,
                 updated_at = excluded.updated_at",
            params![
                info.id.as_str(),
                info.title,
                info.created_at,
                info.updated_at
            ],
        )
        .map_err(storage)?;
    Ok(())
}

fn replace_messages(transaction: &Transaction<'_>, session: &Session) -> Result<(), KernelError> {
    transaction
        .execute(
            "DELETE FROM session_message WHERE session_id = ?1",
            params![session.info.id.as_str()],
        )
        .map_err(storage)?;
    let mut insert = transaction
        .prepare(
            "INSERT INTO session_message
                (id, session_id, role, seq, created_at, parts)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        )
        .map_err(storage)?;
    for (seq, message) in session.messages.iter().enumerate() {
        insert
            .execute(params![
                message.id.as_str(),
                session.info.id.as_str(),
                encode_role(message.role)?,
                seq as i64,
                message.created_at,
                serde_json::to_string(&message.parts).map_err(storage)?,
            ])
            .map_err(storage)?;
    }
    Ok(())
}

fn encode_role(role: Role) -> Result<String, KernelError> {
    match serde_json::to_value(role).map_err(storage)? {
        serde_json::Value::String(name) => Ok(name),
        other => Err(KernelError::Storage(format!("unexpected role: {other}"))),
    }
}

fn decode_role(value: &str) -> Result<Role, KernelError> {
    let value = serde_json::Value::String(value.to_owned());
    serde_json::from_value(value).map_err(storage)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    use protocol::message::{ContentPart, ToolCall, ToolResult};

    use super::*;

    fn message(id: &str, role: Role, created_at: i64) -> Message {
        Message {
            id: MessageId::new(id),
            role,
            parts: vec![ContentPart::Text {
                text: format!("body {id}"),
            }],
            created_at,
        }
    }

    fn session(id: &str, updated_at: i64, messages: Vec<Message>) -> Session {
        Session {
            info: SessionInfo {
                id: SessionId::new(id),
                title: Some(format!("title {id}")),
                created_at: updated_at - 10,
                updated_at,
            },
            messages,
        }
    }

    fn assert_stored(store: &SqliteStore, expected: &Session) {
        let loaded = store.load(&expected.info.id).unwrap().unwrap();
        assert_eq!(loaded.info, expected.info);
        assert_eq!(loaded.messages, expected.messages);
    }

    fn temp_root() -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock after epoch")
            .as_nanos();
        let name = format!("vulkars-store-{}-{unique}", std::process::id());
        std::env::temp_dir().join(name)
    }

    #[test]
    fn memory_roundtrip_preserves_messages_and_parts() {
        let store = SqliteStore::in_memory().unwrap();
        assert!(store.list().unwrap().is_empty());
        assert!(
            store
                .load(&SessionId::new("ses_missing"))
                .unwrap()
                .is_none()
        );

        let mut saved = session(
            "ses_one",
            200,
            vec![
                message("msg_a", Role::User, 100),
                message("msg_b", Role::Assistant, 150),
            ],
        );
        saved.messages[1].parts = vec![
            ContentPart::ToolCall(ToolCall {
                id: "call_1".to_owned(),
                name: "echo".to_owned(),
                arguments: serde_json::json!({ "text": "hi" }),
            }),
            ContentPart::ToolResult(ToolResult {
                call_id: "call_1".to_owned(),
                name: "echo".to_owned(),
                content: "hi".to_owned(),
                is_error: false,
            }),
        ];
        store.save(&saved).unwrap();

        let loaded = store.load(&saved.info.id).unwrap().unwrap();
        assert_eq!(loaded.info, saved.info);
        assert_eq!(loaded.messages, saved.messages);
        assert_eq!(store.list().unwrap(), vec![saved.info]);
    }

    #[test]
    fn repeated_save_replaces_messages_idempotently() {
        let store = SqliteStore::in_memory().unwrap();
        let user = message("msg_a", Role::User, 100);
        let first = session("ses_one", 200, vec![user]);
        store.save(&first).unwrap();
        store.save(&first).unwrap();
        assert_stored(&store, &first);

        let mut extended = first.clone();
        extended.info.updated_at = 300;
        extended.append(message("msg_b", Role::Assistant, 250));
        store.save(&extended).unwrap();
        assert_stored(&store, &extended);
        assert_eq!(store.list().unwrap().len(), 1);
    }

    #[test]
    fn list_orders_by_updated_at_desc() {
        let store = SqliteStore::in_memory().unwrap();
        let old = session("ses_old", 100, Vec::new());
        let mid = session("ses_mid", 200, Vec::new());
        let new = session("ses_new", 300, Vec::new());
        store.save(&mid).unwrap();
        store.save(&old).unwrap();
        store.save(&new).unwrap();

        let ids: Vec<SessionId> = store
            .list()
            .unwrap()
            .into_iter()
            .map(|info| info.id)
            .collect();
        assert_eq!(ids, vec![new.info.id, mid.info.id, old.info.id]);
    }

    #[test]
    fn file_database_persists_across_reopen() {
        let root = temp_root();
        let path = root.join("nested").join("sessions.db");
        let user = message("msg_a", Role::User, 100);
        let saved = session("ses_file", 200, vec![user]);
        {
            let store = SqliteStore::open(&path).unwrap();
            store.save(&saved).unwrap();
        }
        {
            let store = SqliteStore::open(&path).unwrap();
            assert_stored(&store, &saved);
            assert_eq!(store.list().unwrap(), vec![saved.info]);
        }
        std::fs::remove_dir_all(&root).expect("remove test database");
    }
}
