//! 统一错误响应：把内核错误与请求解析错误映射成 `{ "error": ... }`。

use axum::Json;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use kernel::KernelError;
use serde::Serialize;

/// 所有失败响应共用的 JSON 体。
#[derive(Serialize)]
struct ErrorBody {
    error: String,
}

/// 携带状态码与消息的接口错误。
pub struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    pub fn bad_request(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, message)
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, message)
    }

    fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }
}

impl From<KernelError> for ApiError {
    fn from(error: KernelError) -> Self {
        let status = match &error {
            KernelError::SessionNotFound(_) | KernelError::PermissionNotFound(_) => {
                StatusCode::NOT_FOUND
            }
            KernelError::TurnInProgress(_) => StatusCode::CONFLICT,
            KernelError::ModelNotConfigured
            | KernelError::ProviderNotConfigured(_)
            | KernelError::InvalidRequest(_) => StatusCode::BAD_REQUEST,
            _ => StatusCode::INTERNAL_SERVER_ERROR,
        };
        Self::new(status, error.to_string())
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let body = Json(ErrorBody {
            error: self.message,
        });
        (self.status, body).into_response()
    }
}
