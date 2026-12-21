use protocol::id::SessionId;
use protocol::message::Message;
use protocol::session::{SessionInfo, SessionSnapshot};
use serde::{Deserialize, Serialize};

use crate::clock::now_millis;

/// 内核持有的会话状态：索引信息加完整时间线。
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Session {
    pub(crate) info: SessionInfo,
    pub(crate) messages: Vec<Message>,
}

impl Session {
    pub(crate) fn new(id: SessionId, title: Option<String>) -> Self {
        let now = now_millis();
        Self {
            info: SessionInfo {
                id,
                title,
                created_at: now,
                updated_at: now,
            },
            messages: Vec::new(),
        }
    }

    pub(crate) fn append(&mut self, message: Message) {
        self.messages.push(message);
        self.info.updated_at = now_millis();
    }

    pub(crate) fn snapshot(&self) -> SessionSnapshot {
        SessionSnapshot {
            session: self.info.clone(),
            messages: self.messages.clone(),
        }
    }
}
