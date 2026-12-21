//! 请求处理入口：按域拆分为会话、配置、provider、模型与凭据。
//!
//! 这里只做 HTTP 参数解析与响应包装，业务状态全部通过 [`kernel::Kernel`] 读写。

mod config;
mod credential;
mod model;
mod provider;
mod session;

pub use config::{get_config, list_shells, update_config};
pub use credential::{
    activate_credential, create_credential, delete_credential, list_credentials,
    update_credential,
};
pub use model::{default_model, list_models};
pub use provider::{get_provider, list_provider_models, list_providers};
pub use session::{
    create_session, events, get_session, info, interrupt, list_sessions, reply_permission,
    submit_prompt,
};

use axum::Json;
use axum::extract::rejection::JsonRejection;

use crate::error::ApiError;

/// 未匹配任何路由时的 404 响应。
pub async fn not_found() -> ApiError {
    ApiError::not_found("not found")
}

pub(crate) fn parse_json<T>(body: Result<Json<T>, JsonRejection>) -> Result<T, ApiError> {
    body.map(|Json(value)| value)
        .map_err(|rejection| ApiError::bad_request(rejection.body_text()))
}
