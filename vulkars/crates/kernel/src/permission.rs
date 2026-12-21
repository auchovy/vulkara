use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};

use protocol::id::{PermissionId, SessionId};
use protocol::message::ToolCall;
use protocol::permission::{PermissionReply, PermissionRequest};
use serde_json::json;
use tokio::sync::oneshot;

use crate::error::KernelError;
use crate::ids;

/// 一次工具调用的审批句柄：事件数据与等待用户答复的接收端。
pub(crate) struct RequestHandle {
    pub(crate) request: PermissionRequest,
    pub(crate) reply: oneshot::Receiver<PermissionReply>,
}

struct Pending {
    session_id: SessionId,
    reply: oneshot::Sender<PermissionReply>,
}

/// 挂起权限请求的登记表；只由内核读写。
#[derive(Default)]
pub(crate) struct PermissionBroker {
    pending: Mutex<HashMap<PermissionId, Pending>>,
}

impl PermissionBroker {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn request(&self, session_id: &SessionId, call: &ToolCall) -> RequestHandle {
        let id = ids::permission_id();
        let request = PermissionRequest {
            id: id.clone(),
            session_id: session_id.clone(),
            action: call.name.clone(),
            resources: vec![call.arguments.to_string()],
            metadata: Some(json!({ "tool_call_id": call.id })),
        };
        let (sender, receiver) = oneshot::channel();
        self.lock().insert(
            id,
            Pending {
                session_id: session_id.clone(),
                reply: sender,
            },
        );
        RequestHandle {
            request,
            reply: receiver,
        }
    }

    pub(crate) fn reply(
        &self,
        session_id: &SessionId,
        id: &PermissionId,
        reply: PermissionReply,
    ) -> Result<(), KernelError> {
        let pending = {
            let mut pending = self.lock();
            match pending.get(id) {
                Some(entry) if &entry.session_id == session_id => pending.remove(id),
                _ => None,
            }
        };
        let Some(pending) = pending else {
            return Err(KernelError::PermissionNotFound(id.clone()));
        };
        let _ = pending.reply.send(reply);
        Ok(())
    }

    pub(crate) fn withdraw(&self, id: &PermissionId) {
        self.lock().remove(id);
    }

    pub(crate) fn withdraw_session(&self, session_id: &SessionId) {
        self.lock()
            .retain(|_, pending| &pending.session_id != session_id);
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<PermissionId, Pending>> {
        self.pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}
