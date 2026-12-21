//! 请求处理：解析请求参数并转发为内核命令或查询。

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Response;
use kernel::Kernel;
use protocol::id::{PermissionId, SessionId};
use protocol::permission::PermissionReply;
use protocol::server::ServerInfo;
use protocol::session::{SessionInfo, SessionSnapshot};
use serde::Deserialize;

use crate::error::ApiError;
use crate::sse;

#[derive(Deserialize)]
struct CreateSessionRequest {
    #[serde(default)]
    title: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct PromptRequest {
    text: String,
}

#[derive(Deserialize)]
pub(crate) struct ReplyRequest {
    reply: PermissionReply,
}

/// `GET /api/info`：返回服务端名称与版本。
pub async fn info() -> Json<ServerInfo> {
    Json(ServerInfo {
        name: "vulkara".to_owned(),
        version: env!("CARGO_PKG_VERSION").to_owned(),
    })
}

/// `POST /api/session`：创建会话，空请求体或省略 `title` 均视为无标题。
pub async fn create_session(
    State(kernel): State<Kernel>,
    body: String,
) -> Result<Json<SessionInfo>, ApiError> {
    let title = parse_create_session(&body)?;
    let session = kernel.create_session(title).await?;
    Ok(Json(session))
}

/// `GET /api/session`：列出全部会话。
pub async fn list_sessions(
    State(kernel): State<Kernel>,
) -> Result<Json<Vec<SessionInfo>>, ApiError> {
    Ok(Json(kernel.list_sessions().await?))
}

/// `GET /api/session/{session_id}`：读取会话快照。
pub async fn get_session(
    State(kernel): State<Kernel>,
    Path(session_id): Path<SessionId>,
) -> Result<Json<SessionSnapshot>, ApiError> {
    Ok(Json(kernel.get_session(session_id).await?))
}

/// `POST /api/session/{session_id}/prompt`：提交用户提示词。
pub async fn submit_prompt(
    State(kernel): State<Kernel>,
    Path(session_id): Path<SessionId>,
    body: Result<Json<PromptRequest>, JsonRejection>,
) -> Result<StatusCode, ApiError> {
    let request = parse_json(body)?;
    kernel.submit_prompt(session_id, request.text).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /api/session/{session_id}/interrupt`：取消进行中的回合。
pub async fn interrupt(
    State(kernel): State<Kernel>,
    Path(session_id): Path<SessionId>,
) -> Result<StatusCode, ApiError> {
    kernel.cancel_turn(session_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /api/session/{session_id}/permission/{request_id}/reply`：答复权限请求。
pub async fn reply_permission(
    State(kernel): State<Kernel>,
    Path((session_id, request_id)): Path<(SessionId, PermissionId)>,
    body: Result<Json<ReplyRequest>, JsonRejection>,
) -> Result<StatusCode, ApiError> {
    let request = parse_json(body)?;
    kernel
        .resolve_permission(session_id, request_id, request.reply)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `GET /api/event`：订阅内核事件流。
pub async fn events(State(kernel): State<Kernel>) -> Response {
    sse::event_response(kernel.subscribe())
}

/// 未匹配任何路由时的 404 响应。
pub async fn not_found() -> ApiError {
    ApiError::not_found("not found")
}

fn parse_create_session(body: &str) -> Result<Option<String>, ApiError> {
    if body.trim().is_empty() {
        return Ok(None);
    }
    serde_json::from_str::<CreateSessionRequest>(body)
        .map(|request| request.title)
        .map_err(|error| ApiError::bad_request(format!("invalid request body: {error}")))
}

fn parse_json<T>(body: Result<Json<T>, JsonRejection>) -> Result<T, ApiError> {
    body.map(|Json(value)| value)
        .map_err(|rejection| ApiError::bad_request(rejection.body_text()))
}
