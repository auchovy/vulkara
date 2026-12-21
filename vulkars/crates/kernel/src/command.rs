use protocol::id::{PermissionId, SessionId};
use protocol::permission::PermissionReply;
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
}
